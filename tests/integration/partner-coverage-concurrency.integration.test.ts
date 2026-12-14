import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

const app = Fastify();
let db: IntegrationDb;
let q: typeof import('../../src/parceiro/queries.js');

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env, {
    NODE_ENV: 'test', FAREJADOR_ENV: 'test', OPERACAO_LOJA_PORTAL: 'true', DATABASE_SSL: 'false',
    DATABASE_URL: db.connectionString, PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'admin-de-teste',
  });
  q = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
}, 240000);

afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

async function shop() {
  const unit = await createPartnerFixture(db.pool);
  const user = 'dono.' + unit.slug;
  const { session_token } = await q.setOwnPartnerCredentials(unit.ctx, user, 'senha-ficticia-teste', true);
  const headers = { authorization: 'Bearer ' + session_token };
  const url = '/parceiro/' + unit.slug + '/api/configuracoes';
  const read = async () => {
    const response = await app.inject({ method: 'GET', url, headers });
    expect(response.statusCode, response.body).toBe(200);
    return response.json().coverage;
  };
  const put = (municipios: string[], expected_coverage?: unknown) =>
    app.inject({ method: 'PUT', url: url + '/cobertura', headers, payload: { municipios, expected_coverage } });
  return { unit, read, put };
}

async function auditCount(unit: PartnerFixture) {
  return (await db.pool.query(`SELECT count(*)::int n FROM audit.events WHERE environment='test'
    AND event_type='partner_coverage_updated' AND entity_id=$1`, [unit.partnerUnitId])).rows[0].n;
}

it('duas gravações feitas sobre a mesma cobertura disputam a trava e apenas uma altera e audita', async () => {
  const { unit, read, put } = await shop();
  const initial = await read();
  expect(initial).toEqual([]);
  const edits = await Promise.all([put(['Niterói'], initial), put(['Maricá'], initial)]);
  expect(edits.map(e => e.statusCode).sort(), edits.map(e => e.body).join(' / ')).toEqual([200, 409]);
  expect(edits.find(e => e.statusCode === 409)?.json()).toEqual({ error: 'coverage_changed' });
  expect(await read()).toEqual([{ municipio: edits[0].statusCode === 200 ? 'niteroi' : 'marica', city_wide: true, neighborhoods: [] }]);
  expect(await auditCount(unit)).toBe(1);
});

it('o editor de bairros usa a trava da mesma unidade e uma leitura antiga não apaga os novos bairros', async () => {
  const { unit, read, put } = await shop();
  expect((await put(['Niterói', 'Maricá'])).statusCode).toBe(200);
  const old = await read();
  const lock = await db.pool.connect();
  let change;
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT 1 FROM network.partner_units WHERE id=$1 FOR UPDATE', [unit.partnerUnitId]);
    const { pid } = (await lock.query('SELECT pg_backend_pid() pid')).rows[0];
    change = q.updatePartnerArea(unit.ctx, { municipio: 'Niterói', city_wide: false, neighborhoods: ['Centro', 'Icaraí'] });
    await expect.poll(async () => (await db.pool.query(
      'SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid])).rowCount,
    { timeout: 5000 }).toBe(1);
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
    await change;
  }
  const after = await read();
  expect(after.find((row: { municipio: string }) => row.municipio === 'niteroi')).toMatchObject({
    city_wide: false, neighborhoods: ['centro', 'icaraí'],
  });
  expect((await put(['Maricá'], old)).statusCode).toBe(409);
  expect(await read()).toEqual(after);
  expect(await auditCount(unit)).toBe(1);
  const reordered = structuredClone(after).reverse();
  for (const row of reordered) row.neighborhoods.reverse();
  expect((await put(['Niterói', 'Maricá', 'Petrópolis'], reordered)).statusCode).toBe(200);
  expect(await read()).toEqual(expect.arrayContaining(after));
  expect((await put(['Maricá'], null)).statusCode).toBe(400);
  // A chamada antiga não envia o estado esperado.
  expect((await put(['Maricá'])).statusCode).toBe(200);
  expect(await read()).toEqual([{ municipio: 'marica', city_wide: true, neighborhoods: [] }]);
});
