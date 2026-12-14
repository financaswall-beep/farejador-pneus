import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

let db: IntegrationDb;
let sales: typeof import('../../src/parceiro/queries.js');
let team: typeof import('../../src/parceiro/operation-team.js');
let days: { past: string; today: string; future: string };

beforeAll(async () => {
  db = await startPostgres({ timeZone: 'UTC' });
  Object.assign(process.env, {
    NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: db.connectionString,
    PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'fixture',
  });
  sales = await import('../../src/parceiro/queries.js');
  team = await import('../../src/parceiro/operation-team.js');
  days = (await db.pool.query(`SELECT (d-1)::text past,d::text today,(d+7)::text future
    FROM (SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date d) dates`)).rows[0];
}, 180_000);

afterAll(async () => {
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

const employee = () => createPartnerFixture(db.pool, {
  role: 'funcionario', initialStockQty: 20, saleActions: { negotiate: true, cancel: true },
});

async function rule(store: PartnerFixture, starts_on: string, active: boolean, itemized = false, value = 10) {
  return team.savePartnerOperationCommissionRule(store.ctx, store.tokenId, {
    kind: 'percent', basis: 'revenue', value, active, starts_on, itemized,
    item_rules: {
      tire: { kind: 'fixed', value: 8 }, service: { kind: 'none', value: 0 },
      other: { kind: 'none', value: 0 },
    },
    settlement_frequency: itemized ? 'weekly' : 'monthly',
  }, db.pool);
}

async function sell(store: PartnerFixture) {
  const result = await sales.registerPartnerSale(store.ctx, {
    items: [{ partner_stock_id: store.stockId, quantity: 2, unit_price: 75 }],
    payment_method: 'Pix', payment_status: 'received', fulfillment_mode: 'pickup',
    source_tag: 'walkin_balcao', idempotency_key: randomUUID(),
  });
  return result.order_id;
}

async function credit(orderId: string) {
  const result = await db.pool.query(
    `SELECT commission_amount::text amount,settlement_frequency frequency
       FROM finance.partner_staff_commission_entries
      WHERE environment='test' AND partner_order_id=$1 AND status='earned'`, [orderId],
  );
  return result.rows;
}

async function close() {
  const res = await db.pool.query(
    "SELECT finance.run_partner_staff_commission_rollover('test',now()+interval '40 days') result",
  );
  return res.rows[0].result;
}

async function payable(store: PartnerFixture) {
  const result = await db.pool.query(
    `SELECT p.amount::text amount,s.settlement_frequency frequency
       FROM finance.partner_staff_commission_periods s
       JOIN finance.partner_payables p ON p.environment=s.environment AND p.id=s.payable_id
      WHERE s.environment='test' AND s.token_id=$1`, [store.tokenId],
  );
  return result.rows;
}

describe('0310 · comissão da equipe pela data de efetivação', () => {
  it.each([
    ['primeira comissão futura', null, true, false, null],
    ['encerramento futuro', true, false, false, '15.00'],
    ['reativação futura', false, true, false, null],
    ['primeiro valor por pneu futuro', null, true, true, null],
    ['encerramento futuro por pneu', true, false, true, '16.00'],
  ] as const)('%s no balcão e no contas a pagar', async (_, previous, scheduled, itemized, amount) => {
    const store = await employee();
    if (previous !== null) await rule(store, days.past, previous, itemized);
    const saved = await rule(store, days.future, scheduled, itemized);
    expect(saved).toMatchObject({ starts_on: days.future, active: scheduled,
      member: { commission_active: previous ?? false } });
    const orderId = await sell(store);
    const expected = amount === null ? [] : [{ amount, frequency: itemized ? 'weekly' : 'monthly' }];
    expect(await credit(orderId)).toEqual(expected);
    await close();
    expect(await credit(orderId)).toEqual(expected);
    expect(await payable(store)).toEqual(expected);
    expect(await close()).toMatchObject({ periods_closed: 0, payables_created: 0 });
  });

  it('mantém o percentual e calendário atuais até a mudança, sem recalcular fatos fechados', async () => {
    const store = await employee();
    await rule(store, days.today, true);
    await rule(store, days.future, true, false, 20);
    const orderId = await sell(store);
    const expected = [{ amount: '15.00', frequency: 'monthly' }];
    expect(await credit(orderId)).toEqual(expected);
    await close();
    await rule(store, days.today, false);
    await close();
    expect(await payable(store)).toEqual(expected);
    expect(await credit(orderId)).toEqual(expected);
    expect(await credit(await sell(store))).toEqual([]);
  });

  it('recompõe o crédito pendente com a versão anterior mesmo após agendar o encerramento', async () => {
    const store = await employee();
    const orderId = await sell(store);
    expect(await credit(orderId)).toEqual([]);
    // Simula histórico já vigente restaurado depois da venda, ainda sem lançamento.
    await rule(store, days.past, true);
    await db.pool.query(
      `UPDATE network.partner_token_commission_history SET updated_at=now()-interval '1 day'
        WHERE environment='test' AND token_id=$1`, [store.tokenId],
    );
    await rule(store, days.future, false);
    await close();
    const expected = [{ amount: '15.00', frequency: 'monthly' }];
    expect(await credit(orderId)).toEqual(expected);
    expect(await payable(store)).toEqual(expected);
  });

  it('não reabre um fechamento anterior quando um histórico antigo é recuperado', async () => {
    const store = await employee();
    const before = await sell(store);
    await rule(store, days.past, true);
    await sell(store);
    await close();
    expect(await credit(before)).toEqual([]);
    expect(await payable(store)).toEqual([{ amount: '15.00', frequency: 'monthly' }]);
    await db.pool.query(
      `UPDATE network.partner_token_commission_history SET updated_at=now()-interval '1 day'
        WHERE environment='test' AND token_id=$1`, [store.tokenId],
    );
    expect(await close()).toMatchObject({ periods_closed: 0, payables_created: 0 });
    expect(await credit(before)).toEqual([]);
    expect(await payable(store)).toEqual([{ amount: '15.00', frequency: 'monthly' }]);
  });

  it('considera meia-noite em São Paulo, mesmo em uma sessão UTC', async () => {
    const store = await employee();
    await rule(store, days.today, true);
    await rule(store, days.future, false);
    const result = await db.pool.query(
      `SELECT t.delta,r.active FROM (VALUES (-1),(0)) t(delta)
         CROSS JOIN LATERAL finance.partner_staff_commission_at(
           'test',$1,($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo')+t.delta*interval '1 second'
         ) r ORDER BY t.delta`, [store.tokenId, days.future],
    );
    expect(result.rows).toEqual([{ delta: -1, active: true }, { delta: 0, active: false }]);
  });

  it('não altera a taxa legada ao agendar uma troca nem mostra a taxa futura à equipe', async () => {
    const store = await employee();
    await db.pool.query(
      `INSERT INTO network.partner_token_commission
        (environment,partner_unit_id,token_id,kind,value,active,updated_by)
       VALUES ('test',$1,$2,'percent',10,true,'integration-test')`,
      [store.partnerUnitId, store.tokenId],
    );
    await rule(store, days.future, false);
    const expected = { kind: 'percent', value: 10, active: true };
    expect(await sales.getPartnerTokenCommission(store.ctx, store.tokenId)).toEqual(expected);
    const ledger = await import('../../src/parceiro/commission-ledger.js');
    expect((await ledger.getPartnerCommissionTeam(store.ctx)).rows[0])
      .toMatchObject({ commission_active: true, commission_value: 10 });
    expect(await ledger.getPartnerMyPerformance(store.ctx))
      .toMatchObject({ commission_active: true, commission_value: 10 });
    expect(await credit(await sell(store))).toEqual([{ amount: '15.00', frequency: 'monthly' }]);
    await sales.upsertPartnerTokenCommission(store.ctx, store.tokenId, { ...expected, value: 20 });
    expect(await credit(await sell(store))).toEqual([{ amount: '30.00', frequency: 'monthly' }]);
    await close();
    expect(await payable(store)).toEqual([{ amount: '45.00', frequency: 'monthly' }]);
  });

  it('soma o mês inteiro com ajuste mesmo quando o histórico mostra só os 200 lançamentos mais recentes', async () => {
    const store = await employee();
    await rule(store, days.past, true);
    const cancelled = await sell(store);
    await db.pool.query(
      `INSERT INTO commerce.partner_orders
        (environment,unit_id,operator_token_id,total_amount,status,fulfillment_mode,awaiting_pickup)
       SELECT 'test',$1,$2,100.10,'paid','pickup',false FROM generate_series(1,201)`,
      [store.unitId, store.tokenId],
    );
    await close();
    await sales.cancelPartnerSale(store.ctx, cancelled, 'Estorno depois do fechamento');

    const { getPartnerMyPerformance } = await import('../../src/parceiro/commission-ledger.js');
    const result = await getPartnerMyPerformance(store.ctx);
    expect(result.sales).toHaveLength(200);
    expect(result.sales[0]).toMatchObject({ canal: 'ajuste', commission_amount: -15 });
    expect(result).toMatchObject({
      movement_count: 202, finalized_sales: 201, gross_sales: 20120.10, commission_amount: 1997.01,
    });
  });

  it('a primeira regra futura não gera valor ou percentual atual para o funcionário', async () => {
    const store = await employee();
    await rule(store, days.future, true);
    expect(await sales.getPartnerTokenCommission(store.ctx, store.tokenId))
      .toEqual({ active: false, kind: 'percent', value: 0 });
    const ledger = await import('../../src/parceiro/commission-ledger.js');
    expect(await ledger.getPartnerMyPerformance(store.ctx))
      .toMatchObject({ commission_active: false, commission_amount: 0, commission_value: 0 });
  });
});
