import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { startPostgres, stopPostgres, buildRestrictedConnectionString, type IntegrationDb } from './helpers/postgres.js';

const app = Fastify();
let db: IntegrationDb, store: PartnerFixture, other: PartnerFixture;
let q: typeof import('../../src/parceiro/queries.js');
type Action = 'receber' | 'perda' | 'recuperar';

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env, { NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: db.connectionString,
    PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString), DATABASE_SSL: 'false',
    CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'fixture-test' });
  q = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  await app.ready();
  store = await createPartnerFixture(db.pool);
  other = await createPartnerFixture(db.pool);
}, 240000);

afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

const open = async () => (await q.registerPartnerReceivable(store.ctx, {
  description: 'Teste de saldo', amount: 100, due_date: '2026-12-14', idempotency_key: randomUUID(),
})).receivable_id;

const send = (id: string, action: Action, payload: object, f = store, token = f.tokenPlain) =>
  app.inject({ method: 'POST', url: '/parceiro/' + f.slug + '/api/contas-a-receber/' + id + '/' + action,
    headers: { authorization: 'Bearer ' + token },
    payload: { idempotency_key: randomUUID(), payment_method: 'Pix', reason: 'Teste', ...payload } });

async function current(id: string) {
  const response = await app.inject({ url: '/parceiro/' + store.slug + '/api/contas-a-receber',
    headers: { authorization: 'Bearer ' + store.tokenPlain } });
  expect(response.statusCode, response.body).toBe(200);
  return response.json().rows.find((item: { id: string }) => item.id === id);
}

describe('Conferência do saldo das contas a receber sem parcelas', () => {
  it.each(['receber', 'perda', 'recuperar'] as const)('%s não duplica R$ 40 após perda da resposta', async action => {
    const id = await open();
    if (action === 'recuperar') expect((await send(id, 'perda', { amount: 100 })).statusCode).toBe(200);
    const expected = action === 'recuperar' ? 'expected_written_off_amount' : 'expected_open_amount';
    const original = { amount: 40, [expected]: 100, idempotency_key: randomUUID() };
    const first = await send(id, action, original);
    expect(first.statusCode, first.body).toBe(200);
    expect((await send(id, action, original)).json()).toEqual(first.json());
    const repeated = await send(id, action, { amount: 40, [expected]: 100 });
    expect(repeated.statusCode, repeated.body).toBe(409);
    expect(repeated.json()).toEqual({ error: 'receivable_balance_changed' });
    const account = await current(id);
    if (action === 'recuperar') {
      expect(account).toMatchObject({ written_off_amount: '100.00', recoverable_amount: '60.00' });
    } else expect(account.open_amount).toBe('60.00');
    expect((await send(id, action, { amount: 60, [expected]: 60 })).statusCode).toBe(200);
    expect((await send(id, action, original)).json()).toEqual(first.json());
    expect((await send(id, action, { amount: 1, [expected]: 60 })).statusCode).toBe(409);
    expect((await current(id))[action === 'recuperar' ? 'recoverable_amount' : 'open_amount']).toBe('0.00');
  });

  it('serializa duas ações parciais com chaves diferentes no mesmo saldo', async () => {
    const id = await open();
    const partial = { amount: 40, expected_open_amount: 100 };
    const results = await Promise.all([send(id, 'receber', partial), send(id, 'perda', partial)]);
    expect(results.map(result => result.statusCode).sort()).toEqual([200, 409]);
    expect((await current(id)).open_amount).toBe('60.00');
  });

  it('mantém clientes anteriores e rejeita saldo inválido, unidade alheia e perda sem autorização', async () => {
    const id = await open();
    const staff = await q.createPartnerFuncionario(store.ctx, 'Equipe', randomUUID(), randomUUID(), undefined, db.pool, 'vendedor');
    await q.upsertPartnerTokenPermissions(store.ctx, staff.id, { financeiro: true }, db.pool);
    const token = (await q.mintPartnerSession('test', staff.id)).session_token;
    const partial = { amount: 40, expected_open_amount: 100 };
    expect((await send(id, 'receber', partial, other)).statusCode).toBe(404);
    expect((await send(id, 'perda', partial, store, token)).statusCode).toBe(403);
    expect((await send(id, 'recuperar', { amount: 40, expected_written_off_amount: 100 }, store, token)).statusCode).toBe(403);
    expect((await send(id, 'receber', { amount: 40, expected_open_amount: 100.001 })).statusCode).toBe(400);
    expect((await send(id, 'perda', { amount: 40, expected_open_amount: -1 })).statusCode).toBe(400);
    expect((await send(id, 'recuperar', { amount: 40, expected_written_off_amount: 0 })).statusCode).toBe(400);
    expect((await send(id, 'receber', { amount: 30 }, store, token)).statusCode).toBe(200);
    expect((await send(id, 'perda', {})).statusCode).toBe(200);
    expect((await send(id, 'recuperar', { amount: 10 })).statusCode).toBe(200);
    expect(await current(id)).toMatchObject({ written_off_amount: '70.00', recoverable_amount: '60.00' });
  });
});
