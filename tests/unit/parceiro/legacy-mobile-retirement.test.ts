import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

const root = process.cwd();

async function source(relativePath: string): Promise<string> {
  return readFile(path.join(root, relativePath), 'utf8');
}

async function runPartnerPanelRouting(mobile: boolean, token: boolean, workerScope = '/parceiro/loja-teste/') {
  const html = await source('parceiro/public/index.html');
  const inlineScript = html.match(/<script>\s*([\s\S]*?)\s*<\/script>/)?.[1];
  if (!inlineScript) throw new Error('script de entrada do painel não encontrado');

  let redirect: string | null = null;
  const fakeLocation = {
    origin: 'https://farejador.test',
    pathname: '/parceiro/loja-teste/',
    replace: (value: string) => { redirect = value; },
  };
  const unregister = vi.fn();
  const fakeNavigator = {
    maxTouchPoints: mobile ? 1 : 0,
    serviceWorker: {
      getRegistration: async () => ({ scope: fakeLocation.origin + workerScope, unregister }),
    },
  };
  const fakeStorage = {
    getItem: (key: string) => token && key === 'farejador_partner_token_loja-teste' ? 'sessao-existente' : null,
  };

  new Function('window', 'location', 'navigator', 'sessionStorage', 'localStorage', inlineScript)(
    { matchMedia: () => ({ matches: mobile }) },
    fakeLocation,
    fakeNavigator,
    { getItem: () => null },
    fakeStorage,
  );
  return { redirect, unregister };
}

describe('entrada web do parceiro e aposentadoria da PWA antiga', () => {
  it.each([true, false])('respeita a sessão da loja e pede login quando ausente (celular: %s)', async mobile => {
    const active = await runPartnerPanelRouting(mobile, true);
    expect(active.redirect).toBeNull();
    expect(active.unregister).toHaveBeenCalledOnce();
    const expired = await runPartnerPanelRouting(mobile, false);
    expect(expired.redirect).toBe('/login?loja=loja-teste');
  });

  it('não remove um worker compartilhado fora do escopo da loja', async () => {
    const panel = await runPartnerPanelRouting(true, true, '/');
    expect(panel.unregister).not.toHaveBeenCalled();
  });

  it('entrega o painel clássico mesmo com indicação de dispositivo móvel no servidor', async () => {
    vi.stubEnv('FAREJADOR_ENV', 'test');
    vi.stubEnv('DATABASE_URL', 'postgresql://localhost:1/test');
    vi.stubEnv('PARTNER_DATABASE_URL', 'postgresql://localhost:1/test');
    vi.stubEnv('CHATWOOT_HMAC_SECRET', 'test-secret');
    vi.stubEnv('ADMIN_AUTH_TOKEN', 'test-admin');
    const app = Fastify();
    try {
      const { registerParceiroRoute } = await import('../../../src/parceiro/route.js');
      await registerParceiroRoute(app);
      const path = '/parceiro/loja-teste';
      for (const headers of [{ 'sec-ch-ua-mobile': '?1' }, { 'user-agent': 'Mozilla/5.0 (iPhone)' }]) {
        const canonical = await app.inject({ url: path, headers });
        expect(canonical.headers.location).toBe(path + '/');
        const panel = await app.inject({ url: path + '/', headers });
        expect(panel.statusCode).toBe(200);
        expect(panel.headers['content-type']).toContain('text/html');
        expect(panel.body).toContain('farejador_partner_token_');
      }
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it('impede novas instalações e desarma instalações PWA existentes', async () => {
    const [html, worker, route] = await Promise.all([
      source('parceiro/public/index.html'),
      source('parceiro/public/sw.js'),
      source('src/parceiro/route.ts'),
    ]);

    expect(html).not.toContain('manifest.webmanifest');
    expect(html).not.toContain('app.push.js');
    expect(worker).toContain('self.registration.unregister()');
    expect(worker).toContain("client.navigate('/operacao')");
    expect(route).not.toContain('/api/push/');
    await expect(access(path.join(root, 'parceiro/public/manifest.webmanifest'))).rejects.toThrow();
  });

  it('remove o disparador e as dependências de push do runtime', async () => {
    const [server, packageJson] = await Promise.all([
      source('src/app/server.ts'),
      source('package.json'),
    ]);

    expect(server).not.toContain('startPartnerPushFanout');
    expect(packageJson).not.toContain('web-push');
  });
});
