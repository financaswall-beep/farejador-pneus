import { randomBytes, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

let db: IntegrationDb, q: typeof import('../../src/parceiro/queries.js');
const app = Fastify();
let month: string, next: string, after: string, end: string, future: string;
beforeAll(async () => {
  db = await startPostgres({ timeZone:'UTC' });
  Object.assign(process.env,{
    NODE_ENV:'test',FAREJADOR_ENV:'test',OPERACAO_LOJA_PORTAL:'true',DATABASE_SSL:'false',
    DATABASE_URL:db.connectionString,PARTNER_DATABASE_URL:buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET:'test-secret',ADMIN_AUTH_TOKEN:'test-token',
  });
  q = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  const date = (await db.pool.query(`SELECT m::date::text AS month,
    (m+interval '1 month')::date::text AS next,(m+interval '2 months')::date::text AS after,
    (m+interval '1 month -1 day')::date::text AS last,(m+interval '3 months')::date::text AS future
    FROM (SELECT date_trunc('month',now() AT TIME ZONE 'America/Sao_Paulo') m) d`)).rows[0];
  ({month,next,after,future,last:end}=date);
},240000);
afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});
const call = (store: PartnerFixture, token: string, id: string, body?: object, suffix = '') => app.inject({
  method:body?'POST':'GET', url:'/parceiro/'+store.slug+'/api/funcionarios/'+id+'/contratos'+suffix,
  payload:body,headers:{authorization:'Bearer '+token},
});
async function createGroup(frequency = 'monthly') {
  const stores = await Promise.all(['A','B','C','Z'].map(() => createPartnerFixture(db.pool)));
  const [a,b,c,z] = stores as [PartnerFixture,PartnerFixture,PartnerFixture,PartnerFixture];
  await db.pool.query("UPDATE network.partner_units SET partner_id=$1 WHERE environment='test' AND id IN ($2,$3)",
    [a.partnerId,b.partnerUnitId,c.partnerUnitId]);
  const owner = (await q.setOwnPartnerCredentials(a.ctx,randomUUID(),randomUUID(),true)).session_token;
  await db.pool.query(`UPDATE network.partner_access_tokens dst SET person_id=src.person_id,
      login_username=src.login_username,raw_access_consumed_at=now()
    FROM network.partner_access_tokens src WHERE src.id=$1 AND dst.id IN ($2,$3,$4)`,
    [a.tokenId,b.tokenId,c.tokenId,z.tokenId]);
  const employee = await q.createPartnerFuncionario(a.ctx,'Exemplo',randomUUID(),randomUUID(),undefined,db.pool);
  const ids = [employee.id];
  for (const store of [b,c,z]) {
    ids.push((await db.pool.query(`INSERT INTO network.partner_access_tokens
         (environment,partner_unit_id,token_hash,label,created_by,role,person_id,login_username,raw_access_consumed_at)
       SELECT environment,$1,$2,label,created_by,role,person_id,login_username,now()
         FROM network.partner_access_tokens WHERE id=$3 RETURNING id`,
    [store.partnerUnitId,randomBytes(32).toString('hex'),employee.id])).rows[0].id);
  }
  const salary = (start = month, amount=4000, index=0) => db.pool.query(
    `INSERT INTO network.partner_collaborator_compensation
       (environment,partner_unit_id,token_id,employment_type,base_salary,salary_frequency,payment_day,starts_on,benefits)
     VALUES ('test',$1,$2,'clt',$3,$4,8,$5,'[{"amount":600,"name":"Vale"},{"amount":200,"active":false}]')`,
    [stores[index]!.partnerUnitId,ids[index],amount,frequency,start]);
  await salary();
  const proposal = { starts_on:month,job_role:'gerente',payer_slug:a.slug,unit_slugs:[a.slug,b.slug,c.slug],
    confirm:true,expected:{base_salary:4000,benefits:600,payment_day:8} };
  const send = (data?: object, suffix?: string) => call(a,owner,employee.id,data,suffix);
  const orders: string[] = [];
  async function sell(index: number,amount: number,starts=month,period='monthly') {
    const store = stores[index]!;
    await db.pool.query(`INSERT INTO network.partner_token_commission_history
      (environment,partner_unit_id,token_id,kind,value,active,starts_on,updated_at,settlement_frequency)
      VALUES ('test',$1,$2,'percent',10,true,$3::date,$3::date::timestamp AT TIME ZONE 'America/Sao_Paulo',$4)`,
    [store.partnerUnitId,ids[index],starts,period]);
    const order = await db.pool.query(`INSERT INTO commerce.partner_orders
      (environment,unit_id,operator_token_id,total_amount,status,fulfillment_mode,awaiting_pickup,created_at)
      VALUES ('test',$1,$2,$3,'paid','pickup',false,($4::date+interval '12 hours') AT TIME ZONE 'America/Sao_Paulo') RETURNING id`,
    [store.unitId,ids[index],amount*10,starts]);
    orders.push(order.rows[0].id);
  }
  async function titles() {
    return (await db.pool.query(`SELECT cp.token_id,cp.earned_amount::int earned,cp.payable_amount::int amount,
      cp.competence_month::text AS month,cp.payable_id,b.unit_id,b.due_date::text due_date,b.amount::int bill,
      i.base_salary::int base,i.benefits::int benefits,i.commission_amount::int commission
      FROM finance.partner_staff_commission_periods cp
      LEFT JOIN finance.partner_payables b ON b.id=cp.payable_id
      LEFT JOIN finance.partner_payroll_items i ON i.commission_period_id=cp.id
      WHERE cp.environment='test' AND cp.token_id=ANY($1::uuid[]) AND cp.settlement_frequency='monthly'
      ORDER BY cp.competence_month,cp.token_id`,[ids])).rows;
  }
  return { a,b,c,z,ids,owner,send,proposal,orders,sell,titles,salary };
}

const run = async (date: string) => {
  for (const name of ['commission_rollover','payroll_seed','salary_rollover']) {
    await db.pool.query("SELECT finance.run_partner_staff_"+name+"('test',$1)",[date+' 04:00-03']);
  }
};

it('consolida R$ 5.300 uma vez na pagadora e mantém cada venda e comissão na origem',async () => {
  const f = await createGroup();
  const choices = await f.send();
  expect(choices.statusCode,choices.body).toBe(200);
  expect(choices.headers['cache-control']).toContain('no-store');
  expect(choices.json().units).toHaveLength(3);
  const attempts = await Promise.all([f.send(f.proposal),f.send(f.proposal)]);
  expect(attempts.map(x=>x.statusCode).sort()).toEqual([201,409]);
  const id = attempts.find(x=>x.statusCode===201)!.json().id;
  await f.sell(0,300); await f.sell(1,250); await f.sell(2,150);
  await db.pool.query("SELECT finance.run_partner_staff_payroll_seed('test',$1)",[next+' 04:00-03']);
  expect(await f.titles()).toEqual([]);
  await Promise.all([run(next),run(next)]);
  const first = await f.titles();
  expect(first).toHaveLength(3);
  expect(first.filter(r=>r.payable_id)).toEqual([expect.objectContaining({
    unit_id:f.a.unitId,token_id:f.ids[0],earned:300,base:4000,benefits:600,commission:700,amount:5300,bill:5300,
    due_date:next.slice(0,8)+'08',
  })]);
  expect(first.map(r=>r.earned).sort()).toEqual([150,250,300]);
  const {rows} = await db.pool.query(`SELECT p.token_id,e.commission_amount::int amount
    FROM finance.partner_staff_commission_entries e
    JOIN finance.partner_staff_commission_periods p ON p.id=e.settlement_period_id AND p.unit_id=e.unit_id
      AND p.token_id=e.token_id
    WHERE e.token_id=ANY($1::uuid[])`,[f.ids]);
  expect(rows).toHaveLength(3);
  expect((await db.pool.query(`SELECT count(*)::int n FROM finance.partner_payables
    WHERE unit_id=ANY($1::uuid[]) AND category='employee'`,[[f.a.unitId,f.b.unitId,f.c.unitId]])).rows[0].n).toBe(1);
  const summary = (await f.send()).json().contracts[0];
  expect(summary).toMatchObject({id,job_role:'gerente',payer_slug:f.a.slug,statements:[{
    month,total_due:5300,base_salary:4000,benefits:600,commission_amount:700,status:'open',
  }]});
  expect(summary.statements[0].origins.map((r:any)=>r.commission_amount).sort()).toEqual([150,250,300]);
  expect((await f.send({confirm:true},'/'+id+'/cancelar')).statusCode).toBe(409);
  await expect(db.pool.query("UPDATE finance.partner_payables SET amount=9 WHERE id=$1",
    [first.find(r=>r.payable_id).payable_id])).rejects.toThrow(/immutable/);
  const bill = first.find(r=>r.payable_id).payable_id;
  expect((await q.settlePartnerPayable(f.b.ctx,bill,{amount:500,payment_method:'Pix'})).paid).toBe(false);
  const request={amount:500,payment_method:'Pix',idempotency_key:randomUUID()};
  await q.settlePartnerPayable(f.a.ctx,bill,request);
  await q.settlePartnerPayable(f.a.ctx,bill,request);
  expect((await f.send()).json().contracts[0].statements[0]).toMatchObject({status:'partial',open_amount:4800});
  await q.settlePartnerPayable(f.a.ctx,bill,{expected_open_amount:4800,payment_method:'Pix'});
  expect((await f.send()).json().contracts[0].statements[0]).toMatchObject({status:'paid',open_amount:0});
  await run(next);
  expect(await f.titles()).toEqual(first);
  expect((await db.pool.query('SELECT count(*)::int n,sum(amount)::int total FROM finance.partner_payable_events WHERE payable_id=$1',
    [bill])).rows).toEqual([{n:2,total:5300}]);
});

it('exige titular autorizado, mesma empresa, vínculo válido, fixo revisado e consentimento',async () => {
  const f=await createGroup(), id=f.ids[0]!;
  const employee = (await q.mintPartnerSession('test',id))!.session_token;
  expect((await call(f.a,employee,id,f.proposal)).statusCode).toBe(403);
  expect((await f.send({...f.proposal,confirm:false})).statusCode).toBe(400);
  expect((await f.send({...f.proposal,unit_slugs:[f.a.slug,f.z.slug]})).statusCode).toBe(404);
  expect((await f.send({...f.proposal,payer_slug:f.b.slug})).statusCode).toBe(409);
  expect((await f.send({...f.proposal,expected:{...f.proposal.expected,base_salary:4001}})).json().error).toBe('payroll_changed');
  const sent = await f.send(f.proposal);
  expect(sent.statusCode,sent.body).toBe(201);
  await db.pool.query("UPDATE network.partner_access_tokens SET revoked_at=now() WHERE id=$1",[f.c.tokenId]);
  expect((await f.send()).json().contracts).toEqual([]);
  expect((await f.send({confirm:true},'/'+sent.json().id+'/cancelar')).statusCode).toBe(404);
});

it('cancelar antes de fechar mantém fluxo local e contas fechadas impedem adesão retroativa',async () => {
  const f=await createGroup();
  const sent = await f.send(f.proposal);
  expect((await f.send({confirm:true},'/'+sent.json().id+'/cancelar')).statusCode).toBe(200);
  await f.sell(1,250); await run(next);
  expect((await f.titles()).map(r=>r.bill).sort()).toEqual([250,4600]);
  expect((await f.send(f.proposal)).json().error).toBe('payroll_period_closed');
});

it('não duplica fixo semanal e não mistura comissões semanais com a conta mensal',async () => {
  const w=await createGroup('weekly');
  expect((await w.send(w.proposal)).json().error).toBe('contract_weekly');
  const f=await createGroup();
  expect((await f.send(f.proposal)).statusCode).toBe(201);
  await f.sell(1,120,month,'weekly');
  await run(after);
  expect((await f.titles()).filter(r=>r.bill).map(r=>r.bill)).toEqual([4600,4600]);
  const weeks = await db.pool.query(`SELECT payable_amount::int total FROM finance.partner_staff_commission_periods
    WHERE token_id=$1 AND settlement_frequency='weekly'`,[f.ids[1]]);
  expect(weeks.rows).toEqual([{total:120}]);
  const wages = await db.pool.query("SELECT salary_amount::int FROM finance.partner_staff_salary_periods WHERE token_id=$1",[w.ids[0]]);
  expect(wages.rows.length).toBeGreaterThan(1);
  expect(wages.rows.every(r=>r.salary_amount===4000)).toBe(true);
});

it('mantém a origem da reversão, não desconta do salário e não reescreve período pago',async () => {
  const f=await createGroup();
  expect((await f.send(f.proposal)).statusCode).toBe(201);
  await f.sell(1,250); await run(next);
  const first=await f.titles();
  expect(first.find(r=>r.bill).bill).toBe(4850);
  await db.pool.query("UPDATE commerce.partner_orders SET status='cancelled' WHERE id=$1",[f.orders[0]]);
  await run(after);
  expect((await f.titles()).filter(r=>r.month===month)).toEqual(first);
  expect((await f.titles()).find(r=>r.month===next&&r.bill).bill).toBe(4600);
  await f.sell(1,320,after); await run(future);
  expect((await f.titles()).find(r=>r.month===after&&r.bill).bill).toBe(4670);
  const adj=await db.pool.query(`SELECT a.amount::int amount,p.token_id AS origin FROM finance.partner_staff_commission_adjustments a
    JOIN finance.partner_staff_commission_periods p ON p.id=a.settlement_period_id AND p.unit_id=a.unit_id
    WHERE a.token_id=$1`,[f.ids[1]]);
  expect(adj.rows).toEqual([{amount:-250,origin:f.ids[1]}]);
});

it('encerrar a consolidação preserva o salário local e impede mudança de pagadora no mês vigente',async () => {
  const f=await createGroup();
  const sent = await f.send(f.proposal);
  await expect(f.salary(next,8000)).rejects.toThrow('payroll_payer_conflict');
  const ended=await f.send({confirm:true,ends_on:end},'/'+sent.json().id+'/encerrar');
  expect(ended.statusCode,ended.body).toBe(200);
  await f.salary(next,4500);
  await f.sell(1,250,next);
  await run(after);
  expect((await f.titles()).filter(r=>r.bill&&r.month===next).map(r=>r.bill).sort()).toEqual([250,5100]);
});

it('suspender ou desligar acessos não encerra o contrato nem paga em duplicidade',async () => {
  const f=await createGroup();
  expect((await f.send(f.proposal)).statusCode).toBe(201);
  await q.setStaffAccessSuspension(f.b.ctx,f.ids[1]!,true);
  await q.revokePartnerFuncionario(f.a.ctx,f.ids[0]!);
  await run(after);
  expect((await f.titles()).filter(r=>r.bill).map(r=>r.bill)).toEqual([4600,4600]);
  expect((await f.send()).json().contracts[0].statements).toHaveLength(2);
});

it('impede que recontratação de outro vínculo reative salário concorrente do mesmo empregador', async () => {
  const f=await createGroup();
  await f.salary(next,2500,2);
  await q.revokePartnerFuncionario(f.c.ctx,f.ids[2]!);
  const response=await f.send({...f.proposal,unit_slugs:[f.a.slug,f.b.slug]});
  expect(response.statusCode,response.body).toBe(201);
  await q.revokePartnerFuncionario(f.a.ctx,f.ids[0]!);
  await expect(q.reactivatePartnerFuncionario(f.c.ctx,f.ids[2]!)).rejects.toThrow('payroll_payer_conflict');
});
