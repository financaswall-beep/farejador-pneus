import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerCaixaStaticRoutes } from '../../../src/admin/caixa/route-static.js';

describe('telas complementares do vendedor em /operacao', () => {
  it('serve os estilos e carrega a máscara do cliente antes de iniciar o caixa', async () => {
    const app = Fastify();
    try {
      registerCaixaStaticRoutes(app, async () => {});
      const html = (await app.inject('/operacao')).body;
      for (const [name, selector] of [
        ['sale-detail', '.pr-detail'],
        ['item-picker', '#checkout-picker'],
        ['customer-sheet', '#checkout-customer-modal'],
        ['counter-edit', '#checkout-price-dialog'],
        ['review', '#checkout-review-modal'],
      ]) {
        const file = '/operacao/caixa-partner-' + name + '.css';
        expect(html).toContain('href="' + file + '?v=');
        const response = await app.inject(file);
        expect(response.statusCode).toBe(200);
        expect(response.headers['content-type']).toContain('text/css');
        expect(response.body).toContain(selector);
      }
      const phone = '/operacao/caixa-partner-customer-phone.js';
      expect(html.indexOf(phone)).toBeGreaterThan(0);
      expect(html.indexOf(phone)).toBeLessThan(html.indexOf('/operacao/caixa-checkout.js?'));
      const script = await app.inject(phone);
      expect(script.statusCode).toBe(200);
      expect(script.headers['content-type']).toContain('javascript');
    } finally {
      await app.close();
    }
  });
});
