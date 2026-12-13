import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

let db: IntegrationDb, owner: PartnerFixture, staff: PartnerFixture, denied: PartnerFixture;
let portal: typeof import('../../src/parceiro/db.js');
let address: string;
const app = Fastify();
const conversation = randomUUID();
const marker = 'CONTEUDO_PRIVADO_SINTETICO';
const path = (who: PartnerFixture, route: string) => '/parceiro/' + who.slug + '/api/' + route;
const headers = (who: PartnerFixture) => ({ 'x-partner-token': who.tokenPlain });

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env, {
    NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: db.connectionString, DATABASE_SSL: 'false',
    PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'emergency-fixture',
    PHOTO_REQUESTS: 'true', PARTNER_CHAT_FANOUT_ENABLED: 'true',
  });
  portal = await import('../../src/parceiro/db.js');
  const { registerParceiroRoute } = await import('../../src/parceiro/route.js');
  await registerParceiroRoute(app);
  owner = await createPartnerFixture(db.pool);
  staff = await createPartnerFixture(db.pool, { role: 'funcionario' });
  denied = await createPartnerFixture(db.pool, { role: 'funcionario' });
  await db.pool.query(`INSERT INTO network.partner_token_permissions
    (environment,partner_unit_id,token_id,allow_batepapo,allow_vendas,allow_clientes)
    VALUES ('test',$1,$2,true,false,false),('test',$3,$4,false,false,false)`,
  [staff.partnerUnitId, staff.tokenId, denied.partnerUnitId, denied.tokenId]);
  for (const [i, who] of [owner, staff].entries()) {
    const id = who === owner ? conversation : randomUUID();
    await db.pool.query(`INSERT INTO commerce.partner_conversations
        (id,environment,unit_id,chatwoot_conversation_id,initial_intent,unread_count)
      VALUES($1,'test',$2,$3,$4,2)`, [id, who.unitId, 9910 + i, marker]);
    await db.pool.query(`INSERT INTO commerce.partner_messages
        (environment,unit_id,conversation_id,direction,sender,content,attachments)
      VALUES ('test',$1,$2,'inbound','customer',$3,'[]'),
             ('test',$1,$2,'outbound','bot',$3,'[{"name":"anexo-privado"}]')`, [who.unitId, id, marker]);
  }
  address = await app.listen({ host: '127.0.0.1', port: 0 });
}, 180_000);

afterAll(async () => {
  await app.close();
  if (portal) await portal.partnerPool.end();
  if (db) {
    await (await import('../../src/persistence/db.js')).pool.end();
    await stopPostgres(db);
  }
});

it('não expõe histórico, prévias, busca, anexos ou comandos de atendimento ao dono ou à equipe', async () => {
  for (const who of [owner, staff]) {
    const link = (await db.pool.query(
      'SELECT id FROM commerce.partner_conversations WHERE unit_id=$1', [who.unitId],
    )).rows[0].id;
    const base = 'chat/conversations/' + link;
    const paths = [
      'chat/conversations', 'chat/conversations?search=Teste', base + '/messages',
      base + '/customer', base + '/milly', base + '/attachments', 'chat/stream',
    ];
    for (const route of paths) {
      const res = await app.inject({ url: path(who, route), headers: headers(who) });
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toContain(marker);
    }
    for (const route of ['chat/stream-ticket', base + '/send', base + '/read', base + '/link-customer']) {
      const res = await app.inject({ method: 'POST', url: path(who, route), headers: headers(who) });
      expect(res.statusCode).toBe(404);
    }
    const queue = await app.inject({ url: path(who, 'photo-requests'), headers: headers(who) });
    expect(queue.statusCode).toBe(200);
    expect(queue.json()).toEqual({ photo_requests: [] });
  }
  const history = await db.pool.query(
    'SELECT content, sender FROM commerce.partner_messages WHERE conversation_id=$1', [conversation],
  );
  expect(history.rowCount).toBe(2);
  expect(history.rows.every(({ content }) => content === marker)).toBe(true);
});

it('o pool do parceiro continua sem acesso ao conteúdo mesmo na unidade autorizada', async () => {
  const run = (sql: string) => portal.withPartnerContext(owner.partnerUnitId, client => client.query(sql));
  for (const sql of [
    'SELECT * FROM commerce.partner_conversations',
    'SELECT initial_intent FROM commerce.partner_conversations',
    'SELECT chatwoot_conversation_id FROM commerce.partner_conversations',
    'SELECT content,attachments FROM commerce.partner_messages',
    "INSERT INTO commerce.partner_messages SELECT * FROM commerce.partner_messages WHERE false",
  ]) await expect(run(sql)).rejects.toMatchObject({ code: '42501' });
  const result = await run('SELECT customer_avatar_url FROM commerce.partner_conversations');
  expect(result.rowCount).toBe(1);
  const privileges = await run("SELECT has_table_privilege(current_user,'commerce.partner_messages','INSERT') AS allowed");
  expect(privileges.rows[0].allowed).toBe(false);
});

it('o fluxo de avisos recusa o funcionário sem permissão e envia só o sinal de foto da própria loja', async () => {
  const ticket = (who: PartnerFixture) => app.inject({
    method: 'POST', url: path(who, 'photo-requests/stream-ticket'), headers: headers(who),
  });
  expect((await ticket(denied)).statusCode).toBe(403);
  const customers = await app.inject({ url: path(staff, 'clientes/buscar?q=Teste'), headers: headers(staff) });
  expect(customers.statusCode).toBe(403);
  const hub = await import('../../src/normalization/partner-chat.notify.js');
  const subscribe = vi.spyOn(hub, 'subscribePartnerChat').mockImplementation((unitId, notify) => {
    const event = { kind: 'message', unit_id: unitId, conversation_id: marker, chatwoot_conversation_id: 9910 };
    notify(event);
    notify({ ...event, kind: 'photo_request', unit_id: owner.unitId });
    notify({ ...event, kind: 'photo_request' });
    return () => {};
  });
  const controller = new AbortController();
  try {
    const issued = await ticket(staff);
    expect(issued.statusCode).toBe(201);
    const url = path(staff, 'photo-requests/stream') + '?ticket=' + issued.json().ticket;
    const response = await fetch(address + url, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]),
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    let data = '';
    while (!data.includes('{"kind":"photo_request"}\n\n')) {
      const { done, value } = await reader.read();
      if (done) break;
      data += new TextDecoder().decode(value);
    }
    expect(data.split('\n').filter(s => s.startsWith('data:'))).toEqual(['data: {"kind":"photo_request"}']);
    expect(data).not.toContain(marker);
    expect(subscribe).toHaveBeenCalledWith(staff.unitId, expect.any(Function));
    expect((await app.inject({ url })).statusCode).toBe(401);
  } finally {
    controller.abort();
    subscribe.mockRestore();
  }
});
