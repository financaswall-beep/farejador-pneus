import { partnerActor } from './actor.js';
import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { moneyCents } from '../shared/catalog-pricing.js';
import { normalizeBusinessFactInstant } from '../shared/business-time.js';
import type { PartnerContext } from './auth.js';
import { withPartnerContext } from './db.js';
import { assertPositiveCentMoney } from './partner-finance-input.js';

export interface SettlePartnerReceivableInstallmentInput {
  received_at?: string | null;
  payment_method?: string | null;
  amount?: number | null;
  idempotency_key?: string | null;
}

export interface SettlePartnerReceivableInput {
  expected_open_amount?: number;
  received_at?: string | null;
  payment_method?: string | null;
  amount?: number | null;
  idempotency_key?: string | null;
}

export interface ReceivableEventReplayRow {
  receivable_id: string;
  installment_id: string | null;
  event_kind: 'receipt' | 'writeoff' | 'recovery' | 'refund';
  amount: string;
}

export async function findReceivableEventReplay(
  client: PoolClient,
  ctx: PartnerContext,
  idempotencyKey: string | null,
): Promise<ReceivableEventReplayRow | null> {
  if (!idempotencyKey) return null;
  // O histórico é imutável. Aguarde uma requisição com a mesma chave antes de ler o saldo.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
    [`partner-receivable:${ctx.environment}:${ctx.unitId}:${idempotencyKey}`]);
  const result = await client.query<ReceivableEventReplayRow>(
    `SELECT receivable_id,installment_id,event_kind,amount::text
       FROM finance.partner_receivable_events
      WHERE environment=$1 AND unit_id=$2 AND idempotency_key=$3`,
    [ctx.environment, ctx.unitId, idempotencyKey],
  );
  return result.rows[0] ?? null;
}

export function assertReceivableEventReplay(
  replay: ReceivableEventReplayRow,
  expected: { receivableId: string; installmentId?: string | null;
    eventKind: ReceivableEventReplayRow['event_kind']; amount?: number | null },
): void {
  const sameAmount = expected.amount == null
    || moneyCents(Number(replay.amount)) === moneyCents(expected.amount);
  if (replay.receivable_id !== expected.receivableId
      || replay.installment_id !== (expected.installmentId ?? null)
      || replay.event_kind !== expected.eventKind || !sameAmount) {
    throw new Error('partner_finance_idempotency_conflict');
  }
}

export async function settlePartnerReceivableInstallment(
  ctx: PartnerContext,
  receivableId: string,
  installmentId: string,
  input: SettlePartnerReceivableInstallmentInput,
): Promise<{ installment_id: string; received: boolean }> {
  return withPartnerContext(ctx.partnerUnitId, async (client) => {
    const requestKey = input.idempotency_key?.trim() || null;
    const replay = await findReceivableEventReplay(client, ctx, requestKey);
    if (replay) {
      assertReceivableEventReplay(replay, { receivableId, installmentId,
        eventKind: 'receipt', amount: input.amount });
      return { installment_id: installmentId, received: true };
    }
    const receivedAt = normalizeBusinessFactInstant(
      input.received_at, new Date(), 'received_at_future',
    ) ?? new Date().toISOString();
    const target = await client.query<{ open_amount: string }>(
      `SELECT GREATEST(i.amount-COALESCE((SELECT sum(e.amount)
          FROM finance.partner_receivable_events e
         WHERE e.environment=i.environment AND e.receivable_id=i.receivable_id
           AND e.installment_id=i.id AND e.event_kind IN ('receipt','writeoff')),0),0)::text
          AS open_amount
         FROM finance.partner_receivable_installments i
         JOIN finance.partner_receivables r
           ON r.environment=i.environment AND r.id=i.receivable_id
        WHERE i.environment=$1 AND r.unit_id=$2
          AND i.receivable_id=$3 AND i.id=$4
          AND i.deleted_at IS NULL AND r.deleted_at IS NULL
        FOR UPDATE OF i`,
      [ctx.environment, ctx.unitId, receivableId, installmentId],
    );
    const openAmount = Number(target.rows[0]?.open_amount ?? 0);
    if (openAmount <= 0) return { installment_id: installmentId, received: false };
    const amount = input.amount == null ? openAmount : assertPositiveCentMoney(input.amount);
    if (moneyCents(amount) > moneyCents(openAmount)) throw new Error('receivable_payment_exceeds_balance');
    const result = await client.query(
      `INSERT INTO finance.partner_receivable_events (
         environment,unit_id,receivable_id,installment_id,event_kind,amount,
         occurred_at,payment_method,idempotency_key,created_by
       ) VALUES ($1,$2,$3,$4,'receipt',$5,$6::timestamptz,$7,$8,$9)
       ON CONFLICT (environment,idempotency_key) DO NOTHING`,
      [ctx.environment, ctx.unitId, receivableId, installmentId, amount, receivedAt,
       input.payment_method?.trim() || 'Pix',
       requestKey || `installment:${installmentId}:receipt:${randomBytes(8).toString('hex')}`,
       partnerActor(ctx)],
    );
    if (result.rowCount !== 1) throw new Error('partner_finance_idempotency_conflict');
    await client.query(
      `INSERT INTO audit.events (
         environment, domain, entity_table, entity_id, event_type,
         actor_label, payload_after
       ) VALUES ($1, 'partner_finance', 'finance.partner_receivable_installments', $2,
                 'partner_receivable_installment_received', $3, $4::jsonb)`,
      [ctx.environment, installmentId, partnerActor(ctx),
       JSON.stringify({ unit_id: ctx.unitId, receivable_id: receivableId,
         received_at: receivedAt, amount })],
    );
    return { installment_id: installmentId, received: true };
  });
}

// Após verificar a chave de idempotência, bloquear o título ANTES de consultar os eventos.
// Em READ COMMITTED uma única consulta com soma e FOR UPDATE pode usar o saldo anterior à espera.
export async function lockReceivableBalance(
  client: PoolClient, ctx: PartnerContext, receivableId: string,
  kind: 'open' | 'recovery', expected?: number,
): Promise<number | null> {
  const params = [receivableId, ctx.environment, ctx.unitId];
  const target = await client.query<{ status: string }>(
    `SELECT r.status FROM finance.partner_receivables r
      WHERE r.id=$1 AND r.environment=$2 AND r.unit_id=$3 AND r.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM finance.partner_receivable_installments i
          WHERE i.environment=r.environment AND i.receivable_id=r.id AND i.deleted_at IS NULL)
      FOR UPDATE OF r`,
    params,
  );
  const row = target.rows[0];
  if (!row) return null;
  const balances = await client.query<{ open_amount: string; recoverable_amount: string }>(
    `SELECT r.open_amount,
            GREATEST(r.written_off_amount-COALESCE((
              SELECT sum(e.amount) FROM finance.partner_receivable_events e
               WHERE e.environment=r.environment AND e.unit_id=r.unit_id
                 AND e.receivable_id=r.receivable_id AND e.installment_id IS NULL
                 AND e.event_kind='recovery'
            ),0),0) AS recoverable_amount
       FROM finance.partner_receivables_effective r
      WHERE r.receivable_id=$1 AND r.environment=$2 AND r.unit_id=$3 AND r.installment_id IS NULL`,
    params,
  );
  const current = balances.rows[0];
  if (!current) return null;
  const value = Number(kind === 'open' ? current.open_amount : current.recoverable_amount);
  if (expected !== undefined && moneyCents(expected) !== moneyCents(value)) {
    throw new Error('receivable_balance_changed');
  }
  if (kind === 'open') return row.status === 'open' ? value : null;
  return ['written_off', 'resolved'].includes(row.status) ? value : null;
}

export async function settlePartnerReceivable(
  ctx: PartnerContext,
  receivableId: string,
  input: SettlePartnerReceivableInput,
): Promise<{ receivable_id: string; received: boolean }> {
  return withPartnerContext(ctx.partnerUnitId, async (client) => {
    const requestKey = input.idempotency_key?.trim() || null;
    const replay = await findReceivableEventReplay(client, ctx, requestKey);
    if (replay) {
      assertReceivableEventReplay(replay, { receivableId,
        eventKind: 'receipt', amount: input.amount });
      return { receivable_id: receivableId, received: true };
    }
    const receivedAt = normalizeBusinessFactInstant(
      input.received_at, new Date(), 'received_at_future',
    ) ?? new Date().toISOString();
    const openAmount = await lockReceivableBalance(
      client, ctx, receivableId, 'open', input.expected_open_amount,
    ) ?? 0;
    if (openAmount <= 0) return { receivable_id: receivableId, received: false };
    const amount = input.amount == null ? openAmount : assertPositiveCentMoney(input.amount);
    if (moneyCents(amount) > moneyCents(openAmount)) throw new Error('receivable_payment_exceeds_balance');
    const result = await client.query(
      `INSERT INTO finance.partner_receivable_events (
         environment,unit_id,receivable_id,event_kind,amount,occurred_at,
         payment_method,idempotency_key,created_by
       ) VALUES ($1,$2,$3,'receipt',$4,$5::timestamptz,$6,$7,$8)
       ON CONFLICT (environment,idempotency_key) DO NOTHING`,
      [ctx.environment, ctx.unitId, receivableId, amount, receivedAt,
       input.payment_method?.trim() || 'Pix',
       requestKey || `receivable:${receivableId}:receipt:${randomBytes(8).toString('hex')}`,
       partnerActor(ctx)],
    );
    if (result.rowCount !== 1) throw new Error('partner_finance_idempotency_conflict');
    await client.query(
      `INSERT INTO audit.events (
         environment, domain, entity_table, entity_id, event_type,
         actor_label, payload_after
       ) VALUES ($1, 'partner_finance', 'finance.partner_receivables', $2,
                 'partner_receivable_received', $3, $4::jsonb)`,
      [ctx.environment, receivableId, partnerActor(ctx),
       JSON.stringify({ unit_id: ctx.unitId, received_at: receivedAt, amount })],
    );
    return { receivable_id: receivableId, received: true };
  });
}
