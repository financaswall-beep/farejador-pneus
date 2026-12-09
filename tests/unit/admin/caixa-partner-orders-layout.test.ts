import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerCaixaStaticRoutes } from '../../../src/admin/caixa/route-static.js';
import { partnerScreen } from './helpers/partner-simple-dom.js';

describe('layout da aba Pedidos do operador', () => {
  it('mantém o cabeçalho e o menu no início, na lista de retiradas e no detalhe', async () => {
    const { C, ready, node, button } = partnerScreen();
    const inOrders = () => {
      expect(node('app').classList.contains('is-partner-operator')).toBe(true);
      expect(node('app').classList.contains('is-partner-orders')).toBe(true);
      expect(node('app').classList.contains('is-partner-commerce')).toBe(false);
      expect(node('partner-home-orders').attributes['aria-current']).toBe('page');
    };
    C.partnerData.state.pickups = [{
      order_id: 'retirada-demo', awaiting_pickup: true, status: 'confirmed', items: [{ tire_size: '80/100-14', quantity: 1 }],
    }];
    ready(); inOrders();
    await button('VER PEDIDO').click(); inOrders();
    expect(C.partnerHome.currentTab()).toBe('partner-pickups');
    await button('VER RETIRADA').click(); inOrders();
    expect(C.partnerHome.currentTab()).toBe('partner-pickup');
    await node('partner-home-sales').click();
    expect(node('app').classList.contains('is-partner-operator')).toBe(true);
    expect(node('app').classList.contains('is-partner-orders')).toBe(false);
    expect(node('partner-home-orders').attributes['aria-current']).toBeUndefined();
    expect(node('partner-home-sales').attributes['aria-current']).toBe('page');
    await node('partner-home-orders').click(); inOrders();
    C.partnerHome.reset();
    expect(node('app').classList.contains('is-partner-orders')).toBe(false);
    expect(node('app').classList.contains('is-partner-operator')).toBe(false);
  });

  it('preserva o acesso a Pedidos sem conceder módulos ao vendedor ou aplicar seu layout à Matriz', async () => {
    const seller = partnerScreen(true, { vendas: true });
    seller.storage.set('role', 'funcionario');
    seller.C.partnerData.start = vi.fn();
    seller.C.partnerHome.start({ display_name: 'Vendedor' });
    seller.ready();
    for (const name of ['stock', 'buy']) {
      const tab = seller.node('partner-home-' + name);
      expect(tab.disabled).toBe(true);
      await tab.click();
      expect(seller.C.partnerHome.currentTab()).toBe('partner-home');
    }
    expect(seller.C.canModule('conversas')).toBe(false);
    seller.setSession('');
    seller.C.partnerHome.sync('partner-home');
    expect(seller.node('app').classList.contains('is-partner-operator')).toBe(false);
    expect(seller.node('app').classList.contains('is-partner-orders')).toBe(false);

    const matrix = partnerScreen(false);
    matrix.C.showTab('partner-home');
    expect(matrix.node('app').classList.contains('is-partner-orders')).toBe(false);
    expect(matrix.node('app').classList.contains('is-partner-operator')).toBe(false);
  });

  it('entrega pelo servidor a folha de Pedidos referenciada pelo aplicativo', async () => {
    const app = Fastify();
    try {
      registerCaixaStaticRoutes(app, async () => {});
      const page = await app.inject('/operacao');
      const href = page.body.match(/href="([^"]*\/caixa-partner-orders-layout\.css[^"]*)"/)?.[1];
      expect(href).toBeTruthy();
      const css = await app.inject(href!);
      expect(css.statusCode).toBe(200);
      expect(css.headers['content-type']).toContain('text/css');
      expect(css.body).toContain('.is-partner-orders');
    } finally {
      await app.close();
    }
  });
});
