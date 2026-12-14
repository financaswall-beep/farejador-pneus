import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

const app = Fastify();
let db: IntegrationDb, a: PartnerFixture, b: PartnerFixture, owner: string;
let q: typeof import('../../src/parceiro/queries.js');
const both = {faz_entrega:true,tem_retirada:true};
const gps = {latitude:-22.890211,longitude:-43.100722};
const send = (payload:object,slug=a.slug,token=owner) => app.inject({
  method:'PUT',url:'/parceiro/'+slug+'/api/configuracoes/atendimento',headers:{authorization:'Bearer '+token},payload,
});
const read = async (slug=a.slug,token=owner) => {
  const response = await app.inject({url:'/parceiro/'+slug+'/api/configuracoes',headers:{authorization:'Bearer '+token}});
  expect(response.statusCode,response.body).toBe(200);
  return response.json().loja;
};
async function candidate(store:PartnerFixture) {
  const {resolveUnitCandidatesByProximity} = await import('../../src/atendente-v2/fulfillment.js');
  const client = await db.pool.connect();
  try {
    const list = await resolveUnitCandidatesByProximity(client,'test');
    return list.find(item => item.ctx.partnerUnitId===store.partnerUnitId);
  } finally { client.release(); }
}

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env,{
    NODE_ENV:'test',FAREJADOR_ENV:'test',OPERACAO_LOJA_PORTAL:'true',DATABASE_SSL:'false',
    DATABASE_URL:db.connectionString,PARTNER_DATABASE_URL:buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET:'test-secret',ADMIN_AUTH_TOKEN:'admin-de-teste',
  });
  q = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  a = await createPartnerFixture(db.pool);
  b = await createPartnerFixture(db.pool);
  owner = (await q.setOwnPartnerCredentials(a.ctx,'dono.geo.teste',randomUUID(),true)).session_token;
},240000);

afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

it('exige um par numérico válido, mantém dados omitidos e mantém os clientes sem GPS funcionais',async () => {
  const old = await send({...both,delivery_radius_km:8.5});
  expect(old.statusCode).toBe(200);
  expect(await read()).toMatchObject({...both,delivery_radius_km:8.5,latitude:null,longitude:null});
  expect(await candidate(a)).toBeUndefined();
  const first = await send({...both,...gps});
  expect(first.statusCode,first.body).toBe(200);
  expect(first.json()).toMatchObject({...gps,updated:true,service_mode:'both',delivery_radius_km:8.5});
  expect(await candidate(a)).toMatchObject({location:{lat:gps.latitude,lng:gps.longitude},deliveryRadiusKm:8.5});
  for (const edit of [{latitude:1},{longitude:2},{latitude:null},{longitude:null},
    {latitude:null,longitude:1},{latitude:1,longitude:null},{latitude:'-22',longitude:-43},
    {latitude:91,longitude:0},{latitude:0,longitude:181},{latitude:-91,longitude:0},{latitude:0,longitude:-181}]) {
    expect((await send({...both,delivery_radius_km:9,...edit})).statusCode).toBe(400);
  }
  expect(await read()).toMatchObject({...both,...gps,delivery_radius_km:8.5});
  expect((await send({...both,faz_entrega:false,delivery_radius_km:10})).statusCode).toBe(200);
  expect(await read()).toMatchObject({...gps,delivery_radius_km:null,service_mode:'pickup'});
  const remove = await send({...both,latitude:null,longitude:null});
  expect(remove.json()).toMatchObject({updated:true,latitude:null,longitude:null});
  const audit = await db.pool.query(`SELECT payload_after FROM audit.events
    WHERE environment='test' AND entity_id=$1 AND event_type='partner_store_coordinates_updated'`,[a.partnerUnitId]);
  expect(audit.rows).toHaveLength(2);
  expect(audit.rows).toContainEqual({payload_after:{configured:true}});
  expect(audit.rows).toContainEqual({payload_after:{configured:false}});
  expect(await candidate(a)).toBeUndefined();
});

it('salvar o endereço sem campo de horário preserva a semana e respeita a edição textual do clássico',async () => {
  const set = (suffix:string,payload:object) => app.inject({method:'PUT',url:'/parceiro/'+a.slug+'/api/configuracoes/'+suffix,
    headers:{authorization:'Bearer '+owner},payload});
  const hours = [{day:2,opens_at:'09:30',closes_at:'16:40'}];
  const schedule = await set('horarios',{hours});
  expect(schedule.statusCode,schedule.body).toBe(200);
  const address = {display_name:'Oficina',address_street:'Rua da Oficina',address_number:'21',
    address_neighborhood:'Centro',address_city:'Niterói'};
  const saved = await set('loja',address);
  expect(saved.statusCode,saved.body).toBe(200);
  expect(await read()).toMatchObject({...address,opening_hours_text:schedule.json().legacy_text});
  const week = async () => (await app.inject({url:'/parceiro/'+a.slug+'/api/configuracoes/horarios',
    headers:{authorization:'Bearer '+owner}})).json().hours;
  expect(await week()).toEqual(hours);
  expect((await set('loja',{...address,opening_hours_text:'Segunda de manhã'})).statusCode).toBe(200);
  expect(await week()).toBeNull();
  expect((await read()).opening_hours_text).toBe('Segunda de manhã');
  expect((await set('loja',{...address,opening_hours_text:null})).statusCode).toBe(200);
  expect((await read()).opening_hours_text).toBeNull();
});

it('protege a outra unidade e a chave de distribuição da Matriz, inclusive para gestores',async () => {
  const staff = await q.createPartnerFuncionario(a.ctx,'Gerente','gerencia.geo',randomUUID(),undefined,db.pool,'gerente');
  const token = (await q.mintPartnerSession('test',staff.id))!.session_token;
  expect((await send({...both,...gps},a.slug,token)).statusCode).toBe(403);
  expect((await send({...both,...gps},b.slug)).statusCode).toBeGreaterThanOrEqual(401);
  await db.pool.query("UPDATE network.partner_units SET accepts_network_orders=false WHERE id=$1",[b.partnerUnitId]);
  const result = await send({...both,...gps,delivery_radius_km:5},b.slug,b.tokenPlain);
  expect(result.statusCode,result.body).toBe(200);
  expect(await read(b.slug,b.tokenPlain)).toMatchObject({...gps,delivery_radius_km:5});
  expect((await candidate(b))).toBeUndefined();
  expect((await db.pool.query('SELECT accepts_network_orders FROM network.partner_units WHERE id=$1',
    [b.partnerUnitId])).rows[0].accepts_network_orders).toBe(false);
  expect(await read()).toMatchObject({latitude:null,longitude:null});
});
