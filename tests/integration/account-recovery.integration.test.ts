import { createHash, randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPartnerFixture } from './helpers/partner-fixtures.js';
import { startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

describe('Código pessoal de reserva', () => {
  const app = Fastify();
  const route = '/admin/api/auth/recuperacao';
  const password = 'minha-senha-atual';
  const next = 'minha-senha-nova';
  let db: IntegrationDb;
  let initialHash: string;
  let security: typeof import('../../src/parceiro/password.js');
  let limits: typeof import('../../src/shared/rate-limit.js');

  beforeAll(async () => {
    db = await startPostgres();
    Object.assign(process.env, {
      NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: db.connectionString,
      DATABASE_SSL: 'false', CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'test-admin-token',
    });
    vi.resetModules();
    security = await import('../../src/parceiro/password.js');
    limits = await import('../../src/shared/rate-limit.js');
    initialHash = await security.hashPassword(password);
    const { registerAccountRecoveryRoutes } = await import('../../src/admin/account-recovery.js');
    registerAccountRecoveryRoutes(app);
    await app.ready();
  }, 240_000);

  beforeEach(() => { limits.__resetRateLimit(); });

  afterAll(async () => {
    await app.close();
    if (!db) return;
    const { pool } = await import('../../src/persistence/db.js');
    await pool.end();
    await stopPostgres(db);
  });

  async function account(username: string) {
    const { rows } = await db.pool.query<{ id: string }>(
      `INSERT INTO network.partner_people(environment,username,password_hash,password_set_at)
        VALUES ('test',$1,$2,now()) RETURNING id`, [username, initialHash],
    );
    return rows[0]!.id;
  }

  const generate = (username: string, current = password) => app.inject({
    method: 'POST', url: route + '/gerar', payload: { username, password: current },
  });
  const recover = (username: string, code: string, new_password = next) => app.inject({
    method: 'POST', url: route, payload: { username, code, new_password },
  });

  async function issued(username: string): Promise<string> {
    const result = await generate(username);
    expect(result.statusCode).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.headers['set-cookie']).toBeUndefined();
    const { code, expires_at } = result.json();
    expect(code).toMatch(/^[A-F0-9]{4}(-[A-F0-9]{4}){7}$/);
    expect(Math.round((Date.parse(expires_at) - Date.now()) / 86_400_000)).toBe(180);
    return code;
  }

  it('exige a senha atual, armazena só o hash e não identifica contas por mensagem de erro', async () => {
    const id = await account('ana');
    for (const user of ['ana', 'inexistente']) {
      const result = await generate(user, 'errada');
      expect(result.statusCode).toBe(401);
      expect(result.json()).toEqual({ error: 'invalid_credentials' });
      expect((await recover(user, '0'.repeat(32))).json()).toEqual(result.json());
    }
    const code = await issued(' ANA ');
    const { rows } = await db.pool.query(
      `SELECT recovery_code_hash, has_column_privilege('farejador_partner_app',
        'network.partner_people','recovery_code_hash','select') AS can_read
       FROM network.partner_people WHERE environment='test' AND id=$1`, [id],
    );
    expect(rows[0]).toEqual({
      recovery_code_hash: createHash('sha256').update(code.replaceAll('-', '')).digest('hex'), can_read: false,
    });
  });

  it('substitui o código anterior, rejeita trocas inválidas e aceita só um resgate simultâneo', async () => {
    await account('bia');
    await account('outra');
    const previous = await issued('bia');
    const code = (await issued('bia')).replaceAll('-', ' ').toLowerCase();
    expect((await recover('bia', previous)).statusCode).toBe(401);
    expect((await recover('outra', code)).statusCode).toBe(401);
    expect((await recover('bia', code, 'curta')).json()).toEqual({ error: 'invalid_password' });
    expect((await recover('bia', code, 'x'.repeat(201))).statusCode).toBe(400);
    expect((await recover('bia', code, password)).json()).toEqual({ error: 'same_password' });
    const results = await Promise.all([recover('bia', code), recover('bia', code)]);
    expect(results.map(result => result.statusCode).sort()).toEqual([200, 401]);
    const success = results.find(result => result.statusCode === 200)!;
    expect(success.json()).toEqual({ ok: true });
    expect(success.headers['cache-control']).toBe('no-store');
    expect(success.headers['set-cookie']).toBeUndefined();
    expect((await recover('bia', code)).statusCode).toBe(401);
    expect((await generate('bia')).statusCode).toBe(401);
    expect((await generate('bia', next)).statusCode).toBe(200);
  });

  it('recusa código vencido e invalida a reserva após alterações de identidade ou senha', async () => {
    const id = await account('clara');
    const update = (fields: string) => db.pool.query(
      'UPDATE network.partner_people SET ' + fields + " WHERE environment='test' AND id=$1", [id],
    );
    const expired = await issued('clara');
    await update("recovery_code_expires_at=now()-interval '1 minute'");
    expect((await recover('clara', expired)).statusCode).toBe(401);
    const disabled = await issued('clara');
    await update('revoked_at=now()');
    expect((await generate('clara')).statusCode).toBe(401);
    await update('revoked_at=NULL');
    expect((await recover('clara', disabled)).statusCode).toBe(401);
    const renamed = await issued('clara');
    await update("username='clarinha'");
    expect((await recover('clarinha', renamed)).statusCode).toBe(401);
    const saved = await issued('clarinha');
    const { changePersonPassword } = await import('../../src/parceiro/person-password.js');
    expect(await changePersonPassword('test', id, password, next, db.pool)).toBe('changed');
    expect((await recover('clarinha', saved, password)).statusCode).toBe(401);
  });

  it('atualiza os vínculos e encerra as sessões da pessoa na Matriz e nas lojas, preservando as demais', async () => {
    const id = await account('dora');
    const other = await account('erika');
    const sessionHash = () => randomBytes(32).toString('hex');
    for (const owner of [id, id, other]) {
      const store = await createPartnerFixture(db.pool);
      await db.pool.query(`UPDATE network.partner_access_tokens SET person_id=$2,login_password_hash=$3
        WHERE environment='test' AND id=$1`, [store.tokenId, owner, initialHash]);
      await db.pool.query(`INSERT INTO network.partner_sessions(environment,token_id,session_hash,expires_at)
        VALUES ('test',$1,$2,now()+interval '1 day')`, [store.tokenId, sessionHash()]);
      await db.pool.query(`INSERT INTO network.matriz_staff_sessions(environment,person_id,session_hash,expires_at)
        VALUES ('test',$1,$2,now()+interval '1 day')`, [owner, sessionHash()]);
    }
    const code = await issued('dora');
    expect((await recover('dora', code)).statusCode).toBe(200);
    for (const owner of [id, other]) {
      const { rows } = await db.pool.query(
        `SELECT p.password_hash, t.login_password_hash, s.revoked_at IS NOT NULL AS revoked
           FROM network.partner_people p
           JOIN network.partner_access_tokens t ON t.environment=p.environment AND t.person_id=p.id
           JOIN network.partner_sessions s ON s.environment=t.environment AND s.token_id=t.id
          WHERE p.environment='test' AND p.id=$1`, [owner],
      );
      expect(rows).toHaveLength(owner === id ? 2 : 1);
      for (const row of rows) {
        expect(row.revoked).toBe(owner === id);
        expect(row.login_password_hash).toBe(row.password_hash);
        expect(await security.verifyPassword(owner === id ? next : password, row.password_hash)).toBe(true);
      }
      const matrix = await db.pool.query(
        `SELECT id FROM network.matriz_staff_sessions
          WHERE environment='test' AND person_id=$1 AND revoked_at IS NULL`, [owner],
      );
      expect(matrix.rowCount).toBe(owner === id ? 0 : 1);
    }
  });

  it('não emite sessão com senha verificada antes de uma recuperação concorrente', async () => {
    const username = 'ana.concorrente';
    await account(username);
    const code = await issued(username);
    const { withVerifiedLogin } = await import('../../src/parceiro/people.js');
    // Faz a redefinição no intervalo exato entre o scrypt e a emissão da sessão.
    const dbWithReset = {
      query: db.pool.query.bind(db.pool),
      connect: async () => {
        expect((await recover(username, code)).statusCode).toBe(200);
        return db.pool.connect();
      },
    } as unknown as typeof db.pool;
    const issue = vi.fn(async () => 'emitida');
    expect(await withVerifiedLogin('test', username, password, issue, dbWithReset)).toBeNull();
    expect(issue).not.toHaveBeenCalled();
    expect(await withVerifiedLogin('test', username, next, issue, db.pool)).toBe('emitida');
  });

  it('compartilha o limite da senha com o login e limita o resgate também por IP', async () => {
    await account('flora');
    const code = await issued('flora');
    for (let i = 0; i < 10; i++) limits.rateLimitHit('admin-login:user:flora', 10, 300_000);
    const blocked = await generate('FLORA');
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await recover('flora', code)).statusCode).toBe(200);
    for (let i = 0; i < 10; i++) expect((await recover('bia', 'inválido')).statusCode).toBe(401);
    expect((await recover('BIA', code)).statusCode).toBe(429);
    for (let i = 0; i < 8; i++) expect((await recover('nome' + i, code)).statusCode).toBe(401);
    expect((await recover('ultima', code)).statusCode).toBe(429);
  });
});
