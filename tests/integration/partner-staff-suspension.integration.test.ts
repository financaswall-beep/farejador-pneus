import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

const app = Fastify();
let db: IntegrationDb, a: PartnerFixture, b: PartnerFixture, c: PartnerFixture;
let q: typeof import('../../src/parceiro/queries.js');
const password = 'senha-ficticia-teste';
const call = (store: PartnerFixture, path: string, method: 'GET'|'POST'|'PUT'|'DELETE' = 'GET',
              payload?: Record<string, unknown>, bearer = store.tokenPlain) =>
  app.inject({ method, url: '/parceiro/' + store.slug + '/api/' + path,
    payload, headers: { authorization: 'Bearer ' + bearer } });
const me = (store: PartnerFixture, token: string) => call(store, 'me', 'GET', undefined, token);
const access = (store: PartnerFixture, id: string, suspended: boolean, token?: string) =>
  call(store, 'funcionarios/' + id + '/acesso', 'PUT', { suspended }, token);
const login = (username: string, preferred_channel = 'operation', secret = password) =>
  app.inject({ method: 'POST', url: '/admin/api/auth/login',
    payload: { username, password: secret, preferred_channel, entry: 'unified' } });
const units = (session: {session_token: string; unit_access: string; slug: string},
               option?: {choice: string; id: string}) => app.inject({
  method: 'POST', url: '/admin/api/auth/unidades' + (option ? '/trocar' : ''),
  headers: { authorization: 'Bearer ' + session.session_token, 'sec-fetch-site': 'same-origin' },
  payload: { current_id: 'partner:' + session.slug, unit_access: session.unit_access,
    ...(option && { workplace_id: option.id, choice: option.choice }) },
});
async function employee(name: string) {
  const { id } = await q.createPartnerFuncionario(a.ctx, 'Pessoa fictícia', name, password, undefined, db.pool, 'vendedor');
  await q.upsertPartnerTokenPermissions(a.ctx, id, { vendas: true, pedidos: true }, db.pool);
  return id;
}
async function link(store: PartnerFixture, original: string) {
  const { rows } = await db.pool.query(`
    INSERT INTO network.partner_access_tokens
      (environment,partner_unit_id,token_hash,label,created_by,role,person_id,job_role,
       login_username,login_password_hash,login_password_set_at)
    SELECT environment,$1,network.hash_partner_token($2),label,created_by,role,person_id,job_role,
           login_username,login_password_hash,login_password_set_at
      FROM network.partner_access_tokens WHERE environment='test' AND id=$3 RETURNING id`,
    [store.partnerUnitId, randomUUID(), original]);
  const id = rows[0].id;
  await q.upsertPartnerTokenPermissions(store.ctx, id, { vendas: true, atribuir_vendas: true }, db.pool);
  return id as string;
}
const periods = async (id: string) => (await db.pool.query(
  `SELECT id,started_at,ended_at FROM network.partner_collaborator_employment_periods
    WHERE environment='test' AND token_id=$1 ORDER BY started_at`, [id])).rows;
const listing = async (store: PartnerFixture, id: string) =>
  (await call(store, 'funcionarios')).json().rows.find((row: {id: string}) => row.id === id);

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env, {
    NODE_ENV: 'test', FAREJADOR_ENV: 'test', OPERACAO_LOJA_PORTAL: 'true',
    DATABASE_URL: db.connectionString, PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString),
    DATABASE_SSL: 'false', CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'test-token',
  });
  q = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  (await import('../../src/parceiro/route-operation-team.js')).registerPartnerOperationTeamRoutes(app);
  await (await import('../../src/admin/login.route.js')).registerAdminLoginRoute(app);
  [a,b,c] = await Promise.all(['aaaaaaaa','bbbbbbbb','cccccccc'].map(slugSuffix =>
    createPartnerFixture(db.pool, { slugSuffix })));
  await db.pool.query("UPDATE network.partner_units SET partner_id=$1 WHERE environment='test' AND id IN ($2,$3)",
    [a.partnerId,b.partnerUnitId,c.partnerUnitId]);
}, 240000);

afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

it('suspende apenas B e invalida a sessão e a escolha anterior, sem mudar os vínculos nem a folha', async () => {
  const name = 'gerente.tres', first = await employee(name), id = await link(b, first);
  const third = await link(c, first);
  const route = 'equipe/' + id;
  const salary = await call(b, route + '/remuneracao', 'PUT', {
    base_salary: 4000, starts_on: '2025-01-01', payment_day: 5, payment_method: 'pix',
    salary_frequency: 'monthly', employment_type: 'clt',
    benefits: [{ name: 'Alimentação', amount: 600, active: true }],
  });
  expect(salary.statusCode, salary.body).toBe(200);
  const terms = async () => Promise.all(['remuneracao','comissao','permissoes'].map(async item =>
    (await call(b, route + '/' + item)).json()));
  const previous = await terms(), history = await periods(id);
  const firstSession = (await login(name)).json();
  expect(firstSession.slug).toBe(a.slug);
  const choices = (await units(firstSession)).json().workplaces;
  const oldB = choices.find((item: { id:string }) => item.id === 'partner:' + b.slug);
  const activeB = (await units((await login(name,'panel')).json(), oldB));
  // A opção é exclusiva da sua sessão. Não pode ser usada com outra prova de acesso.
  expect(activeB.statusCode).toBe(403);
  const secondSession = (await login(name,'panel')).json();
  const ownB = (await units(secondSession)).json().workplaces.find((item: {id:string}) => item.id === oldB.id);
  const bLogin = (await units(secondSession, ownB)).json();
  expect(bLogin.slug).toBe(b.slug);
  const tokenC = (await q.mintPartnerSession('test', third))!.session_token;
  const locked = await access(b, id, true);
  expect(locked.statusCode, locked.body).toBe(200);
  expect(locked.json()).toEqual({ ok: true, access_suspended_at: expect.any(String) });
  expect((await access(b, id, true)).json()).toEqual(locked.json());
  expect((await me(b, bLogin.session_token)).statusCode).toBe(401);
  expect((await units(bLogin)).statusCode).toBe(401);
  expect((await units(firstSession, oldB)).statusCode).toBe(403);
  expect((await units(firstSession)).json().workplaces.map((row: {id:string}) => row.id))
    .toEqual(['partner:' + a.slug,'partner:' + c.slug]);
  expect((await me(a, firstSession.session_token)).statusCode).toBe(200);
  expect((await me(c, tokenC)).statusCode).toBe(200);
  expect(await q.authenticatePartnerLogin('test', b.slug, name, password)).toBeNull();
  expect(await q.mintPartnerSession('test', id)).toBeNull();
  expect((await login(name,'panel')).json().slug).toBe(a.slug);
  expect(await periods(id)).toEqual(history);
  expect(await terms()).toEqual(previous);
  expect(await listing(b, id)).toMatchObject({ revoked_at: null, access_suspended_at: locked.json().access_suspended_at });
  const member = (await call(b,'equipe')).json().members.find((m: {id:string}) => m.id === id);
  expect(member).toMatchObject({ active: true, base_salary: 4000, benefits_total: 600,
    access_suspended_at: locked.json().access_suspended_at, last_used_at: expect.any(String) });
  expect((await access(b, id, false)).json()).toEqual({ ok: true, access_suspended_at: null });
  expect((await me(b, bLogin.session_token)).statusCode).toBe(401);
  expect(await q.authenticatePartnerLogin('test', b.slug, name, password)).toBeTruthy();
  expect(await periods(id)).toEqual(history);
  expect(await terms()).toEqual(previous);
  expect((await db.pool.query("SELECT * FROM audit.events WHERE environment='test' AND entity_id=$1 AND domain='access'",
    [id])).rowCount).toBe(2);
});

it('separa encerrar sessões, suspender, recuperar senha e desligar no único vínculo', async () => {
  const name = 'conta.pessoal', id = await employee(name);
  const path = 'funcionarios/' + id;
  const before = await periods(id);
  expect((await listing(a, id)).last_used_at).toBeNull();
  const token = (await login(name)).json().session_token;
  expect((await me(a, token)).statusCode).toBe(200);
  const last = (await db.pool.query(
    "SELECT max(last_used_at) as last FROM network.partner_sessions WHERE environment='test' AND token_id=$1", [id])).rows[0].last;
  expect((await call(a, path + '/encerrar-sessoes', 'POST')).statusCode).toBe(200);
  expect((await me(a, token)).statusCode).toBe(401);
  expect((await listing(a, id)).last_used_at).toBe(last.toISOString());
  expect((await login(name)).statusCode).toBe(200);
  const { issuePersonRecoveryCode, recoverPersonPassword } = await import('../../src/parceiro/person-password.js');
  const backup = await issuePersonRecoveryCode('test', name, password, db.pool);
  const code = randomUUID();
  await db.pool.query("UPDATE network.partner_access_tokens SET recovery_token_hash=network.hash_partner_token($1) WHERE id=$2", [code,id]);
  expect((await access(a, id, true)).statusCode).toBe(200);
  expect((await me(a, code)).statusCode).toBe(401);
  expect((await call(a, 'set-credentials', 'POST', { username: name, password }, code)).statusCode).toBe(401);
  const next = 'outra-senha-ficticia';
  expect(await recoverPersonPassword('test', name, backup!.code, next, db.pool)).toBe('changed');
  for (const channel of ['operation', 'panel']) {
    expect((await login(name,channel,next)).statusCode).toBe(401);
  }
  expect(await periods(id)).toEqual(before);
  expect((await call(a, path + '/reativar', 'POST')).statusCode).toBe(404);
  expect((await call(a, path, 'DELETE')).statusCode).toBe(200);
  expect((await access(a, id, false)).statusCode).toBe(404);
  expect((await periods(id))[0].ended_at).toBeTruthy();
  expect((await call(a, path + '/reativar', 'POST')).statusCode).toBe(200);
  expect(await periods(id)).toHaveLength(2);
  expect((await login(name,'panel',next)).statusCode).toBe(200);
});

it('bloqueia administração de outra unidade, cargo de dono, dados inválidos e ação pelo próprio funcionário', async () => {
  const id = await employee('controle.escopo'), token = (await q.mintPartnerSession('test', id))!.session_token;
  expect((await access(b,id,true)).statusCode).toBe(404);
  expect((await access(a,a.tokenId,true)).statusCode).toBe(404);
  expect((await access(a,id,true,token)).statusCode).toBe(403);
  expect((await call(a, 'funcionarios/' + id + '/acesso','PUT', { suspended: 'true' })).statusCode).toBe(400);
  expect((await call(a, 'funcionarios/' + id + '/acesso','PUT', { suspended: true, role: 'owner' })).statusCode).toBe(400);
  expect((await me(a,token)).statusCode).toBe(200);
});

it('revoga o ticket de aviso já emitido e bloqueia também o código bruto desta loja', async () => {
  const id = await employee('suspensao.ticket');
  const code = randomUUID();
  await db.pool.query("UPDATE network.partner_access_tokens SET token_hash=network.hash_partner_token($1) WHERE id=$2",
    [code,id]);
  await q.upsertPartnerTokenPermissions(a.ctx,id,{ vendas: true, batepapo: true },db.pool);
  const ticketPath = 'photo-requests/stream-ticket';
  const ticket = await call(a,ticketPath,'POST',undefined,code);
  expect(ticket.statusCode, ticket.body).toBe(201);
  expect((await access(a,id,true)).statusCode).toBe(200);
  expect((await me(a,code)).statusCode).toBe(401);
  expect((await call(a,ticketPath,'POST',undefined,code)).statusCode).toBe(401);
  const { consumePartnerSseTicket } = await import('../../src/parceiro/sse-ticket.js');
  expect(consumePartnerSseTicket(ticket.json().ticket,a.slug)).toBeNull();
});

it('mantém o vínculo da Matriz e fecha também a sessão emitida durante uma suspensão concorrente', async () => {
  const name = 'loja.matriz', id = await employee(name);
  await db.pool.query(`
    INSERT INTO network.matriz_collaborators
      (environment,person_id,display_name,job,job_title,work_area,panel_role)
    SELECT environment,person_id,'Pessoa','colaborador','Administrativo','administrative','admin'
      FROM network.partner_access_tokens WHERE environment='test' AND id=$1`, [id]);
  const client = await db.pool.connect();
  let pending: Promise<number>;
  let session: string;
  try {
    await client.query('BEGIN');
    session = (await q.mintPartnerSession('test',id,client))!.session_token;
    pending = access(a,id,true).then(r => r.statusCode);
    // A emissão mantém a linha do vínculo bloqueada até o COMMIT.
    await client.query('COMMIT');
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
  expect(await pending).toBe(200);
  expect((await me(a,session)).statusCode).toBe(401);
  const matrix = await login(name,'panel');
  expect(matrix.json()).toMatchObject({ scope: 'matrix', mode: 'direct' });
  expect(matrix.json()).not.toHaveProperty('unit_access');
  expect((await access(a,id,false)).statusCode).toBe(200);
  expect((await me(a,session)).statusCode).toBe(401);
});
