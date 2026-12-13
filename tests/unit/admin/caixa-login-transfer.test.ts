import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { mintCaixaSessionForPerson, validateCaixaSession } from '../../../src/admin/caixa/queries.js';
import { registerCaixaOperationLoginRoutes } from '../../../src/admin/caixa/route-operation-login.js';

vi.mock('../../../src/persistence/db.js', () => ({ pool: {} }));
vi.mock('../../../src/shared/config/env.js', () => ({ env: { FAREJADOR_ENV: 'test', OPERACAO_LOJA_PORTAL: true } }));
vi.mock('../../../src/parceiro/queries.js', () => ({ mintPartnerSession: vi.fn() }));

const scripts = ['caixa-core.js', 'caixa-modules.js', 'caixa.js']
  .map(file => readFileSync('painel/public/' + file, 'utf8'));
const entryKey = 'farejador_operation_entry';
const matrix = {
  channel: 'operation', mode: 'direct', scope: 'matrix', workplace_id: 'matrix',
  session_token: 'cs_' + 'a'.repeat(64), expires_at: new Date(Date.now() + 60_000).toISOString(),
  display_name: 'Ana', username: 'ana', store_name: 'Matriz', role: 'colaborador',
  modules: { retiradas: true },
};
const partner = {
  ...matrix, scope: 'partner', role: 'funcionario', slug: 'meier', workplace_id: 'partner:meier',
  session_token: 'ps_' + 'b'.repeat(64), store_name: 'Méier', modules: { vendas: true },
};
const matrixMe = { username: 'ana', role: matrix.role, modules: matrix.modules };
const partnerMe = { username: 'ana', role: partner.role, slug: partner.slug, permissions: { estoque: true } };

function storage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
}

async function boot(entry?: string, me: object = matrixMe, status = 200, previous = false, hash = '') {
  const sessionStorage = storage();
  const localStorage = storage();
  if (entry !== undefined) sessionStorage.setItem(entryKey, entry);
  if (previous) {
    localStorage.setItem('2w_caixa_token', 'cs_' + 'c'.repeat(64));
    localStorage.setItem('2w_caixa_escopo', 'matrix');
    localStorage.setItem('2w_caixa_usuario', 'anterior');
  }

  const caixa = {
    applyPreferences: vi.fn(), showLogin: vi.fn(), showSession: vi.fn(),
    unitTransition: { show: vi.fn(), finish: vi.fn() },
    syncSessionMetadata: (_data: object) => {},
    initialOperationTab: () => '',
  };
  const showLogin = vi.fn();
  const document = {
    addEventListener: vi.fn(),
    querySelector: () => ({ classList: { remove: vi.fn() } }),
    getElementById: () => ({
      addEventListener: vi.fn(), focus: vi.fn(), classList: { add: vi.fn(), remove: vi.fn() },
    }),
  };
  const window = { Caixa: caixa, addEventListener: vi.fn(), location: { hash, replace: showLogin } };
  const fetch = vi.fn(async (_url: string, _options: object) => {
    const payload = await me;
    return { status, ok: status === 200, json: async () => payload };
  });
  const context = { window, document, sessionStorage, localStorage, fetch, location: window.location };
  runInNewContext(scripts[0]!, context);
  runInNewContext(scripts[1]!, context);
  const showSession = vi.fn((data: object) => caixa.syncSessionMetadata(data));
  Object.assign(caixa, { showSession });
  runInNewContext(scripts[2]!, context);
  await new Promise<void>(resolve => setImmediate(resolve));
  return { showSession, showLogin, fetch, sessionStorage, localStorage, caixa };
}

describe('entrada na Operação pelo login unificado', () => {
  it.each(['/api/caixa/login', '/api/caixa/login/escolher'])('encerra %s sem validar credenciais nem emitir sessão', async url => {
    const app = Fastify();
    registerCaixaOperationLoginRoutes(app, async () => {});
    try {
      const response = await app.inject({
        method: 'POST', url,
        payload: { username: 'ana', password: 'exemplo', workplace_id: 'matrix', ticket: 'ot_' + 'a'.repeat(64) },
      });
      expect(response.statusCode).toBe(410);
      expect(response.json()).toEqual({ error: 'login_retired', login: '/login' });
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(response.headers.location).toBeUndefined();
    } finally { await app.close(); }
  });

  it('consome a sessão da Matriz uma vez e a mantém somente na aba', async () => {
    const app = await boot(JSON.stringify(matrix), matrixMe, 200, true);
    expect(app.sessionStorage.getItem(entryKey)).toBeNull();
    expect(app.fetch).toHaveBeenCalledWith('/api/caixa/me', {
      headers: { Authorization: 'Bearer ' + matrix.session_token },
    });
    expect(app.sessionStorage.getItem('2w_caixa_token')).toBe(matrix.session_token);
    expect(app.localStorage.getItem('2w_caixa_token')).toBeNull();
    expect(app.caixa.initialOperationTab()).toBe('pickups');
    expect(app.showSession).toHaveBeenCalledOnce();
  });

  it('usa o escopo e a loja do parceiro e atualiza as permissões com /me', async () => {
    const app = await boot(JSON.stringify(partner), partnerMe, 200, true);
    expect(app.fetch).toHaveBeenCalledWith('/parceiro/meier/api/me', {
      headers: { Authorization: 'Bearer ' + partner.session_token },
    });
    expect(app.sessionStorage.getItem('farejador_partner_token_meier')).toBe(partner.session_token);
    expect(app.localStorage.getItem('farejador_partner_token_meier')).toBeNull();
    expect(JSON.parse(app.sessionStorage.getItem('2w_caixa_modulos')!)).toMatchObject({ vendas: false, estoque: true });
    expect(app.showSession).toHaveBeenCalledWith(partnerMe);
  });

  it('mantém a cobertura enquanto /me está pendente e só a retira após abrir a loja validada', async () => {
    const pending = Promise.withResolvers<typeof partnerMe>();
    const app = await boot(JSON.stringify(partner), pending.promise);
    const { finish } = app.caixa.unitTransition;
    expect(app.fetch).toHaveBeenCalledOnce();
    expect(app.showSession).not.toHaveBeenCalled();
    expect(app.showLogin).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();

    pending.resolve(partnerMe);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(app.showSession).toHaveBeenCalledWith(partnerMe);
    expect(app.showLogin).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledOnce();
    expect(app.showSession).toHaveBeenCalledBefore(finish);
  });

  it.each(['#entregas', '#vendas', '', '#outra'])('vai ao login sem credenciais e só aceita atalhos conhecidos (%s)', async hash => {
    const app = await boot(undefined, matrixMe, 200, false, hash);
    expect(app.fetch).not.toHaveBeenCalled();
    expect(app.showSession).not.toHaveBeenCalled();
    expect(app.showLogin).toHaveBeenCalledWith('/login?operacao=1' + (hash === '#outra' ? '' : hash));
    expect(app.caixa.unitTransition.finish).not.toHaveBeenCalled();
  });

  it('mantém a sessão normal do aplicativo se não há transferência', async () => {
    const app = await boot(undefined, matrixMe, 200, true);
    expect(app.fetch).toHaveBeenCalledOnce();
    expect(app.showSession).toHaveBeenCalledWith(matrixMe);
    expect(app.localStorage.getItem('2w_caixa_token')).toBe('cs_' + 'c'.repeat(64));
    expect(app.sessionStorage.getItem('2w_caixa_token')).toBeNull();
  });

  it('limpa a sessão antiga expirada e preserva o destino de entregas', async () => {
    const app = await boot(undefined, {}, 401, true, '#entregas');
    expect(app.showLogin).toHaveBeenCalledExactlyOnceWith('/login?operacao=1&sessao=expirada#entregas');
    expect(app.localStorage.getItem('2w_caixa_token')).toBeNull();
    expect(app.showSession).not.toHaveBeenCalled();
    expect(app.caixa.unitTransition.finish).not.toHaveBeenCalled();
  });

  it('o 401 da unidade anterior não encerra a sessão que a substituiu', async () => {
    const pending = Promise.withResolvers<object>();
    const app = await boot(JSON.stringify(partner), pending.promise, 401);
    app.sessionStorage.setItem('2w_caixa_token', 'nova-sessao');
    pending.resolve({});
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(app.sessionStorage.getItem('2w_caixa_token')).toBe('nova-sessao');
    expect(app.showLogin).not.toHaveBeenCalled();
    expect(app.showSession).not.toHaveBeenCalled();
  });

  it.each([
    ['JSON quebrado', '{'],
    ['canal incorreto', JSON.stringify({ ...matrix, channel: 'panel' })],
    ['escolha incompleta', JSON.stringify({ ...matrix, mode: 'choose' })],
    ['token de outro escopo', JSON.stringify({ ...partner, session_token: matrix.session_token })],
    ['outra unidade', JSON.stringify({ ...partner, workplace_id: 'partner:outra' })],
    ['sessão expirada', JSON.stringify({ ...matrix, expires_at: '2000-01-01T00:00:00Z' })],
  ])('recusa %s sem retomar a conta anterior', async (_, value) => {
    const app = await boot(value, matrixMe, 200, true);
    expect(app.sessionStorage.getItem(entryKey)).toBeNull();
    expect(app.localStorage.getItem('2w_caixa_token')).toBeNull();
    expect(app.fetch).not.toHaveBeenCalled();
    expect(app.showSession).not.toHaveBeenCalled();
    expect(app.showLogin).toHaveBeenCalledOnce();
    expect(app.caixa.unitTransition.finish).not.toHaveBeenCalled();
    expect(app.showLogin).toHaveBeenCalledWith('/login?operacao=1&sessao=expirada');
  });

  it.each([401, 403, 500, 200])('não reaproveita a sessão após /me inválido ou indisponível (%i)', async status => {
    const app = await boot(JSON.stringify(partner), { ...partnerMe, slug: 'outra' }, status, true);
    expect(app.showSession).not.toHaveBeenCalled();
    expect(app.showLogin).toHaveBeenCalledOnce();
    expect(app.caixa.unitTransition.finish).not.toHaveBeenCalled();
    expect(app.showLogin).toHaveBeenCalledWith('/login?operacao=1&sessao=expirada');
    expect(app.sessionStorage.getItem('2w_caixa_token')).toBeNull();
    expect(app.sessionStorage.getItem('farejador_partner_token_meier')).toBeNull();
    expect(app.localStorage.getItem('2w_caixa_token')).toBeNull();
  });
});

it('emite e valida a sessão da Matriz quando só Retiradas foi concedida', async () => {
  const row = {
    display_name: 'Ana', username: 'ana', job: 'colaborador', work_area: 'administrative',
    panel_role: null, allow_retiradas: true,
  };
  const query = vi.fn().mockResolvedValue({ rows: [row] });
  const pool = { query } as unknown as Pool;
  const result = await mintCaixaSessionForPerson('test', 'pessoa', 'colaborador', pool);
  const auth = await validateCaixaSession('test', result!.session_token, pool);
  expect(query.mock.calls[0]![0]).toContain('COALESCE(op.allow_retiradas,false)');
  expect(query.mock.calls[2]![0]).toContain('COALESCE(op.allow_retiradas,false)');
  expect(auth?.modules).toEqual({ vendas: false, estoque: false, entregas: false, financeiro: false, retiradas: true });
});
