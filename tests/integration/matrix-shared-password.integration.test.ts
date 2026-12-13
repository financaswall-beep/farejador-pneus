import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createPartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

const app = Fastify();
const original = 'senha-teste-2026';
const replacement = 'nova-senha-teste-2026';
let db: IntegrationDb;
let cookie: string;

async function collaborator(username: string, owner = false) {
  const { createMatrizCollaborator } = await import('../../src/admin/painel/queries-colaboradores.js');
  const { id } = await createMatrizCollaborator({
    environment: 'test', display_name: username, username, password: original,
    job: 'vendedor', job_title: 'Vendedor', work_area: 'sales', panel_role: owner ? 'owner' : null,
  }, db.pool);
  const { rows } = await db.pool.query<{ person_id: string }>(
    "SELECT person_id FROM network.matriz_collaborators WHERE environment='test' AND id=$1", [id],
  );
  return { id, person: rows[0]!.person_id, username };
}

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env, {
    NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_SSL: 'false',
    DATABASE_URL: db.connectionString, PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'test-admin-token',
  });
  vi.resetModules();
  const owner = await collaborator('central.dono', true);
  const { mintMatrizAdminSessionForPerson, ADMIN_SESSION_COOKIE } = await import('../../src/admin/session.js');
  const session = await mintMatrizAdminSessionForPerson('test', owner.person, owner.id, db.pool);
  cookie = `${ADMIN_SESSION_COOKIE}=${session!.sessionToken}`;
  const { registerPainelColaboradores } = await import('../../src/admin/painel/route-colaboradores.js');
  await registerPainelColaboradores(app);
  await app.ready();
}, 240_000);

afterAll(async () => {
  await app.close();
  if (!db) return;
  const { partnerPool } = await import('../../src/parceiro/db.js');
  const { pool } = await import('../../src/persistence/db.js');
  await Promise.all([partnerPool.end(), pool.end()]);
  await stopPostgres(db);
});

function reset(id: string) {
  return app.inject({
    method: 'POST', url: '/admin/api/colaboradores/senha',
    headers: { cookie, 'sec-fetch-site': 'same-origin' }, payload: { id, password: replacement },
  });
}

it.each(['owner', 'funcionario'] as const)('protege a pessoa com vínculo de %s na loja parceira', async role => {
  const { mintCaixaSessionForPerson, validateCaixaSession } = await import('../../src/admin/caixa/queries.js');
  const { authenticatePersonCredentials } = await import('../../src/parceiro/people.js');
  const { changePersonPassword } = await import('../../src/parceiro/person-password.js');
  const { id, person, username } = await collaborator('central.' + role);
  const store = await createPartnerFixture(db.pool, { role });
  await db.pool.query(
    `UPDATE network.partner_access_tokens t
        SET person_id=p.id, login_username=p.username, login_password_hash=p.password_hash, login_password_set_at=now()
       FROM network.partner_people p
      WHERE t.id=$1 AND t.environment='test' AND p.id=$2 AND p.environment=t.environment`,
    [store.tokenId, person],
  );
  const session = await mintCaixaSessionForPerson('test', person, id, db.pool);
  const result = await reset(id);
  expect(result.statusCode).toBe(409);
  expect(result.json()).toEqual({ error: 'personal_password_required' });
  expect(await authenticatePersonCredentials('test', username, original, db.pool)).toMatchObject({ personId: person });
  expect(await authenticatePersonCredentials('test', username, replacement, db.pool)).toBeNull();
  const { rows } = await db.pool.query(
    `SELECT t.login_password_hash = p.password_hash AS same FROM network.partner_access_tokens t
       JOIN network.partner_people p ON t.person_id=p.id AND p.environment=t.environment
      WHERE t.environment='test' AND t.id=$1`, [store.tokenId],
  );
  expect(rows).toEqual([{ same: true }]);
  expect(await validateCaixaSession('test', session!.session_token, db.pool)).not.toBeNull();
  expect(await changePersonPassword('test', person, original, replacement, db.pool)).toBe('changed');
  expect(await validateCaixaSession('test', session!.session_token, db.pool)).toBeNull();
});

it('preserva a redefinição de conta exclusiva da Matriz e encerra a sessão anterior', async () => {
  const { mintCaixaSessionForPerson, validateCaixaSession } = await import('../../src/admin/caixa/queries.js');
  const { authenticatePersonCredentials } = await import('../../src/parceiro/people.js');
  const { id, person, username } = await collaborator('central.exclusivo');
  const session = await mintCaixaSessionForPerson('test', person, id, db.pool);
  const result = await reset(id);
  expect(result.statusCode).toBe(200);
  expect(result.json()).toEqual({ reset: true });
  expect(await authenticatePersonCredentials('test', username, original, db.pool)).toBeNull();
  expect(await authenticatePersonCredentials('test', username, replacement, db.pool)).toMatchObject({ personId: person });
  expect(await validateCaixaSession('test', session!.session_token, db.pool)).toBeNull();
});

it('mantém o erro de colaborador inexistente', async () => {
  const result = await reset(randomUUID());
  expect(result.statusCode).toBe(404);
  expect(result.json()).toEqual({ error: 'collaborator_not_found' });
});
