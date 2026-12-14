import { randomBytes, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

let db: IntegrationDb, a: PartnerFixture, b: PartnerFixture, c: PartnerFixture, d: PartnerFixture;
let q: typeof import('../../src/parceiro/queries.js');
let month: string, next: string;
const app = Fastify();
const call = (u: PartnerFixture, path: string, method: 'GET'|'POST'|'PUT'|'DELETE' = 'GET',
              payload?: Record<string, unknown>, session = u.tokenPlain) =>
  app.inject({ method, url: '/parceiro/' + u.slug + '/api/' + path, payload,
    headers: { authorization: 'Bearer ' + session } });
const pay = (base_salary = 4000, starts_on = month, benefit = 600) => ({
  base_salary, starts_on, payment_day: 5, payment_method: 'pix', salary_frequency: 'monthly',
  employment_type: 'clt', benefits: benefit ? [{ name: 'Alimentação', amount: benefit, active: true }] : [],
});
const salary = (store: PartnerFixture, id: string, value = pay()) =>
  call(store, 'equipe/' + id + '/remuneracao', 'PUT', value);
const permission = {
  vendas: true, estoque: false, pedidos: true, clientes: false, retiradas: false, financeiro: false,
  entregas: false, resumo: false, compras: false, colaboradores: false, catalogo: false, batepapo: false,
  minhas_vendas: true, atribuir_vendas: false, faturamento: false, comissoes_equipe: false,
};
const config = () => ({
  job_role: 'vendedor', permissions: permission, compensation: pay(),
  commission: { active: true, kind: 'fixed', basis: 'sale', value: 50, starts_on: month },
});
const employee = async () => (await q.createPartnerFuncionario(
  a.ctx, 'Funcionário de teste', randomUUID(), randomUUID(), permission, db.pool, 'vendedor',
)).id;
async function link(store: PartnerFixture, original: string) {
  const { rows } = await db.pool.query(`
    INSERT INTO network.partner_access_tokens
      (environment,partner_unit_id,token_hash,label,created_by,role,person_id,
       login_username,login_password_hash,login_password_set_at)
    SELECT environment,$1,$2,label,created_by,role,person_id,login_username,login_password_hash,login_password_set_at
      FROM network.partner_access_tokens WHERE environment='test' AND id=$3 RETURNING id`,
    [store.partnerUnitId, randomBytes(32).toString('hex'), original]);
  return rows[0].id as string;
}
beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env, {
    NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: db.connectionString, DATABASE_SSL: 'false',
    PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'fixture-test',
  });
  q = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  (await import('../../src/parceiro/route-operation-team.js')).registerPartnerOperationTeamRoutes(app);
  [a,b,c,d] = await Promise.all([1,2,3,4].map(() => createPartnerFixture(db.pool)));
  await db.pool.query("UPDATE network.partner_units SET partner_id=$1 WHERE environment='test' AND id IN ($2,$3)",
    [a.partnerId,b.partnerUnitId,d.partnerUnitId]);
  const date = (await db.pool.query(`SELECT m::date::text AS first,(m+interval '1 month')::date::text AS next
    FROM (SELECT date_trunc('month',now() AT TIME ZONE 'America/Sao_Paulo') AS m) d`)).rows[0];
  month = date.first; next = date.next;
}, 180000);
afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

it('não derruba a sessão nem restaura permissões ou comissão antigas ao mudar só o salário', async () => {
  const id = await employee(), route = 'equipe/' + id + '/configuracao';
  const initial = await call(a, route, 'PUT', config());
  expect(initial.statusCode, initial.body).toBe(200);
  const session = (await q.mintPartnerSession('test', id)).session_token;
  const me = () => call(a, 'me', 'GET', undefined, session);
  expect((await me()).statusCode).toBe(200);
  const edit = await call(a, route, 'PUT', {
    sections: ['compensation'], job_role: 'estoque',
    permissions: { ...permission, financeiro: true, vendas: false },
    commission: { ...config().commission, value: 90 }, compensation: pay(4500),
  });
  expect(edit.statusCode, edit.body).toBe(200);
  expect(edit.json()).toMatchObject({
    permissions: { member: { job_role: 'vendedor' }, permissions: { financeiro: false, vendas: true } },
    commission: { value: 50 }, compensation: { base_salary: 4500 },
  });
  expect((await me()).statusCode).toBe(200);
  // Também os painéis antigos mandam o corpo inteiro, sem sections.
  expect((await call(a, route, 'PUT', config())).statusCode).toBe(200);
  expect((await me()).statusCode).toBe(200);
  const changed = await call(a, route, 'PUT', {
    ...config(), sections: ['access'], permissions: { ...permission, vendas: false },
  });
  expect(changed.statusCode).toBe(200);
  expect((await me()).statusCode).toBe(401);
  expect((await call(a, route, 'PUT', { ...config(), sections: [] })).statusCode).toBe(400);
});

it('distingue a comissão vigente por item do agendamento geral do próximo mês', async () => {
  const id = await employee(), route = 'equipe/' + id + '/comissao';
  const rules = { tire: { kind: 'fixed', value: 5 }, service: { kind: 'percent', value: 10 }, other: { kind: 'none', value: 0 } };
  const current = await call(a,route,'PUT',{ ...config().commission,itemized:true,item_rules:rules });
  expect(current.statusCode,current.body).toBe(200);
  const scheduled = await call(a,route,'PUT',{ ...config().commission,starts_on:next });
  expect(scheduled.statusCode,scheduled.body).toBe(200);
  expect(scheduled.json()).toMatchObject({ itemized:false, starts_on:next, member:{ commission_itemized:true } });
  const team = (await call(a,'equipe')).json();
  expect(team.members).toContainEqual(expect.objectContaining({ id,commission_itemized:true,commission_active:true }));
});

it('recusa duas pagadoras simultâneas da mesma empresa sem misturar empregadores', async () => {
  const id = await employee(), other = await link(b,id), independent = await link(c,id);
  const saves = await Promise.all([salary(a,id), salary(b,other)]);
  expect(saves.map(r => r.statusCode).sort()).toEqual([200,409]);
  expect(saves.find(r => r.statusCode === 409)?.json().error).toBe('payroll_payer_conflict');
  expect((await salary(c, independent)).statusCode).toBe(200);
  const result = await db.pool.query(
    'SELECT token_id FROM network.partner_collaborator_compensation WHERE token_id=ANY($1::uuid[])',
    [[id, other]],
  );
  expect(result.rowCount).toBe(1);
});

it('permite comissão local, barra a sobreposição futura e mantém a transação inteira', async () => {
  const id = await employee(), other = await link(b,id);
  expect((await salary(a,id,pay(0,next,300))).statusCode).toBe(200);
  const duplicate = await call(b,'equipe/'+other+'/configuracao','PUT',config());
  expect(duplicate.statusCode,duplicate.body).toBe(409);
  const permissions = await call(b,'equipe/'+other+'/permissoes');
  expect(permissions.json()).toMatchObject({member:{job_role:'colaborador'},permissions:{vendas:false}});
  const local = await call(b,'equipe/'+other+'/configuracao','PUT',{...config(),sections:['commission']});
  expect(local.statusCode,local.body).toBe(200);
  expect(local.json()).toMatchObject({commission:{value:50},compensation:{base_salary:0}});
  expect((await salary(b,other,pay(0,next,0))).statusCode).toBe(200);
  expect((await salary(b,other,pay(2500,month,0))).statusCode).toBe(200);
});

it('impede reativação que reabriria duas remunerações e preserva o inativo', async () => {
  const id = await employee(), other = await link(b,id);
  expect((await salary(a,id)).statusCode).toBe(200);
  expect((await call(a,'funcionarios/'+id,'DELETE')).statusCode).toBe(200);
  expect((await call(a,'equipe/'+id+'/permissoes')).statusCode).toBe(404);
  // O primeiro vínculo ainda tem direito ao mês da saída.
  expect((await salary(b,other,pay(4000,month))).statusCode).toBe(409);
  expect((await salary(b,other,pay(4000,next))).statusCode).toBe(200);
  const activate = () => call(a,'funcionarios/'+id+'/reativar','POST');
  expect((await activate()).statusCode).toBe(409);
  expect((await call(a,'equipe/'+id+'/permissoes')).statusCode).toBe(404);
  expect((await salary(b,other,pay(0,next,0))).statusCode).toBe(200);
  expect((await activate()).statusCode).toBe(200);
});

it('evita dois salários integrais mesmo com um zero agendado para o meio do mês', async () => {
  const id = await employee(), other = await link(b,id);
  const day15 = next.slice(0,8) + '15';
  expect((await salary(a,id)).statusCode).toBe(200);
  expect((await salary(a,id,pay(0,day15,0))).statusCode).toBe(200);
  expect((await salary(b,other,pay(4000,day15))).statusCode).toBe(409);
  expect((await call(a,'funcionarios/'+id,'DELETE')).statusCode).toBe(200);
  expect((await salary(b,other,pay(4000,day15))).statusCode).toBe(200);
});

it('soma 5.300 em três unidades com salário e benefícios uma vez e comissões locais', async () => {
  const id = await employee();
  const ids = [id,await link(b,id),await link(d,id)];
  const stores = [a,b,d];
  for (const [i,store] of stores.entries()) {
    expect((await salary(store,ids[i]!)).statusCode).toBe(i ? 409 : 200);
  }
  const totals: number[] = [];
  for (const [i,store] of stores.entries()) {
    const { rows: [period] } = await db.pool.query(`
      INSERT INTO finance.partner_staff_commission_periods
        (environment,partner_unit_id,unit_id,token_id,competence_month,sales_count,gross_sales,earned_amount,payable_amount)
      VALUES ('test',$1,$2,$3,$4,1,3000,$5,$5) RETURNING payable_amount`,
      [store.partnerUnitId,store.unitId,ids[i],month,[300,250,150][i]]);
    totals.push(Number(period.payable_amount));
  }
  expect(totals).toEqual([4900,250,150]);
  expect(totals.reduce((acc, amount) => acc + amount,0)).toBe(5300);
  expect((await salary(a,id,pay(0,month,0))).statusCode).toBe(200);
  expect((await salary(b,ids[1]!,pay(4000,month))).statusCode).toBe(409);
});

it('mostra o saldo de 4.400, rejeita saldo antigo e só liquida pela forma escolhida', async () => {
  const id = await employee();
  expect((await call(a, 'equipe/' + id + '/configuracao', 'PUT', config())).statusCode).toBe(200);
  const { rows: [period] } = await db.pool.query(`
    INSERT INTO finance.partner_staff_commission_periods
      (environment,partner_unit_id,unit_id,token_id,competence_month,sales_count,gross_sales,earned_amount,payable_amount)
    VALUES ('test',$1,$2,$3,$4,1,3000,300,300) RETURNING payable_id, payable_amount`,
    [a.partnerUnitId, a.unitId, id, month]);
  expect(Number(period.payable_amount)).toBe(4900);
  const route = 'financeiro-comissoes/' + id;
  const settle = (total: number) => call(a,route+'/pagar','POST',{
    payment_target_id:period.payable_id, expected_open_amount:total, payment_method:'Transferência',
  });
  const balance = async () => (await call(a,route)).json().collaborator.payment_total;
  expect(await balance()).toBe(4900);
  const url = 'contas-a-pagar/' + period.payable_id + '/pagar';
  const partial = await call(a,url,'POST',{ amount:500, payment_method:'Pix', idempotency_key:randomUUID() });
  expect(partial.statusCode,partial.body).toBe(200);
  expect(await balance()).toBe(4400);
  const stale = await settle(4900);
  expect(stale.statusCode, stale.body).toBe(409);
  expect(stale.json().error).toBe('payable_balance_changed');
  expect((await call(a,url,'POST',{expected_open_amount:4900, payment_method:'Pix'})).statusCode).toBe(409);
  expect(await balance()).toBe(4400);
  const final = await settle(4400);
  expect(final.statusCode, final.body).toBe(200);
  expect((await settle(4400)).statusCode).toBe(409);
  const events = await db.pool.query(
    'SELECT amount::int, payment_method FROM finance.partner_payable_events WHERE payable_id=$1 ORDER BY amount',
    [period.payable_id]);
  expect(events.rows).toEqual([{amount:500,payment_method:'Pix'},{amount:4400,payment_method:'Transferência'}]);
});
