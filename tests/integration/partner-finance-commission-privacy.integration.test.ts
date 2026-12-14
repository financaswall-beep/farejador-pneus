import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

let db: IntegrationDb, store: PartnerFixture;
let finance: typeof import('../../src/parceiro/queries.js');
let cashier: string, seller: string;
const app = Fastify();
const path = (route: string) => '/parceiro/' + store.slug + '/api/' + route;
const owner = () => ({ 'x-partner-token': store.tokenPlain });
const read = (route: string, headers: Record<string, string>) => app.inject({ url: path(route), headers });

async function profile(comissoes_equipe: boolean, resumo = false) {
  await finance.upsertPartnerTokenPermissions(store.ctx, cashier, {
    financeiro: true, comissoes_equipe, resumo, faturamento: resumo,
  }, db.pool);
  const { session_token } = await finance.mintPartnerSession('test', cashier);
  return { authorization: 'Bearer ' + session_token };
}

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env, {
    NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: db.connectionString, DATABASE_SSL: 'false',
    PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'fixture-test',
  });
  finance = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  store = await createPartnerFixture(db.pool);
  cashier = (await finance.createPartnerFuncionario(store.ctx, 'Caixa', 'caixa.local', randomUUID())).id;
  seller = (await finance.createPartnerFuncionario(store.ctx, 'Vendedor', 'vendedor.local', randomUUID())).id;
}, 180000);

afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

it('restringe contas, baixas e despesas das comissões sem alterar o caixa ou esconder despesas comuns de funcionários', async () => {
  const headers = await profile(false);
  const kind = { amount: 110, category: 'employee' as const, due_date: '2026-12-01' };
  const commissionKey = 'staff-commission:' + seller + ':2026-11';
  const { payable_id: secret } = await finance.registerPartnerPayable(store.ctx, {
    ...kind, description: 'Fechamento privado', idempotency_key: commissionKey,
  });
  const { payable_id: regular } = await finance.registerPartnerPayable(store.ctx, { ...kind, description: 'Reembolso' });
  await db.pool.query(`INSERT INTO finance.partner_staff_commission_periods
    (environment,partner_unit_id,unit_id,token_id,competence_month,sales_count,gross_sales,earned_amount,payable_amount,payable_id)
    VALUES ('test',$1,$2,$3,'2026-11-01',1,1100,110,110,$4)`,
    [store.partnerUnitId, store.unitId, seller, secret]);
  for (const suffix of ['', '?arquivados=1']) {
    const bills = await read('contas-a-pagar' + suffix, headers);
    expect(bills.statusCode, bills.body).toBe(200);
    expect(bills.headers['cache-control']).toContain('no-store');
    expect(bills.json().rows).toEqual([expect.objectContaining({ id: regular })]);
    expect((await read('contas-a-pagar' + suffix, owner())).json().rows).toHaveLength(2);
  }
  const projection = await read('fluxo-caixa', headers);
  expect(projection.statusCode).toBe(200);
  expect(projection.json()).toEqual((await read('fluxo-caixa', owner())).json());
  expect(projection.body).not.toContain(secret);
  expect(projection.body).not.toContain('Vendedor');
  const url = path('contas-a-pagar/' + secret);
  const payload = { payment_method: 'Pix', idempotency_key: randomUUID() };
  expect((await app.inject({ method: 'PATCH', url, headers, payload: { ...kind, description: 'Alterar' } })).statusCode).toBe(404);
  expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(404);
  expect((await app.inject({ method: 'POST', url: url + '/pagar', headers, payload })).statusCode).toBe(404);
  const payment = await app.inject({ method: 'POST', url: url + '/pagar', headers: owner(), payload });
  expect(payment.statusCode, payment.body).toBe(200);
  const repeat = await app.inject({ method: 'POST', url: url + '/pagar', headers: owner(), payload });
  expect(repeat.json()).toEqual(payment.json());
  expect((await app.inject({ method: 'POST', url: url + '/pagar', headers, payload })).statusCode).toBe(404);
  const cash = await app.inject({ method: 'POST', url: path('contas-a-pagar/' + regular + '/pagar'), headers });
  expect(cash.statusCode, cash.body).toBe(200);
  const expenses = await read('despesas?arquivados=1', headers);
  expect(expenses.statusCode, expenses.body).toBe(200);
  expect(expenses.json().rows).toEqual([expect.objectContaining({ description: 'Reembolso' })]);
  const authorized = (await read('despesas', owner())).json().rows;
  // O fechamento pode consolidar remuneração e substituir a descrição pela da folha.
  const { rows: [hidden] } = await db.pool.query(
    'SELECT id FROM finance.partner_expenses WHERE environment=$1 AND unit_id=$2 AND source_payable_id=$3',
    ['test', store.unitId, secret],
  );
  expect(authorized).toContainEqual(expect.objectContaining({ id: hidden.id }));
  expect((await app.inject({ method: 'DELETE', url: path('despesas/' + hidden.id), headers })).statusCode).toBe(404);
  // O Resumo mantém o caixa oficial, mas cada baixa individual segue a permissão de equipe.
  const summary = async (access: Record<string, string>) => {
    const response = await read('resumo', access);
    expect(response.statusCode, response.body).toBe(200);
    return response.json().rows[0];
  };
  const ownerSummary = await summary(owner());
  const reference = hidden.id.slice(0, 8);
  expect(ownerSummary.recent_events).toContainEqual(expect.objectContaining({ kind: 'expense', reference }));
  const restricted = await summary(await profile(false, true));
  const visible = { ...ownerSummary };
  for (const field of ['stock_items','low_stock_items','cogs_month','known_cogs_month',
    'pending_cost_items_month','pending_cost_revenue_month','has_pending_cost_month','confirmed_result_month',
    'estimated_result_month','result_competencia_month','gross_result_month']) {
    expect(ownerSummary).toHaveProperty(field);
    expect(restricted).not.toHaveProperty(field);
    delete visible[field];
  }
  expect(restricted).toEqual({
    ...visible,
    recent_events: [expect.objectContaining({ kind: 'expense', description: 'Reembolso' })],
  });
  const manager = await profile(true, true);
  expect((await summary(manager)).recent_events).toContainEqual(expect.objectContaining({ kind: 'expense', reference }));
  expect((await read('contas-a-pagar', manager)).json().rows).toHaveLength(2);
  expect((await read('despesas', manager)).json().rows).toEqual(authorized);
});

it('reserva ao dono salário semanal, mensal com comissão e benefícios, inclusive depois da baixa', async () => {
  const { savePartnerOperationCompensation } = await import('../../src/parceiro/operation-team.js');
  const { rows: [calendar] } = await db.pool.query(`
    SELECT today::text, (today + 7 - extract(dow FROM today)::int)::text AS next_sunday,
           date_trunc('month',today)::date::text AS month
    FROM (SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date AS today) dates`);
  const employee = async (name: string, salary: number, benefit: number, weekly = false) => {
    const { id } = await finance.createPartnerFuncionario(store.ctx, name, name + '.local', randomUUID());
    await savePartnerOperationCompensation(store.ctx, id, {
      employment_type: 'clt', salary_frequency: weekly ? 'weekly' : 'monthly',
      base_salary: salary, payment_day: 5, payment_method: 'pix',
      starts_on: weekly ? calendar.next_sunday : calendar.today,
      benefits: benefit ? [{ name: 'Alimentação', active: true, amount: benefit }] : [],
    }, db.pool);
    return id;
  };
  const weekly = await employee('Semanal', 600, 0, true);
  const monthly = await employee('Mensal', 4000, 600);
  const benefits = await employee('Auxilio', 0, 450);
  await db.pool.query(`SELECT finance.run_partner_staff_salary_rollover(
    'test', ($1::date + 7 + time '12:00') AT TIME ZONE 'America/Sao_Paulo')`, [calendar.next_sunday]);
  const { rows: [week] } = await db.pool.query(
    "SELECT payable_id FROM finance.partner_staff_salary_periods WHERE environment='test' AND token_id=$1", [weekly],
  );
  const { rows: periods } = await db.pool.query(`INSERT INTO finance.partner_staff_commission_periods
      (environment,partner_unit_id,unit_id,token_id,competence_month,sales_count,gross_sales,earned_amount,payable_amount)
    VALUES ('test',$1,$2,$3,$5,1,3000,300,300), ('test',$1,$2,$4,$5,0,0,0,0)
    RETURNING payable_id, payable_amount`, [store.partnerUnitId, store.unitId, monthly, benefits, calendar.month]);
  expect(periods.map(row => Number(row.payable_amount)).sort()).toEqual([450, 4900]);
  const ids = [week.payable_id, ...periods.map(row => row.payable_id)];
  const ownerBills = await read('contas-a-pagar', owner());
  for (const id of ids) expect(ownerBills.body).toContain(id);
  const payment = { payment_method: 'Pix', idempotency_key: randomUUID() };
  for (const commissions of [false, true]) {
    const headers = await profile(commissions, true);
    for (const suffix of ['', '?arquivados=1']) {
      const bills = await read('contas-a-pagar' + suffix, headers);
      expect(bills.statusCode, bills.body).toBe(200);
      for (const id of ids) expect(bills.body).not.toContain(id);
      expect(bills.body).not.toContain('Semanal');
    }
    for (const id of ids) {
      const url = path('contas-a-pagar/' + id);
      const payload = { description: 'Alterar', amount: 50, category: 'employee', due_date: calendar.today };
      expect((await app.inject({ method: 'PATCH', url, headers, payload })).statusCode).toBe(404);
      expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url: url + '/pagar', headers, payload: payment })).statusCode).toBe(404);
    }
  }
  const pay = path('contas-a-pagar/' + week.payable_id + '/pagar');
  const paid = await app.inject({ method: 'POST', url: pay, headers: owner(), payload: payment });
  expect(paid.statusCode, paid.body).toBe(200);
  const { rows: [expense] } = await db.pool.query(
    "SELECT id,description FROM finance.partner_expenses WHERE environment='test' AND source_payable_id=$1",
    [week.payable_id],
  );
  const headers = await profile(true, true);
  expect((await app.inject({ method: 'POST', url: pay, headers, payload: payment })).statusCode).toBe(404);
  const expenses = await read('despesas?arquivados=1', headers);
  expect(expenses.statusCode).toBe(200);
  expect(expenses.body).not.toContain(expense.id);
  expect((await read('resumo', owner())).body).toContain(expense.id.slice(0, 8));
  expect((await read('resumo', headers)).body).not.toContain(expense.id.slice(0, 8));
  await app.inject({ method: 'POST', url: path('itens/expense/' + expense.id + '/arquivar'), headers });
  expect((await read('despesas', owner())).body).toContain(expense.id);
  expect((await app.inject({ method: 'DELETE', url: path('despesas/' + expense.id), headers })).statusCode).toBe(404);
  // A busca por despesas semelhantes também não pode devolver o ID da folha.
  const regular = await finance.registerPartnerPayable(store.ctx, {
    description: expense.description, amount: 600, due_date: calendar.today,
  });
  const other = await app.inject({ method: 'POST', headers, url: path('contas-a-pagar/' + regular.payable_id + '/pagar') });
  expect(other.statusCode, other.body).toBe(200);
});

it('reserva as chaves internas de comissão, salário, folha e baixa para não revelar IDs por colisão', async () => {
  const headers = await profile(false);
  for (const key of ['staff-commission:' + seller + ':2026-11', 'staff-commission-week:' + seller + ':2026-11-02',
    'staff-payroll:' + seller + ':2026-11', 'staff-salary-weekly:' + seller + ':2026-11-01']) {
    const payload = { category: 'employee', amount: 12, description: 'Teste', idempotency_key: key };
    expect((await app.inject({ method: 'POST', url: path('contas-a-pagar'), headers, payload })).statusCode).toBe(400);
  }
  const payload = { category: 'employee_payment', amount: 12, description: 'Teste', idempotency_key: 'payable:' + randomUUID() + ':expense' };
  expect((await app.inject({ method: 'POST', url: path('despesas'), headers, payload })).statusCode).toBe(400);
});
