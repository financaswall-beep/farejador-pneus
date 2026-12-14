import { partnerActor } from './actor.js';
import { moneyCents } from '../shared/catalog-pricing.js';
import { normalizeBusinessFactInstant } from '../shared/business-time.js';
import type { PartnerContext } from './auth.js';
import { withPartnerContext } from './db.js';
import { assertPositiveCentMoney, normalizePartnerText } from './partner-finance-input.js';
import { assertReceivableEventReplay, findReceivableEventReplay, lockReceivableBalance } from './partner-receivable-events.js';

export interface WriteOffPartnerReceivableInput {
  expected_open_amount?: number;
  occurred_at?: string | null;
  amount?: number | null;
  reason: string;
  idempotency_key: string;
}

export interface RecoverPartnerReceivableInput {
  expected_written_off_amount?: number;
  occurred_at?: string | null;
  amount: number;
  payment_method: string;
  note?: string | null;
  idempotency_key: string;
}

export interface RenegotiatePartnerReceivableInput {
  due_date: string;
  reason: string;
}

export async function writeOffPartnerReceivable(
  ctx: PartnerContext,
  receivableId: string,
  input: WriteOffPartnerReceivableInput,
): Promise<{ receivable_id: string; written_off: boolean; amount: string }> {
  return withPartnerContext(ctx.partnerUnitId, async (client) => {
    const requestKey = input.idempotency_key.trim();
    const replay = await findReceivableEventReplay(client, ctx, requestKey);
    if (replay) {
      assertReceivableEventReplay(replay, { receivableId,
        eventKind: 'writeoff', amount: input.amount });
      return { receivable_id: receivableId, written_off: true,
        amount: (moneyCents(Number(replay.amount)) / 100).toFixed(2) };
    }
    const occurredAt = normalizeBusinessFactInstant(
      input.occurred_at, new Date(), 'occurred_at_future',
    ) ?? new Date().toISOString();
    const openAmount = await lockReceivableBalance(
      client, ctx, receivableId, 'open', input.expected_open_amount,
    ) ?? 0;
    if (openAmount <= 0) return { receivable_id: receivableId, written_off: false, amount: '0.00' };
    const amount = input.amount == null ? openAmount : assertPositiveCentMoney(input.amount);
    if (moneyCents(amount) > moneyCents(openAmount)) throw new Error('receivable_writeoff_exceeds_balance');
    const result = await client.query(
      `INSERT INTO finance.partner_receivable_events (
         environment,unit_id,receivable_id,event_kind,amount,occurred_at,
         reason,idempotency_key,created_by
       ) VALUES ($1,$2,$3,'writeoff',$4,$5::timestamptz,$6,$7,$8)
       ON CONFLICT (environment,idempotency_key) DO NOTHING`,
      [ctx.environment, ctx.unitId, receivableId, amount, occurredAt,
       input.reason.trim(), requestKey, partnerActor(ctx)],
    );
    if (result.rowCount !== 1) throw new Error('partner_finance_idempotency_conflict');
    await client.query(
      `INSERT INTO audit.events (environment,domain,entity_table,entity_id,
         event_type,actor_label,idempotency_key,payload_after)
       VALUES ($1,'partner_finance','finance.partner_receivables',$2,
         'partner_receivable_written_off',$3,$4,$5::jsonb)`,
      [ctx.environment, receivableId, partnerActor(ctx), input.idempotency_key,
       JSON.stringify({ unit_id: ctx.unitId, amount, occurred_at: occurredAt,
         reason: input.reason.trim() })],
    );
    return { receivable_id: receivableId, written_off: true,
      amount: (moneyCents(amount) / 100).toFixed(2) };
  });
}

export async function recoverPartnerReceivable(
  ctx: PartnerContext,
  receivableId: string,
  input: RecoverPartnerReceivableInput,
): Promise<{ receivable_id: string; recovered: boolean; amount: string }> {
  return withPartnerContext(ctx.partnerUnitId, async (client) => {
    const amount = assertPositiveCentMoney(input.amount);
    const requestKey = input.idempotency_key.trim();
    const replay = await findReceivableEventReplay(client, ctx, requestKey);
    if (replay) {
      assertReceivableEventReplay(replay, { receivableId,
        eventKind: 'recovery', amount });
      return { receivable_id: receivableId, recovered: true,
        amount: (moneyCents(Number(replay.amount)) / 100).toFixed(2) };
    }
    const occurredAt = normalizeBusinessFactInstant(
      input.occurred_at, new Date(), 'occurred_at_future',
    ) ?? new Date().toISOString();
    const recoveryBalance = await lockReceivableBalance(
      client, ctx, receivableId, 'recovery', input.expected_written_off_amount,
    );
    if (recoveryBalance === null) return { receivable_id: receivableId, recovered: false, amount: '0.00' };
    if (moneyCents(amount) > moneyCents(recoveryBalance)) throw new Error('partner_receivable_recovery_exceeds_writeoff');
    const result = await client.query(
      `INSERT INTO finance.partner_receivable_events (
         environment,unit_id,receivable_id,event_kind,amount,occurred_at,
         payment_method,reason,idempotency_key,created_by
       ) VALUES ($1,$2,$3,'recovery',$4,$5::timestamptz,$6,$7,$8,$9)
       ON CONFLICT (environment,idempotency_key) DO NOTHING`,
      [ctx.environment, ctx.unitId, receivableId, amount, occurredAt,
       input.payment_method.trim(), normalizePartnerText(input.note),
       requestKey, partnerActor(ctx)],
    );
    if (result.rowCount !== 1) throw new Error('partner_finance_idempotency_conflict');
    return { receivable_id: receivableId, recovered: true,
      amount: (moneyCents(amount) / 100).toFixed(2) };
  });
}

export async function renegotiatePartnerReceivable(
  ctx: PartnerContext,
  receivableId: string,
  input: RenegotiatePartnerReceivableInput,
): Promise<{ receivable_id: string; renegotiated: boolean }> {
  return withPartnerContext(ctx.partnerUnitId, async (client) => {
    await client.query(`SELECT set_config('app.partner_receivable_operation','on',true)`);
    const result = await client.query(
      `UPDATE finance.partner_receivables SET due_date=$4::date
        WHERE id=$1 AND environment=$2 AND unit_id=$3
          AND status='open' AND deleted_at IS NULL RETURNING id`,
      [receivableId, ctx.environment, ctx.unitId, input.due_date],
    );
    if (!result.rows[0]) return { receivable_id: receivableId, renegotiated: false };
    await client.query(
      `INSERT INTO audit.events (environment,domain,entity_table,entity_id,
         event_type,actor_label,payload_after)
       VALUES ($1,'partner_finance','finance.partner_receivables',$2,
         'partner_receivable_renegotiated',$3,$4::jsonb)`,
      [ctx.environment, receivableId, partnerActor(ctx),
       JSON.stringify({ unit_id: ctx.unitId, due_date: input.due_date,
         reason: input.reason.trim() })],
    );
    return { receivable_id: receivableId, renegotiated: true };
  });
}
