import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../../../src/admin/auth.js', () => ({ requireAdminAuth: vi.fn() }));
vi.mock('../../../src/shared/config/env.js', () => ({ env: {} }));

describe('Estoque — cabeçalho panorâmico', () => {
  it('entrega o arquivo WebP solicitado pelo HTML do parceiro e mantém o atalho da Matriz', async () => {
    const { registerPainelStatic } = await import('../../../src/admin/painel/route-static.js');
    const html = readFileSync('painel/public/index.html', 'utf8');
    const urls = [...html.matchAll(/src="(\/admin\/painel\/assets\/estoque-hero[^"]*)"/g)]
      .map(match => match[1]!.replace(/&amp;/g, '&'));
    expect(urls.some(url => url.includes('estoque-hero-warehouse.webp'))).toBe(true);
    expect(urls.some(url => url.includes('preview=warehouse'))).toBe(true);
    const warehouse = readFileSync('painel/public/assets/estoque-hero-warehouse.webp');
    const tire = readFileSync('painel/public/assets/tire-dashboard.webp');
    const app = Fastify();
    try {
      await registerPainelStatic(app);
      for (const url of urls) {
        const res = await app.inject(url);
        expect(res.statusCode, url).toBe(200);
        expect(res.headers['content-type']).toBe('image/webp');
        const expected = url.includes('preview=tire') ? tire : warehouse;
        expect(res.rawPayload.equals(expected), url).toBe(true);
      }
    } finally { await app.close(); }
  });

  it('preserva a operação existente e serve o hero WebP do galpão', () => {
    const html = readFileSync(resolve('painel/public/index.html'), 'utf8');
    const staticRoutes = readFileSync(resolve('src/admin/painel/route-static.ts'), 'utf8');
    const banner = statSync(resolve('painel/public/assets/estoque-hero.webp'));
    const previewBanner = statSync(resolve('painel/public/assets/estoque-hero-warehouse.webp'));
    const tireThumbnail = statSync(resolve('painel/public/assets/tire-dashboard.webp'));

    expect(html).toContain('/admin/painel/assets/estoque-hero.webp?preview=warehouse&v=20260724-estoque-banner-prod1');
    expect(html).not.toContain('/admin/painel/assets/estoque-hero.webp?v=20260723-estoque-rede1');
    expect(html).toContain('aria-labelledby="estoque-heading"');
    expect(html).toContain('id="estoque-heading"');
    expect(html).toContain('aria-label="Seções de Estoque"');
    expect(html).toContain('min-h-[148px]');
    expect(html).toContain('class="relative mb-0 min-h-[148px] overflow-hidden rounded-t-xl');
    expect(html).toContain('class="relative z-20 flex min-h-[148px] flex-col justify-center px-8 py-6 xl:px-10"');
    expect(html).toContain('class="absolute inset-0 min-h-[148px] overflow-hidden rounded-t-xl');
    expect(html).toContain('bg-gradient-to-r from-emerald-950 via-emerald-950/75 to-emerald-950/5');
    expect(html).toContain('galpão oficial');
    expect(html).toContain("stockTab = 'movimentacoes'; loadGalpaoFilme(null, null)");
    expect(html).toContain("stockTab = 'conciliacao'; loadStockReconciliation()");
    expect(html).toContain("stockOperacao = 'entrada'");
    expect(html).toContain("stockOperacao = 'ajuste'");
    expect(staticRoutes).toContain("fastify.get('/admin/painel/assets/estoque-hero.webp'");
    expect(staticRoutes).toContain(": 'assets/estoque-hero.webp';");
    expect(staticRoutes).toContain("query.preview === 'warehouse'");
    expect(staticRoutes).toContain("'assets/estoque-hero-warehouse.webp'");
    expect(staticRoutes).toContain("query.preview === 'tire'");
    expect(staticRoutes).toContain("'assets/tire-dashboard.webp'");
    expect(banner.size).toBeGreaterThan(0);
    expect(banner.size).toBeLessThan(100_000);
    expect(previewBanner.size).toBeGreaterThan(0);
    expect(previewBanner.size).toBeLessThan(100_000);
    expect(tireThumbnail.size).toBeGreaterThan(0);
    expect(tireThumbnail.size).toBeLessThan(100_000);
  });
});
