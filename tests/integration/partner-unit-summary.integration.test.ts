import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

const app = Fastify();
const password = 'senha-somente-teste';
const permissions = { vendas: true, atribuir_vendas: true, resumo: true, faturamento: true, financeiro: true, estoque: true };
type Session = { session_token: string; unit_access: string };
let db: IntegrationDb, a: PartnerFixture, b: PartnerFixture, c: PartnerFixture, other: PartnerFixture;
let queries: typeof import('../../src/parceiro/queries.js');
let owner: Session;
let testAddress = 0;

async function login(username: string, preferred_channel = 'panel'): Promise<Session> {
  const response = await app.inject({
    method: 'POST', url: '/admin/api/auth/login', remoteAddress: '192.0.2.' + ++testAddress,
    payload: { entry: 'unified', username, password, preferred_channel },
  });
  expect(response.statusCode).toBe(200);
  expect(response.json().slug).toBe(a.slug);
  return response.json();
}
function read({ session_token, unit_access }: Session, query = '') {
  return app.inject({ method: 'GET', url: '/parceiro/' + a.slug + '/api/resumo-unidades' + query,
    headers: { authorization: 'Bearer ' + session_token, ...(unit_access && { 'x-unit-access': unit_access }) } });
}

async function linkStaff(store: PartnerFixture, id: string, job = 'colaborador') {
  const linked = await db.pool.query(
    `INSERT INTO network.partner_access_tokens
       (environment,partner_unit_id,token_hash,label,created_by,role,person_id,job_role,
        login_username,login_password_hash,login_password_set_at)
     SELECT environment,$1,network.hash_partner_token($2),label,created_by,role,person_id,$3,
            login_username,login_password_hash,login_password_set_at
       FROM network.partner_access_tokens WHERE environment='test' AND id=$4 RETURNING id`,
    [store.partnerUnitId, randomUUID(), job, id],
  );
  const token = linked.rows[0].id as string;
  await queries.upsertPartnerTokenPermissions(store.ctx, token, permissions, db.pool);
  return token;
}

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env, {
    NODE_ENV: 'test', FAREJADOR_ENV: 'test', OPERACAO_LOJA_PORTAL: 'true',
    DATABASE_URL: db.connectionString, PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString),
    DATABASE_SSL: 'false', CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'test-token',
  });
  queries = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  await (await import('../../src/admin/login.route.js')).registerAdminLoginRoute(app);
  [a, b, c, other] = await Promise.all(['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd'].map(slugSuffix =>
    createPartnerFixture(db.pool, { slugSuffix, initialStockQty: slugSuffix === 'bbbbbbbb' ? 0 : 10 })));
  await db.pool.query("UPDATE network.partner_units SET partner_id=$1 WHERE id IN ($2,$3) AND environment='test'",
    [a.partnerId, b.partnerUnitId, c.partnerUnitId]);
  await queries.setOwnPartnerCredentials(a.ctx, 'dono.lojas', password, true);
  await db.pool.query(
    `UPDATE network.partner_access_tokens dest SET person_id=src.person_id,
            login_username=src.login_username,login_password_hash=src.login_password_hash,
            login_password_set_at=src.login_password_set_at
       FROM network.partner_access_tokens src
      WHERE src.environment='test' AND src.id=$1 AND dest.environment=src.environment AND dest.id IN ($2,$3)`,
    [a.tokenId, b.tokenId, other.tokenId],
  );
  await db.pool.query(
    `INSERT INTO commerce.partner_orders (environment,unit_id,total_amount,status,fulfillment_mode,awaiting_pickup)
     VALUES ('test',$1,10.10,'paid','pickup',false), ('test',$2,20.20,'confirmed','pickup',false),
            ('test',$2,200,'confirmed','pickup',true), ('test',$2,1000,'cancelled','pickup',false),
            ('test',$3,400,'paid','pickup',false), ('test',$4,800,'paid','pickup',false)`,
    [a.unitId, b.unitId, c.unitId, other.unitId],
  );
  owner = await login('dono.lojas');
}, 240000);

afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

it('soma uma vez cada loja autorizada do dono e exclui outra empresa mesmo com o mesmo login', async () => {
  const response = await read(owner);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.headers['cache-control']).toContain('no-store');
  const totals = { sales_month: 30.3, orders_month: 2, cash_in_month: 30.3, cash_out_month: 0, cash_net_month: 30.3,
    stock_items: 2, low_stock_items: 1 };
  expect(response.json()).toMatchObject({ period: 'month', total_units: 2, available_units: 2, partial: false, totals });
  expect(response.json().rows.map((row: { unit_name: string }) => row.unit_name)).toEqual([a.ctx.unitName, b.ctx.unitName]);
  expect(Object.keys(response.json().rows[0]).sort()).toEqual(['unit_name', 'available', ...Object.keys(totals)].sort());
  expect(response.body).not.toMatch(/salary|cost|profit|margin|commission|token|recent_events|cliente|dddddddd/i);
});

it('recusa prova ausente, adulterada, de outra sessão ou parâmetros de escopo', async () => {
  expect((await read({ ...owner, unit_access: '' })).statusCode).toBe(403);
  expect((await read({ ...owner, unit_access: owner.unit_access + 'x' })).statusCode).toBe(403);
  const second = await login('dono.lojas');
  expect((await read({ ...owner, unit_access: second.unit_access })).statusCode).toBe(403);
  expect((await read(owner, '?partner_id=' + other.partnerId)).statusCode).toBe(400);
});

it('mostra ao gerente apenas suas lojas gerenciais e obedece às permissões locais e à suspensão', async () => {
  const id = (await queries.createPartnerFuncionario(a.ctx, 'Gerente', 'gerente.lojas', password)).id;
  await queries.upsertPartnerTokenPermissions(a.ctx, id, permissions, db.pool);
  const second = await linkStaff(b, id);
  await linkStaff(c, id, 'vendedor');
  await linkStaff(other, id);
  const session = await login('gerente.lojas', 'operation');
  expect((await read(session)).json()).toMatchObject({ total_units: 2, totals: { sales_month: 30.3 } });
  await queries.upsertPartnerTokenPermissions(b.ctx, second, { ...permissions, financeiro: false, estoque: false }, db.pool);
  const filtered = (await read(session)).json();
  expect(filtered.totals).toMatchObject({ sales_month: 30.3, cash_in_month: null, stock_items: null });
  expect(filtered.rows[1]).toMatchObject({ sales_month: 20.2, cash_out_month: null, low_stock_items: null });
  await queries.upsertPartnerTokenPermissions(b.ctx, second, { ...permissions, faturamento: false }, db.pool);
  expect((await read(session)).json()).toMatchObject({ total_units: 1, totals: { sales_month: 10.1 } });
  await queries.upsertPartnerTokenPermissions(b.ctx, second, permissions, db.pool);
  await db.pool.query("UPDATE network.partner_access_tokens SET access_suspended_at=now() WHERE id=$1", [second]);
  expect((await read(session)).json()).toMatchObject({ total_units: 1, totals: { sales_month: 10.1 } });
  await queries.upsertPartnerTokenPermissions(a.ctx, id, { ...permissions, atribuir_vendas: false }, db.pool);
  expect((await read(session)).statusCode).toBe(403);
});

it('indica falha parcial e indisponibilidade total sem inventar valores', async () => {
  const partner = await import('../../src/parceiro/db.js');
  const original = partner.withPartnerContext;
  const spy = vi.spyOn(partner, 'withPartnerContext');
  try {
    spy.mockImplementation((id, cb) => id === b.partnerUnitId ? Promise.reject(new Error('falha de teste')) : original(id, cb));
    const partial = (await read(owner)).json();
    expect(partial).toMatchObject({ partial: true, total_units: 2, available_units: 1, totals: { sales_month: 10.1 } });
    expect(partial.rows[1]).toMatchObject({ available: false, sales_month: null, stock_items: null });
    spy.mockRejectedValue(new Error('falha de teste'));
    const offline = (await read(owner)).json();
    expect(offline).toMatchObject({ partial: true, available_units: 0, totals: { sales_month: null, cash_net_month: null } });
  } finally { spy.mockRestore(); }
});

it('descarta a resposta se o vínculo de outra unidade for suspenso durante a leitura', async () => {
  const partner = await import('../../src/parceiro/db.js');
  const original = partner.withPartnerContext;
  const spy = vi.spyOn(partner, 'withPartnerContext');
  try {
    spy.mockImplementation(async (id, cb) => {
      const result = await original(id, cb);
      if (id === b.partnerUnitId) {
        await db.pool.query(
          "UPDATE network.partner_access_tokens SET access_suspended_at=now() WHERE environment='test' AND id=$1",
          [b.tokenId],
        );
      }
      return result;
    });
    const response = await read(owner);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: 'unit_denied' });
  } finally {
    spy.mockRestore();
    await db.pool.query(
      "UPDATE network.partner_access_tokens SET access_suspended_at=NULL WHERE environment='test' AND id=$1", [b.tokenId],
    );
  }
});
