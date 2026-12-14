import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { applyMigrationFile, buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

const app = Fastify();
let db: IntegrationDb, store: PartnerFixture, other: PartnerFixture, originalGuard: string;
let q: typeof import('../../src/parceiro/queries.js');
const request = (id: string, method: 'PATCH' | 'DELETE', unit = store, token = unit.tokenPlain) => app.inject({
  url: '/parceiro/' + unit.slug + '/api/contas-a-pagar/' + id, method,
  headers: { authorization: 'Bearer ' + token },
  payload: method === 'PATCH' ? { description: 'Novo valor', amount: 125, due_date: '2027-04-05' } : undefined,
});
const manual = async () => (await q.registerPartnerPayable(store.ctx, {
  category: 'rent', description: 'Aluguel', amount: 100, due_date: '2027-04-03',
  status: 'open', idempotency_key: randomUUID(),
})).payable_id;

beforeAll(async () => {
  db = await startPostgres({ throughMigration:'0318_partner_sale_actions.sql' });
  originalGuard = (await db.pool.query(`SELECT prosrc FROM pg_proc
    WHERE oid='finance.guard_partner_staff_commission_payable()'::regprocedure`)).rows[0].prosrc;
  await applyMigrationFile(db.pool,'0319_partner_payable_guard_privileges.sql');
  Object.assign(process.env, {
    NODE_ENV:'test', FAREJADOR_ENV:'test', DATABASE_URL:db.connectionString, DATABASE_SSL:'false',
    PARTNER_DATABASE_URL:buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET:'test-secret', ADMIN_AUTH_TOKEN:'test-token',
  });
  q = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  [store,other] = await Promise.all([createPartnerFixture(db.pool),createPartnerFixture(db.pool)]);
},240000);
afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

it('mantém o corpo do gatilho sem liberar o acesso à tabela de salários nem a execução direta', async () => {
  const {rows:[guard]} = await db.pool.query(`SELECT p.prosrc,p.prosecdef,p.proconfig,
    has_table_privilege('farejador_partner_app','finance.partner_staff_salary_periods','SELECT') salary,
    has_function_privilege('farejador_partner_app',p.oid,'EXECUTE') executable,
    EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      LEFT JOIN pg_roles r ON r.oid=a.grantee
      WHERE a.privilege_type='EXECUTE' AND (a.grantee=0 OR r.rolname IN ('anon','authenticated','partner_app'))) exposed
    FROM pg_proc p WHERE p.oid='finance.guard_partner_staff_commission_payable()'::regprocedure`);
  expect(guard).toEqual({prosrc:originalGuard,prosecdef:true,proconfig:['search_path=pg_catalog'],
    salary:false,executable:false,exposed:false});
});

async function unchanged(id: string) {
  const result = await db.pool.query(`SELECT p.description,p.status,p.amount::int original,
    p.paid_amount::int paid,p.open_amount::int balance,(SELECT count(*)::int FROM audit.events e
      WHERE e.environment=p.environment AND e.entity_id=p.id
        AND e.event_type IN ('partner_payable_updated','partner_payable_cancelled')) changes
    FROM finance.partner_payables_effective p WHERE p.id=$1`,[id]);
  expect(result.rows).toEqual([{description:'Aluguel',status:'open',original:100,paid:40,balance:60,changes:0}]);
}

it.each(['PATCH','DELETE'] as const)('recusa %s de conta já baixada em parte, sem alterar o saldo', async method => {
  const id = await manual();
  const paid = await q.settlePartnerPayable(store.ctx,id,{amount:40,payment_method:'Pix',idempotency_key:randomUUID()});
  expect(paid).toMatchObject({paid:true,closed:false,remaining_balance:'60.00'});
  expect((await request(id,method,other)).statusCode).toBe(404);
  const response = await request(id,method);
  expect(response.statusCode,response.body).toBe(409);
  expect(response.json().error).toBe('payable_has_events');
  await unchanged(id);
});

it.each(['PATCH','DELETE'] as const)('relê os eventos depois que %s aguarda a transação da baixa', async method => {
  const id = await manual();
  const payer = await db.pool.connect();
  try {
    await payer.query('BEGIN');
    const {rows:[{pid}]} = await payer.query('SELECT pg_backend_pid() pid');
    // O gatilho de baixa trava a linha da conta até o COMMIT. O evento existe
    // mas ainda é invisível à conexão da requisição HTTP.
    await payer.query(`INSERT INTO finance.partner_payable_events
      (environment,unit_id,payable_id,amount,paid_at,payment_method,idempotency_key,created_by)
      VALUES ('test',$1,$2,40,now(),'Pix',$3,'test')`,[store.unitId,id,randomUUID()]);
    const pending = request(id,method).then(r=>r);
    await expect.poll(async () => (await db.pool.query(`SELECT EXISTS(SELECT FROM pg_stat_activity s
      WHERE $1::int=ANY(pg_blocking_pids(s.pid))) blocked`,[pid])).rows[0].blocked,
      {timeout:5000,interval:30}).toBe(true);
    await payer.query('COMMIT');
    const response = await pending;
    expect(response.statusCode,response.body).toBe(409);
    expect(response.json().error).toBe('payable_has_events');
    await unchanged(id);
  } finally {
    await payer.query('ROLLBACK');
    payer.release();
  }
},15000);

it('preserva a alteração e o cancelamento da conta manual sem baixa', async () => {
  const id = await manual();
  expect((await request(id,'PATCH')).statusCode).toBe(200);
  expect((await request(id,'DELETE')).statusCode).toBe(200);
});

it('protege a origem de uma compra local sem impedir a baixa financeira', async () => {
  const {purchase_id} = await q.registerPartnerPurchase(store.ctx,{
    supplier_name:'Fornecedor', purchased_at:null, payment_status:'payable', payable_due_date:'2099-04-05',
    idempotency_key:randomUUID(), items:[{product_id:null,item_name:store.stockItemName,tire_size:'90/90-18',
      brand:'Michelin',tire_condition:'meia_vida',quantity:1,unit_cost:120,sale_price:150}],
  });
  const {rows:[{id}]} = await db.pool.query('SELECT id FROM finance.partner_payables WHERE source_purchase_id=$1',[purchase_id]);
  for (const method of ['PATCH','DELETE'] as const) {
    const response = await request(id,method);
    expect(response.statusCode,response.body).toBe(409);
    expect(response.json().error).toBe('payable_linked_to_purchase');
  }
  expect(await q.settlePartnerPayable(store.ctx,id,{payment_method:'Pix',idempotency_key:randomUUID()}))
    .toMatchObject({paid:true,closed:true,amount:'120.00'});
});

it('preserva o sigilo da folha e informa ao proprietário que o título é imutável', async () => {
  const {id:staff} = await q.createPartnerFuncionario(store.ctx,'Exemplo',randomUUID(),randomUUID());
  await q.upsertPartnerTokenPermissions(store.ctx,staff,{financeiro:true},db.pool);
  const token = (await q.mintPartnerSession('test',staff))!.session_token;
  const {payable_id:id} = await q.registerPartnerPayable(store.ctx,{category:'employee',description:'Folha',
    due_date:'2026-12-05',amount:110,idempotency_key:'staff-commission:'+staff+':2026-11'});
  await db.pool.query(`INSERT INTO finance.partner_staff_commission_periods
    (environment,partner_unit_id,unit_id,token_id,competence_month,sales_count,gross_sales,earned_amount,payable_amount,payable_id)
    VALUES ('test',$1,$2,$3,'2026-11-01',1,1100,110,110,$4)`,[store.partnerUnitId,store.unitId,staff,id]);
  for (const method of ['PATCH','DELETE'] as const) {
    expect((await request(id,method,store,token)).statusCode).toBe(404);
    const response = await request(id,method);
    expect(response.statusCode,response.body).toBe(409);
    expect(response.json().error).toBe('partner_staff_commission_payable_immutable');
  }
});
