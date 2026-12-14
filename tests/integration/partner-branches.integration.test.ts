import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

const app = Fastify(), password = 'senha-ficticia-teste', matrix = '/admin/api/partners/branches';
const admin = {authorization:'Bearer admin-de-teste'};
let db: IntegrationDb, a: PartnerFixture, b: PartnerFixture, owner: string, other: string;
let q: typeof import('../../src/parceiro/queries.js');
const api = (slug:string) => '/parceiro/'+slug+'/api/';
const auth = (token:string) => ({authorization:'Bearer '+token});
const request = (name:string) => ({
  name,city:'Niterói',address:'Rua da Filial, 110',phone:'(21) 98888-7777',idempotency_key:randomUUID(),
});
const submit = (payload:object,token=owner,slug=a.slug) =>
  app.inject({method:'POST',url:api(slug)+'filiais',headers:auth(token),payload});
const review = (id:string,decision='approved',reason?:string) =>
  app.inject({method:'POST',url:matrix+'/'+id+'/review',headers:admin,payload:{decision,reason}});
const toggle = (unit:string,value:boolean) =>
  app.inject({method:'PUT',url:'/admin/api/partners/'+unit+'/network-orders',headers:admin,payload:{accepts_network_orders:value}});
const rows = async (token:string,slug:string) =>
  (await app.inject({method:'GET',url:api(slug)+'filiais',headers:auth(token)})).json().rows;

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env,{
    NODE_ENV:'test',FAREJADOR_ENV:'test',OPERACAO_LOJA_PORTAL:'true',DATABASE_SSL:'false',
    DATABASE_URL:db.connectionString,PARTNER_DATABASE_URL:buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET:'test-secret',ADMIN_AUTH_TOKEN:'admin-de-teste',ADMIN_BEARER_FALLBACK_ENABLED:'true',
  });
  q = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  (await import('../../src/network/partner-branches.route.js')).registerPartnerBranchRoutes(app);
  await (await import('../../src/admin/painel/route-parceiros.js')).registerPainelParceiros(app);
  a = await createPartnerFixture(db.pool);
  b = await createPartnerFixture(db.pool);
  owner = (await q.setOwnPartnerCredentials(a.ctx,'dono.filiais',password,true)).session_token;
  other = (await q.setOwnPartnerCredentials(b.ctx,'outra.empresa',password,true)).session_token;
  await db.pool.query(`UPDATE network.partners SET commercial_model='hybrid',commission_percent=5,monthly_fee=100
    WHERE id=$1`,[a.partnerId]);
},240000);

afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

it('exige sessão pessoal de dono e rejeita destino, contrato ou ativação enviados no corpo', async () => {
  const raw = await createPartnerFixture(db.pool);
  expect((await submit(request('Rua 1'),raw.tokenPlain,raw.slug)).statusCode).toBe(403);
  const user = await q.createPartnerFuncionario(a.ctx,'Pessoa','gerente.teste',password,undefined,db.pool,'gerente');
  const token = (await q.mintPartnerSession('test',user.id))!.session_token;
  expect((await submit(request('Rua 2'),token)).statusCode).toBe(403);
  expect((await submit(request('Rua 3'),owner,b.slug)).statusCode).toBeGreaterThanOrEqual(401);
  for (const patch of [{city:'Sem cidade'},{phone:'1234'},{partner_id:b.partnerId},
    {accepts_network_orders:true},{commercial_model:'monthly'},{person_id:randomUUID()}]) {
    expect((await submit({...request('Cadastro inválido'),...patch})).statusCode).toBe(400);
  }
  expect((await app.inject({url:matrix,headers:auth(owner)})).statusCode).toBe(401);
  const person = (await db.pool.query(`INSERT INTO network.partner_people(environment,username)
    VALUES ('test','supervisor-filiais') RETURNING id`)).rows[0].id;
  const staff = (await db.pool.query(`INSERT INTO network.matriz_collaborators
    (environment,person_id,display_name,job,panel_role,job_title,work_area)
    VALUES ('test',$1,'Supervisor','vendedor','admin','Vendedor','sales') RETURNING id`,[person])).rows[0].id;
  const {mintMatrizAdminSessionForPerson,ADMIN_SESSION_COOKIE} = await import('../../src/admin/session.js');
  const session = await mintMatrizAdminSessionForPerson('test',person,staff,db.pool);
  const headers = {cookie:ADMIN_SESSION_COOKIE+'='+session!.sessionToken,'sec-fetch-site':'same-origin'};
  expect((await app.inject({url:matrix,headers})).statusCode).toBe(403);
  expect((await app.inject({method:'POST',url:matrix+'/'+randomUUID()+'/review',headers,payload:{decision:'approved'}})).statusCode).toBe(403);
});

it('não duplica empresa, credencial, filial ou mensalidade e isola a decisão por vínculo', async () => {
  const payload = request('Filial Alfa');
  const answers = await Promise.all([submit(payload),submit(payload)]);
  expect(answers.map(r => r.statusCode).sort(),answers[0]!.body).toEqual([200,201]);
  const row = answers[0]!.json().row;
  expect(row).toEqual(answers[1]!.json().row);
  expect(row).toMatchObject({status:'pending',accepts_network_orders:false,city:'Niterói',name:payload.name});
  expect(row.blockers.length).toBeGreaterThan(2);
  expect((await submit({...payload,name:'Outro cadastro'})).statusCode).toBe(409);
  expect((await submit({...payload,idempotency_key:randomUUID()})).statusCode).toBe(409);
  expect(await rows(other,b.slug)).toEqual([]);
  expect(await rows(owner,a.slug)).toContainEqual(row);
  const inbox = await app.inject({url:matrix,headers:admin});
  expect(inbox.json().rows).toContainEqual(row);
  expect(inbox.body).not.toMatch(/dono\.filiais|person_id|token_id|password|monthly_fee|commission_percent|hash/i);
  expect(inbox.headers['cache-control']).toContain('no-store');
  const tokens = (await db.pool.query(`SELECT pu.partner_id,t.role,t.login_password_hash,
      t.raw_access_consumed_at IS NOT NULL AS blocked,t.person_id=src.person_id AS same_person
    FROM network.partner_units pu JOIN network.partner_access_tokens t ON t.partner_unit_id=pu.id
    JOIN network.partner_access_tokens src ON src.id=$2 WHERE pu.id=$1`,[row.partner_unit_id,a.tokenId])).rows;
  expect(tokens).toEqual([{partner_id:a.partnerId,role:'owner',login_password_hash:null,blocked:true,same_person:true}]);
  expect(await q.authenticatePartnerLogin('test',row.slug,'outra.empresa',password)).toBeNull();
  const {generateCurrentMatrizPartnerMonthlyFees} = await import('../../src/admin/painel/queries-mensalidades.js');
  const client = await db.pool.connect();
  try {
    await generateCurrentMatrizPartnerMonthlyFees(client,'test');
    await generateCurrentMatrizPartnerMonthlyFees(client,'test');
    expect((await client.query('SELECT amount::float8 FROM finance.matriz_partner_monthly_fees WHERE partner_id=$1',
      [a.partnerId])).rows).toEqual([{amount:100}]);
  } finally { client.release(); }
  const blocked = await review(row.id);
  expect(blocked.statusCode).toBe(409);
  expect(blocked.json().blockers).toEqual(row.blockers);
  expect((await toggle(row.partner_unit_id,true)).statusCode).toBe(409);
  expect((await review(row.id,'rejected','')).statusCode).toBe(400);
  await expect(db.pool.query('UPDATE network.partner_units SET accepts_network_orders=true WHERE id=$1',
    [row.partner_unit_id])).rejects.toThrow('branch_approval_required');
  const refused = await review(row.id,'rejected','Conferir o cadastro');
  expect(refused.json().row).toMatchObject({status:'rejected',accepts_network_orders:false,reason:'Conferir o cadastro'});
  expect((await review(row.id)).statusCode).toBe(409);
  expect((await toggle(row.partner_unit_id,true)).statusCode).toBe(409);
  const retry = (slug:string,token:string) => app.inject({method:'POST',headers:auth(token),
    url:api(slug)+'filiais/'+row.id+'/reapresentar',payload:{}});
  expect((await retry(b.slug,other)).statusCode).toBe(404);
  expect((await retry(a.slug,owner)).json().row).toMatchObject({status:'pending',reason:null});
  expect((await retry(a.slug,owner)).statusCode).toBe(409);
  expect((await toggle(b.partnerUnitId,false)).statusCode).toBe(200);
  expect((await toggle(b.partnerUnitId,true)).statusCode).toBe(200);
});

it('conserva o balcão local e só libera 2W e o bot após aprovação real, sem mudar o histórico', async () => {
  const answer = await submit(request('Filial Beta'));
  expect(answer.statusCode,answer.body).toBe(201);
  const row = answer.json().row;
  const token = (await q.authenticatePartnerLogin('test',row.slug,'dono.filiais',password))!.session_token;
  expect((await app.inject({url:api(row.slug)+'me',headers:auth(token)})).json().role).toBe('owner');
  const ref = (await db.pool.query(`SELECT pu.unit_id,t.id FROM network.partner_units pu
    JOIN network.partner_access_tokens t ON t.partner_unit_id=pu.id WHERE pu.id=$1`,[row.partner_unit_id])).rows[0];
  const ctx = {...a.ctx,partnerUnitId:row.partner_unit_id,unitId:ref.unit_id,tokenId:ref.id,slug:row.slug};
  const {createSimpleOperationTire} = await import('../../src/parceiro/operation-stock-simple.js');
  const stock = await createSimpleOperationTire(ctx,'Teste local',{
    tire_size:'110/90-17',vehicle_type:'motorcycle',tire_width_mm:110,tire_aspect_ratio:90,tire_rim_diameter:17,
    tire_condition:'meia_vida',brand:null,quantity_on_hand:8,sale_price:65,
  });
  const sale = (source_tag:string) => app.inject({method:'POST',headers:auth(token),url:api(row.slug)+'vendas',
    payload:{payment_method:'Pix',payment_status:'received',fulfillment_mode:'pickup',source_tag,
      source_reason:'Atendimento autorizado',items:[{partner_stock_id:stock.stock_id,quantity:1,unit_price:65}],
      idempotency_key:randomUUID()}});
  // O pedido Chatwoot lançado à mão pela Matriz também precisa respeitar a filial local.
  const product = (await db.pool.query(`INSERT INTO commerce.products
    (environment,product_code,product_name,product_type) VALUES ('test','BRANCH-TEST','Pneu teste','tire') RETURNING id`)).rows[0].id;
  await db.pool.query(`INSERT INTO commerce.matriz_product_prices(environment,product_id,price_amount,currency,valid_from)
    VALUES ('test',$1,70,'BRL','2026-01-01T00:00:00Z')`,[product]);
  const conversation = (await db.pool.query(`WITH caller AS (
    INSERT INTO core.contacts(environment,chatwoot_contact_id,name) VALUES ('test',776611,'Cliente fictício') RETURNING id)
    INSERT INTO core.conversations(environment,chatwoot_conversation_id,chatwoot_account_id,contact_id,current_status,started_at)
      SELECT 'test',776612,1,id,'open',now() FROM caller RETURNING id`)).rows[0].id;
  const {registerManualOrder} = await import('../../src/admin/painel/queries-pedidos-acoes.js');
  await expect(registerManualOrder({environment:'test',conversation_id:conversation,unit_id:ref.unit_id,
    items:[{product_id:product,quantity:1,unit_price:70}],payment_method:'pix',fulfillment_mode:'pickup',
    actor_label:'owner:manual',idempotency_key:randomUUID(),source_tag:'chatwoot_sem_bot'},db.pool))
    .rejects.toThrow('branch_approval_required');
  const local = await sale('porta');
  expect(local.statusCode,local.body).toBe(200);
  const denied = await sale('2w');
  expect(denied.statusCode,denied.body).toBe(403);
  expect((await db.pool.query('SELECT quantity_on_hand::int AS qty FROM commerce.partner_stock_levels WHERE id=$1',
    [stock.stock_id])).rows[0].qty).toBe(7);
  await db.pool.query(`UPDATE network.partner_units SET address_confirmed_at=now(),address_number='110',
    address_street='Rua da Filial',address_neighborhood='Centro',
    opening_hours_weekly='[{"day":1,"opens_at":"08:00","closes_at":"18:00"}]' WHERE id=$1`,[row.partner_unit_id]);
  await q.updatePartnerArea(ctx,{municipio:'Niterói',city_wide:true,neighborhoods:[]});
  const {resolveUnitForMunicipio} = await import('../../src/atendente-v2/fulfillment.js');
  const routed = async () => {
    const client = await db.pool.connect();
    try { return await resolveUnitForMunicipio(client,'test','Niterói'); } finally { client.release(); }
  };
  expect(await routed()).toBeNull();
  await db.pool.query('UPDATE commerce.partner_stock_levels SET quantity_reserved=7 WHERE id=$1',[stock.stock_id]);
  expect((await review(row.id)).json().blockers).toContain('Cadastrar pneu vinculado ao catálogo com preço e saldo livre após reservas.');
  await db.pool.query('UPDATE commerce.partner_stock_levels SET quantity_reserved=0 WHERE id=$1',[stock.stock_id]);
  const decisions = await Promise.all([review(row.id),review(row.id)]);
  expect(decisions.map(d => d.statusCode).sort(),decisions[0]!.body).toEqual([200,409]);
  expect((await routed())?.partnerUnitId).toBe(row.partner_unit_id);
  expect((await sale('2w')).statusCode).toBe(200);
  expect((await toggle(row.partner_unit_id,false)).statusCode).toBe(200);
  expect(await routed()).toBeNull();
  expect((await sale('2w')).statusCode).toBe(403);
  expect((await sale('porta')).statusCode).toBe(200);
  await db.pool.query("UPDATE network.partner_units SET opening_hours_weekly='[]' WHERE id=$1",[row.partner_unit_id]);
  expect((await toggle(row.partner_unit_id,true)).json().error).toBe('branch_not_ready');
  expect(await routed()).toBeNull();
  await db.pool.query(`UPDATE network.partner_units SET opening_hours_weekly='[{"day":1,"opens_at":"09:00","closes_at":"16:00"}]'
    WHERE id=$1`,[row.partner_unit_id]);
  expect((await toggle(row.partner_unit_id,true)).statusCode).toBe(200);
  expect((await routed())?.partnerUnitId).toBe(row.partner_unit_id);
  await (await import('../../src/admin/painel/queries-comissoes.js')).sweepCommissionEntries('test',db.pool);
  expect((await db.pool.query('SELECT commission_amount::float8 FROM network.commission_entries WHERE partner_unit_id=$1',
    [row.partner_unit_id])).rows).toEqual([{commission_amount:3.25}]);
  expect((await db.pool.query(`SELECT event_type FROM audit.events WHERE entity_id=$1
    AND event_type='partner_branch_approved'`,[row.id])).rows).toHaveLength(1);
});
