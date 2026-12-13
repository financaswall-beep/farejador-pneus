/**
 * Testes de integração do LOGIN do Portal Parceiro — P1 (usuário+senha + sessões).
 *
 * Cobertura:
 *   1. Funcionário criado pelo dono loga com usuário+senha → emite sessão (ps_…)
 *      → a sessão valida e devolve o papel/unidade certos.
 *   2. Senha errada → login null. Usuário inexistente → login null.
 *   3. Primeiro acesso do dono (set-credentials por token cru) → login do dono.
 *   4. Revogar o funcionário mata a sessão dele na hora.
 *   5. Sessão expirada não valida.
 *   6. Usuário é globalmente único na porta de entrada do portal parceiro.
 *   7. Isolamento: credenciais da unidade A não logam na unidade B.
 *   8. set-credentials por sessão num login que já tem senha → erro (use reset).
 *   9. Logout revoga a sessão no servidor.
 *
 * Banco efêmero (testcontainers) — morre no afterAll. Não toca bot/atendente.
 */

import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres';
import { createPartnerFixture } from './helpers/partner-fixtures';

let db: IntegrationDb;

const acessoVendas = {
  vendas: true, minhas_vendas: false, faturamento: false, comissoes_equipe: false,
  estoque: false, pedidos: false, clientes: false, entregas: false, retiradas: false,
  batepapo: false, resumo: false, financeiro: false, compras: false, colaboradores: false, catalogo: false,
};

beforeAll(async () => {
  db = await startPostgres();
  process.env.DATABASE_URL = db.connectionString;
  process.env.PARTNER_DATABASE_URL = buildRestrictedConnectionString(db.connectionString);
  process.env.DATABASE_SSL = 'false';
  process.env.FAREJADOR_ENV = 'test';
  process.env.NODE_ENV = 'test';
  process.env.CHATWOOT_HMAC_SECRET = 'test-secret-not-used-here';
  process.env.ADMIN_AUTH_TOKEN = 'admin-not-used-here-1234567890';
}, 180_000);

afterAll(async () => {
  if (!db) return;
  const { partnerPool } = await import('../../src/parceiro/db.js');
  const { pool } = await import('../../src/persistence/db.js');
  await Promise.all([partnerPool.end(), pool.end()]);
  await stopPostgres(db);
});

async function importQueries() {
  return import('../../src/parceiro/queries.js');
}
async function importAuth() {
  return import('../../src/parceiro/auth.js');
}
async function importPassword() {
  return import('../../src/parceiro/password.js');
}

// ── 1. Funcionário: criar → logar → sessão valida ───────────────────────────
describe('Login — funcionário criado pelo dono', () => {
  it('loga com usuário+senha e a sessão valida com papel funcionario', async () => {
    const q = await importQueries();
    const auth = await importAuth();
    const f = await createPartnerFixture(db.pool);

    const created = await q.createPartnerFuncionario(f.ctx, 'João Balcão', 'joao', 'senha-segura-123', acessoVendas);
    expect(created.username).toBe('joao');

    const login = await q.authenticatePartnerLogin('test', f.slug, 'joao', 'senha-segura-123');
    expect(login).not.toBeNull();
    expect(login!.session_token.startsWith('ps_')).toBe(true);

    const ctx = await auth.authenticatePartnerSession(f.slug, login!.session_token);
    expect(ctx).not.toBeNull();
    expect(ctx!.role).toBe('funcionario');
    expect(ctx!.unitId).toBe(f.unitId);
    expect(ctx!.tokenId).toBe(created.id);
  });

  it('é case-insensitive no usuário', async () => {
    const q = await importQueries();
    const f = await createPartnerFixture(db.pool);
    await q.createPartnerFuncionario(f.ctx, null, 'Maria', 'senha-segura-123', acessoVendas);
    const login = await q.authenticatePartnerLogin('test', f.slug, 'maria', 'senha-segura-123');
    expect(login).not.toBeNull();
  });
});

describe('Login por loja — conta pessoal e permissões efetivas', () => {
  it('usa o usuário e a senha atuais da pessoa mesmo se o vínculo guardar credenciais antigas', async () => {
    const q = await importQueries();
    const pw = await importPassword();
    const f = await createPartnerFixture(db.pool);
    const staff = await q.createPartnerFuncionario(f.ctx, null, 'antigo', 'senha-antiga-123', acessoVendas);
    await db.pool.query(
      `UPDATE network.partner_people SET username='atual', password_hash=$2
        WHERE id=(SELECT person_id FROM network.partner_access_tokens WHERE id=$1)`,
      [staff.id, await pw.hashPassword('senha-atual-456')],
    );
    expect(await q.authenticatePartnerLogin('test', f.slug, 'antigo', 'senha-antiga-123')).toBeNull();
    expect(await q.authenticatePartnerLogin('test', f.slug, 'atual', 'senha-antiga-123')).toBeNull();
    expect(await q.authenticatePartnerLogin('test', f.slug, 'atual', 'senha-atual-456')).not.toBeNull();
  });

  it('recusa conta pessoal sem senha ou revogada mesmo com senha válida no vínculo', async () => {
    const q = await importQueries();
    const f = await createPartnerFixture(db.pool);
    const staff = await q.createPartnerFuncionario(f.ctx, null, 'bloqueado', 'senha-segura-123', acessoVendas);
    await db.pool.query(
      `UPDATE network.partner_people SET password_hash=NULL
        WHERE id=(SELECT person_id FROM network.partner_access_tokens WHERE id=$1)`, [staff.id],
    );
    expect(await q.authenticatePartnerLogin('test', f.slug, 'bloqueado', 'senha-segura-123')).toBeNull();
    await db.pool.query(
      `UPDATE network.partner_people pp SET password_hash=pat.login_password_hash, revoked_at=now()
         FROM network.partner_access_tokens pat WHERE pat.id=$1 AND pp.id=pat.person_id`, [staff.id],
    );
    expect(await q.authenticatePartnerLogin('test', f.slug, 'bloqueado', 'senha-segura-123')).toBeNull();
  });

  it('preserva o login legado sem pessoa vinculada', async () => {
    const q = await importQueries();
    const pw = await importPassword();
    const f = await createPartnerFixture(db.pool);
    await db.pool.query(
      `UPDATE network.partner_access_tokens
          SET login_username='legado', login_password_hash=$2, login_password_set_at=now()
        WHERE id=$1 AND person_id IS NULL`, [f.tokenId, await pw.hashPassword('senha-legado-123')],
    );
    expect(await q.authenticatePartnerLogin('test', f.slug, 'legado', 'senha-legado-123')).not.toBeNull();
  });

  it('não emite sessão com perfil zerado, resumo sem faturamento ou perfil ausente', async () => {
    const q = await importQueries();
    const f = await createPartnerFixture(db.pool);
    const staff = await q.createPartnerFuncionario(f.ctx, null, 'semacesso', 'senha-segura-123');
    const login = () => q.authenticatePartnerLogin('test', f.slug, 'semacesso', 'senha-segura-123');
    expect(await login()).toBeNull();
    await db.pool.query('UPDATE network.partner_token_permissions SET allow_resumo=true WHERE token_id=$1', [staff.id]);
    expect(await login()).toBeNull();
    await db.pool.query('DELETE FROM network.partner_token_permissions WHERE token_id=$1', [staff.id]);
    expect(await login()).toBeNull();
    const sessions = await db.pool.query('SELECT 1 FROM network.partner_sessions WHERE token_id=$1', [staff.id]);
    expect(sessions.rows).toHaveLength(0);
  });

  it('aceita funcionário com apenas a tela Clientes do painel web', async () => {
    const q = await importQueries();
    const f = await createPartnerFixture(db.pool);
    await q.createPartnerFuncionario(f.ctx, null, 'so.clientes', 'senha-segura-123', {
      ...acessoVendas, vendas: false, clientes: true,
    });
    expect(await q.authenticatePartnerLogin('test', f.slug, 'so.clientes', 'senha-segura-123')).not.toBeNull();
  });
});

// ── 2. Credenciais erradas ──────────────────────────────────────────────────
describe('Login — credenciais inválidas', () => {
  it('senha errada → null', async () => {
    const q = await importQueries();
    const f = await createPartnerFixture(db.pool);
    await q.createPartnerFuncionario(f.ctx, null, 'pedro', 'senha-certa-123', acessoVendas);
    expect(await q.authenticatePartnerLogin('test', f.slug, 'pedro', 'errada')).toBeNull();
  });

  it('usuário inexistente → null', async () => {
    const q = await importQueries();
    const f = await createPartnerFixture(db.pool);
    expect(await q.authenticatePartnerLogin('test', f.slug, 'ninguem', 'x123456')).toBeNull();
  });
});

// ── 3. Primeiro acesso do dono ──────────────────────────────────────────────
describe('Login — primeiro acesso do dono', () => {
  it('set-credentials por token cru define usuário+senha e já devolve sessão', async () => {
    const q = await importQueries();
    const auth = await importAuth();
    const f = await createPartnerFixture(db.pool); // dono, token cru, sem senha

    const result = await q.setOwnPartnerCredentials(f.ctx, 'dono', 'senha-do-dono-123', true);
    expect(result.session_token.startsWith('ps_')).toBe(true);

    // A sessão devolvida já vale e é do dono.
    const ctx0 = await auth.authenticatePartnerSession(f.slug, result.session_token);
    expect(ctx0!.role).toBe('owner');

    // E o dono passa a logar por usuário+senha.
    const login = await q.authenticatePartnerLogin('test', f.slug, 'dono', 'senha-do-dono-123');
    expect(login).not.toBeNull();
    const ctx = await auth.authenticatePartnerSession(f.slug, login!.session_token);
    expect(ctx!.role).toBe('owner');
  });
});

// ── 4. Revogar funcionário mata a sessão ────────────────────────────────────
describe('Login — revogar funcionário', () => {
  it('sessão para de validar assim que o login é revogado', async () => {
    const q = await importQueries();
    const auth = await importAuth();
    const f = await createPartnerFixture(db.pool);
    const created = await q.createPartnerFuncionario(f.ctx, null, 'temp', 'senha-segura-123', acessoVendas);
    const login = await q.authenticatePartnerLogin('test', f.slug, 'temp', 'senha-segura-123');
    expect(await auth.authenticatePartnerSession(f.slug, login!.session_token)).not.toBeNull();

    await q.revokePartnerFuncionario(f.ctx, created.id);

    expect(await auth.authenticatePartnerSession(f.slug, login!.session_token)).toBeNull();
    // E não loga mais.
    expect(await q.authenticatePartnerLogin('test', f.slug, 'temp', 'senha-segura-123')).toBeNull();
  });

  it('preserva o histórico ao reativar e não revoga uma pessoa ainda ativa na Matriz', async () => {
    const q = await importQueries();
    const f = await createPartnerFixture(db.pool);
    const created = await q.createPartnerFuncionario(
      f.ctx, 'Vínculo duplo', 'vinculo.duplo', 'senha-segura-123',
    );
    const token = await db.pool.query<{ person_id: string }>(
      `SELECT person_id FROM network.partner_access_tokens WHERE id=$1`, [created.id],
    );
    await db.pool.query(
      `INSERT INTO network.matriz_collaborators
        (environment,person_id,display_name,job,job_title,work_area)
       VALUES ('test',$1,'Vínculo Duplo','colaborador','Auxiliar','other')`,
      [token.rows[0]!.person_id],
    );

    await q.revokePartnerFuncionario(f.ctx, created.id);
    const person = await db.pool.query<{ revoked_at: string | null }>(
      `SELECT revoked_at FROM network.partner_people WHERE id=$1`, [token.rows[0]!.person_id],
    );
    expect(person.rows[0]!.revoked_at).toBeNull();
    await q.reactivatePartnerFuncionario(f.ctx, created.id, db.pool);
    const periods = await db.pool.query<{ ended_at: string | null }>(
      `SELECT ended_at FROM network.partner_collaborator_employment_periods
        WHERE environment='test' AND token_id=$1 ORDER BY started_at`, [created.id],
    );
    expect(periods.rows).toHaveLength(2);
    expect(periods.rows[0]!.ended_at).not.toBeNull();
    expect(periods.rows[1]!.ended_at).toBeNull();
  });
});

// ── 5. Sessão expirada ──────────────────────────────────────────────────────
describe('Login — sessão expirada', () => {
  it('não valida depois de expires_at', async () => {
    const q = await importQueries();
    const auth = await importAuth();
    const pw = await importPassword();
    const f = await createPartnerFixture(db.pool);
    await q.createPartnerFuncionario(f.ctx, null, 'expira', 'senha-segura-123', acessoVendas);
    const login = await q.authenticatePartnerLogin('test', f.slug, 'expira', 'senha-segura-123');

    await db.pool.query(
      `UPDATE network.partner_sessions SET expires_at = now() - interval '1 day' WHERE session_hash = $1`,
      [pw.hashSessionToken(login!.session_token)],
    );

    expect(await auth.authenticatePartnerSession(f.slug, login!.session_token)).toBeNull();
  });
});

// ── 6. Usuário único por unidade ────────────────────────────────────────────
describe('Login — unicidade do usuário', () => {
  it('mesma unidade não aceita usuário duplicado', async () => {
    const q = await importQueries();
    const f = await createPartnerFixture(db.pool);
    await q.createPartnerFuncionario(f.ctx, null, 'dup', 'senha-segura-123');
    await expect(q.createPartnerFuncionario(f.ctx, null, 'dup', 'outra-segura-123'))
      .rejects.toBeInstanceOf(q.PartnerUsernameConflictError);
  });

  it('a porta unica nao permite duas pessoas ativas com o mesmo usuario', async () => {
    const q = await importQueries();
    const a = await createPartnerFixture(db.pool);
    const b = await createPartnerFixture(db.pool);
    const username = `porta-${Math.random().toString(36).slice(2, 10)}`;
    await q.createPartnerFuncionario(a.ctx, null, username, 'senha-segura-123');
    await expect(q.createPartnerFuncionario(b.ctx, null, username, 'senha-segura-123'))
      .rejects.toMatchObject({ code: 'username_taken' });
  });
});

// ── 7. Isolamento entre unidades ────────────────────────────────────────────
describe('Login — isolamento entre unidades', () => {
  it('credencial da unidade A não loga na unidade B', async () => {
    const q = await importQueries();
    const a = await createPartnerFixture(db.pool);
    const b = await createPartnerFixture(db.pool);
    await q.createPartnerFuncionario(a.ctx, null, 'soa', 'senha-segura-123', acessoVendas);
    // mesmo usuário+senha, mas no slug da unidade B → não loga
    expect(await q.authenticatePartnerLogin('test', b.slug, 'soa', 'senha-segura-123')).toBeNull();
  });
});

describe('Credenciais locais e conta pessoal', () => {
  const app = Fastify();
  const password = 'senha-inicial-123';
  const next = 'senha-atualizada-456';
  beforeAll(async () => {
    const { registerParceiroRoute } = await import('../../src/parceiro/route.js');
    await registerParceiroRoute(app);
  });
  afterAll(async () => { await app.close(); });

  it.each(['loja', 'matriz'])('nem dono nem código local redefinem a conta com outro vínculo em %s', async (scope) => {
    const q = await importQueries();
    const auth = await importAuth();
    const f = await createPartnerFixture(db.pool);
    const username = 'compartilhado.' + scope;
    const created = await q.createPartnerFuncionario(f.ctx, null, username, password, acessoVendas);
    const login = await q.authenticatePartnerLogin('test', f.slug, username, password);
    const code = 'recuperacao-' + f.slug;
    const token = await db.pool.query<{ person_id: string }>(
      `UPDATE network.partner_access_tokens SET recovery_token_hash=network.hash_partner_token($2)
        WHERE id=$1 RETURNING person_id`, [created.id, code],
    );
    const personId = token.rows[0]!.person_id;
    if (scope === 'loja') {
      const other = await createPartnerFixture(db.pool);
      await db.pool.query('UPDATE network.partner_access_tokens SET person_id=$2 WHERE id=$1', [other.tokenId, personId]);
    } else {
      await db.pool.query(
        `INSERT INTO network.matriz_collaborators (environment,person_id,display_name,job,job_title,work_area)
         VALUES ('test',$1,'Apoio','colaborador','Auxiliar','other')`, [personId],
      );
    }

    const base = `/parceiro/${f.slug}/api/`;
    for (const [url, bearer, payload] of [
      [base + `funcionarios/${created.id}/reset-senha`, f.tokenPlain, { password: next }],
      [base + 'set-credentials', code, { username: 'alterado.' + scope, password: next }],
    ] as const) {
      const response = await app.inject({ method: 'POST', url, headers: { authorization: 'Bearer ' + bearer }, payload });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: 'personal_password_required' });
    }
    expect(await auth.authenticatePartnerToken(f.slug, code)).not.toBeNull();
    expect(await auth.authenticatePartnerSession(f.slug, login!.session_token)).not.toBeNull();
    expect(await q.authenticatePartnerLogin('test', f.slug, username, password)).not.toBeNull();
    expect(await q.authenticatePartnerLogin('test', f.slug, username, next)).toBeNull();
  });

  it('permite reset local com outro vínculo revogado e encerra sessões antigas', async () => {
    const q = await importQueries();
    const auth = await importAuth();
    const f = await createPartnerFixture(db.pool);
    const other = await createPartnerFixture(db.pool, { revokeToken: true });
    const created = await q.createPartnerFuncionario(f.ctx, null, 'reset.local', password, acessoVendas);
    await db.pool.query(`UPDATE network.partner_access_tokens SET person_id=(
        SELECT person_id FROM network.partner_access_tokens WHERE id=$1) WHERE id=$2`, [created.id, other.tokenId]);
    const old = await q.authenticatePartnerLogin('test', f.slug, created.username, password);
    expect(await q.resetPartnerFuncionarioPassword(other.ctx, created.id, next)).toEqual({ reset: false });
    expect(await q.resetPartnerFuncionarioPassword(f.ctx, created.id, next)).toEqual({ reset: true });
    expect(await auth.authenticatePartnerSession(f.slug, old!.session_token)).toBeNull();
    expect(await q.authenticatePartnerLogin('test', f.slug, created.username, password)).toBeNull();
    expect(await q.authenticatePartnerLogin('test', f.slug, created.username, next)).not.toBeNull();
  });

  it('consome o código só uma vez e preserva apenas a nova sessão ao recuperar acesso', async () => {
    const q = await importQueries();
    const auth = await importAuth();
    const f = await createPartnerFixture(db.pool);
    const old = await q.setOwnPartnerCredentials(f.ctx, 'dono.recupera', password, true, f.tokenPlain);
    const code = 'novo-codigo-' + f.slug;
    await db.pool.query('UPDATE network.partner_access_tokens SET recovery_token_hash=network.hash_partner_token($2) WHERE id=$1',
      [f.tokenId, code]);
    const results = await Promise.allSettled([
      q.setOwnPartnerCredentials(f.ctx, 'dono.recupera', next, true, code),
      q.setOwnPartnerCredentials(f.ctx, 'dono.recupera', next, true, code),
    ]);
    const valid = results.filter(r => r.status === 'fulfilled');
    expect(valid).toHaveLength(1);
    expect(results.find(r => r.status === 'rejected')?.reason).toMatchObject({ code: 'credentials_already_set' });
    expect(await auth.authenticatePartnerSession(f.slug, old.session_token)).toBeNull();
    expect(await auth.authenticatePartnerSession(f.slug, valid[0]!.value.session_token)).not.toBeNull();
    expect(await auth.authenticatePartnerToken(f.slug, code)).toBeNull();
  });

  it('reconfere vínculos depois de aguardar uma inclusão concorrente na Matriz', async () => {
    const q = await importQueries();
    const f = await createPartnerFixture(db.pool);
    const created = await q.createPartnerFuncionario(f.ctx, null, 'conta.concorrente', password, acessoVendas);
    const tx = await db.pool.connect();
    try {
      await tx.query('BEGIN');
      await tx.query(
        `INSERT INTO network.matriz_collaborators (environment,person_id,display_name,job,job_title,work_area)
         SELECT environment,person_id,'Apoio','colaborador','Auxiliar','other'
           FROM network.partner_access_tokens WHERE id=$1`, [created.id],
      );
      const reset = q.resetPartnerFuncionarioPassword(f.ctx, created.id, next);
      await vi.waitFor(async () => {
        const { rows } = await tx.query('SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))');
        expect(rows.length).toBeGreaterThan(0);
      }, { timeout: 8000 });
      await tx.query('COMMIT');
      await expect(reset).rejects.toMatchObject({ code: 'personal_password_required' });
    } catch (err) {
      await tx.query('ROLLBACK');
      throw err;
    } finally {
      tx.release();
    }
    expect(await q.authenticatePartnerLogin('test', f.slug, created.username, password)).not.toBeNull();
  }, 15_000);
});

// ── 8. set-credentials por sessão num login que já tem senha → erro ─────────
describe('Login — set-credentials sem overwrite', () => {
  it('login que já tem senha rejeita set-credentials por sessão (allowOverwrite=false)', async () => {
    const q = await importQueries();
    const f = await createPartnerFixture(db.pool);
    await q.setOwnPartnerCredentials(f.ctx, 'dono2', 'senha-segura-123', true); // 1º acesso
    await expect(q.setOwnPartnerCredentials(f.ctx, 'dono2b', 'outra-senha-456', false))
      .rejects.toBeInstanceOf(q.PartnerCredentialsAlreadySetError);
  });
});

// ── 9. Logout revoga a sessão ───────────────────────────────────────────────
describe('Login — logout', () => {
  it('revokePartnerSession invalida a sessão atual', async () => {
    const q = await importQueries();
    const auth = await importAuth();
    const f = await createPartnerFixture(db.pool);
    await q.createPartnerFuncionario(f.ctx, null, 'sai', 'senha-segura-123', acessoVendas);
    const login = await q.authenticatePartnerLogin('test', f.slug, 'sai', 'senha-segura-123');
    expect(await auth.authenticatePartnerSession(f.slug, login!.session_token)).not.toBeNull();

    await q.revokePartnerSession('test', login!.session_token);
    expect(await auth.authenticatePartnerSession(f.slug, login!.session_token)).toBeNull();
  });
});
