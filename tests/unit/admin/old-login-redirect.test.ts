import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';

const owner = vi.fn();
vi.mock('../../../src/admin/session.js', () => ({ hasMatrizOwner: owner }));
vi.mock('../../../src/admin/auth.js', () => ({ requireAdminAuth: vi.fn() }));
vi.mock('../../../src/shared/config/env.js', () => ({ env: {} }));

it('preserva só a instalação inicial e encaminha atalhos sem copiar parâmetros desconhecidos', async () => {
  const { registerPainelStatic } = await import('../../../src/admin/painel/route-static.js');
  const app = Fastify();
  await registerPainelStatic(app);
  try {
    owner.mockResolvedValue(false);
    const initial = await app.inject('/admin/login');
    expect(initial.body).toContain('id="bootstrap-form"');
    expect(initial.body).not.toContain('id="login-form"');
    owner.mockResolvedValue(true);
    for (const query of ['', '?username=segredo', '?dot_return=https://outro.test', '?dot_return=//outro.test']) {
      const response = await app.inject('/admin/login' + query);
      expect(response.statusCode).toBe(303);
      expect(response.headers.location).toBe('/login');
      expect(response.headers['cache-control']).toBe('no-store');
    }
    const target = encodeURIComponent('/admin/dot/authorize?state=teste');
    expect((await app.inject('/admin/login?dot_return=' + target)).headers.location)
      .toBe('/login?dot_return=' + target);
  } finally { await app.close(); }
});

it('mantém a entrada e a ativação em /login e não processa senha ou escolha antigas do portal', async () => {
  const { registerLoginGlobalRoute } = await import('../../../src/parceiro/login-global.route.js');
  const app = Fastify();
  await registerLoginGlobalRoute(app);
  try {
    const page = await app.inject('/login?primeiro=1');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('id="form-primeiro"');
    for (const url of ['/api/login', '/api/login/escolher']) {
      const response = await app.inject({ method: 'POST', url, payload: { username: 'teste', password: 'senha-teste' } });
      expect(response.statusCode).toBe(410);
      expect(response.headers.location).toBeUndefined();
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(response.json()).toEqual({ error: 'login_retired', login: '/login' });
    }
  } finally { await app.close(); }
});
