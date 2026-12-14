import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { partnerScreen, TestNode } from '../admin/helpers/partner-simple-dom.js';

const read = (file: string) => readFileSync(file, 'utf8');
const product = { stock_id: 'pneu', item_name: 'Pneu', quantity_on_hand: 2, sale_price: 75 };
const permissions = (...names: string[]) => (name: string) => names.includes(name);

function modern(...rights: string[]) {
  const env: any = { window: {}, crypto: { randomUUID: () => 'chave-teste' } };
  const values = new Map();
  env.localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  runInNewContext(read('parceiro/public/venda-pendente.js'), env);
  runInNewContext(read('painel/public/app.partner-vendas.js'), env);
  const app = env.window.PAINEL_MODULES.partnerVendas();
  app.partnerVendas.recovery = env.window.FarejadorSaleRecovery.bind('a'.repeat(64));
  app.hasPanelModule = permissions('vendas', ...rights);
  app.panelWorkplace = { role: 'funcionario' };
  app.partnerApiWrite = vi.fn().mockResolvedValue({ order_id: 'confirmada' });
  app.loadPartnerVendas = vi.fn();
  app.partnerVendasAdd(product);
  return app;
}

function classic(...rights: string[]) {
  const env: any = { window: {}, confirm: vi.fn(() => true), Error, localStorage: { setItem: vi.fn() } };
  for (const file of ['pdv.origem', 'pdv', 'pedidos', 'labels']) {
    runInNewContext(read('parceiro/public/app.' + file + '.js'), env);
  }
  const modules = env.window.PARCEIRO_MODULES;
  const app: any = { saleForm: modules.pdvOrigem(), posCart: [], posNotes: '', posCartTotal: 75,
    produtos: [product], stockAvailable: () => 2, api: vi.fn(), loadData: vi.fn(),
    uuid: () => 'chave-teste', canSee: permissions('vendas', ...rights), ...modules.pdv() };
  for (const name of ['pedidos', 'labels']) Object.defineProperties(app, Object.getOwnPropertyDescriptors(modules[name]()));
  Object.assign(app, { flash: vi.fn(), num: (v: number) => Number(v) || 0, toE164Phone: () => null });
  app.posAddProduct(product);
  app.resetOrderForm();
  app.orderForm.delivery_address = 'Rua de teste, 1';
  return app;
}

describe('ações de venda da unidade', () => {
  it('moderno protege preço, descontos por item e total, preservando o registro pelo preço da loja', async () => {
    const app = modern();
    const form = app.partnerVendas.form;
    const item = form.items[0];
    for (const [target, key, value] of [[item, 'unit_price', 72], [item, 'unit_price', 78],
      [item, 'discount_amount', 1], [form, 'discount_amount', 1]] as const) {
      const previous = target[key];
      target[key] = value;
      await app.partnerVendasSubmit();
      expect(app.partnerApiWrite).not.toHaveBeenCalled();
      expect(form.error).toMatch(/permissão|acesso/);
      target[key] = previous;
    }
    await app.partnerVendasSubmit();
    expect(app.partnerApiWrite).toHaveBeenCalledOnce();
    expect(app.partnerApiWrite.mock.calls[0][2].items[0]).toMatchObject({ unit_price: 75, reference_unit_price: 75 });
  });

  it('moderno separa autorização de negociar e de cancelar e trata a revogação no servidor', async () => {
    const app = modern('negociar_preco');
    app.partnerVendas.form.discount_amount = 5;
    await app.partnerVendasSubmit();
    expect(app.partnerApiWrite.mock.calls[0][2].discount_amount).toBe(5);
    app.partnerApiWrite.mockClear();
    const row = { order_id: 'confirmada' };
    await app.partnerVendasCancel(row, 'teste');
    expect(app.partnerApiWrite).not.toHaveBeenCalled();
    app.hasPanelModule = permissions('vendas', 'cancelar_vendas');
    app.partnerApiWrite.mockRejectedValueOnce({ status: 403, code: 'partner_sale_cancel_forbidden' });
    await app.partnerVendasCancel(row, 'teste');
    expect(app.partnerVendas.actionError).toMatch(/permissão|acesso/);
    expect(app.partnerVendas.notice).toBe('');
  });

  it.each([[403, 'partner_sale_price_forbidden', /permissão|acesso/], [409, 'partner_sale_price_missing', /sem preço/],
    [409, 'partner_sale_price_changed', /mudou/]] as const)('moderno trata a recusa %s %s sem perder o carrinho', async (status, code, message) => {
    const app = modern('negociar_preco');
    app.partnerApiWrite.mockRejectedValueOnce({ status, code });
    await app.partnerVendasSubmit();
    expect(app.partnerVendas.form.error).toMatch(message);
    expect(app.partnerVendas.form.items).toHaveLength(1);
    expect(app.partnerVendas.recovery.key).toBeFalsy();
    expect(app.partnerApiWrite).toHaveBeenCalledOnce();
  });

  it('clássico protege o desconto e o cancelamento de venda efetivada, sem impedir o descarte do carrinho', async () => {
    const app = classic();
    app.posDiscountAmount = 1;
    await app.posFinalizeSale();
    await app.cancelSale('confirmada');
    expect(app.api).not.toHaveBeenCalled();
    expect(app.posCart).toHaveLength(1);
    app.posClearCart();
    expect(app.posCart).toHaveLength(0);
    app.posAddProduct(product);
    await app.posFinalizeSale();
    expect(app.api).toHaveBeenCalledOnce();
    expect(JSON.parse(app.api.mock.calls[0][1].body).items[0]).toMatchObject({ unit_price: 75, reference_unit_price: 75 });
  });

  it('clássico usa o preço da loja no pedido e permite negociar apenas quando autorizado', async () => {
    for (const allowed of [false, true]) {
      const app = classic(allowed ? 'negociar_preco' : 'cancelar_vendas');
      app.orderItemForm = { partner_stock_id: 'pneu', quantity: 1, unit_price: 70 };
      app.addOrderItem();
      await app.submitOrder();
      expect(JSON.parse(app.api.mock.calls[0][1].body).items[0]).toMatchObject({
        unit_price: allowed ? 70 : 75, reference_unit_price: 75,
      });
      await app.cancelSale('confirmada');
      expect(app.api.mock.calls.length).toBe(allowed ? 1 : 2);
    }
  });

  it.each([[true, 'funcionario', false, false], [true, 'funcionario', true, true],
    [true, 'owner', false, true], [false, 'vendedor', false, true]] as const)(
    'aplicativo parceiro=%s com %s e negociação=%s preserva a regra do escopo', (partner, role, allowed, edit) => {
      const { storage, context, C, node } = partnerScreen(partner, { vendas: true, negociar_preco: allowed });
      storage.set('role', role);
      Object.assign(context.document, { querySelectorAll: () => [] });
      for (const file of ['pricing', 'view']) runInNewContext(read('painel/public/caixa-checkout-' + file + '.js'), context);
      const line = { product: { product_id: 'pneu', product_name: 'Pneu' }, negotiatedPrice: 75, referencePrice: 75, quantity: 1 };
      const state = { cart: new Map([['pneu', line]]) };
      const catalog = { productTitle: () => 'Pneu', productDetails: () => 'Novo', productImage: () => new TestNode() };
      const pricing = C.createCheckoutPricing(state, {}, catalog.productTitle, vi.fn(), catalog);
      const view = C.createCheckoutView(state, catalog, pricing, vi.fn());
      node('checkout-empty-cart').append(new TestNode('strong'), new TestNode('p'));
      view.render();
      const cart = node('checkout-lines');
      expect(Boolean(cart.querySelector('.co-line-price'))).toBe(edit);
      expect(cart.querySelector('.co-remove')).not.toBeNull();
      expect(Boolean(pricing.reviewRow(line).querySelector('input'))).toBe(edit);
      expect(pricing.cartTotals().valid).toBe(true);
      line.negotiatedPrice = 72;
      expect(pricing.cartTotals().valid).toBe(edit);
    });
});
