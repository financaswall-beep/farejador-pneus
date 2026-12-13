import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const seller = { id: 'a318152d-ebcd-4ebc-a898-4342e03b746e', name: 'Vendedora A' };
const choices = { can_assign: true, sellers: [seller] };
const item = { partner_stock_id: 'produto', quantity: 1, unit_price: 60 };

function classic() {
  const env: Record<string, any> = { window: {}, localStorage: { setItem: vi.fn() } };
  for (const module of ['pdv.origem', 'pdv', 'pedidos', 'auth']) {
    runInNewContext(readFileSync('parceiro/public/app.' + module + '.js', 'utf8'), env);
  }
  const mods = env.window.PARCEIRO_MODULES;
  const sent: any[] = [];
  const app: any = {
    apiToken: 'sessao', slug: 'loja', isOwner: true, canSee: () => true,
    api: vi.fn(async (path, options) => {
      if (path === 'vendas/vendedores') return choices;
      if (path === 'vendas') sent.push(JSON.parse(options.body));
      return {};
    }),
    flash: vi.fn(), loadData: vi.fn(), errMessage: (e: Error) => e.message,
    num: Number, uuid: () => '12345678', toE164Phone: () => null,
    saleForm: mods.pdvOrigem(), posCart: [item], posCartTotal: 60, posNotes: '',
    ...mods.pdv(), ...mods.auth(),
  };
  Object.defineProperties(app, Object.getOwnPropertyDescriptors(mods.pedidos()));
  app.resetOrderForm();
  app.orderForm.delivery_address = 'Entrega de teste';
  app.orderCart = [item];
  return { app, sent };
}

function modern() {
  const env: Record<string, any> = { window: {}, crypto: { randomUUID: () => '12345678' } };
  runInNewContext(readFileSync('painel/public/app.partner-vendas.js', 'utf8'), env);
  return {
    ...env.window.PAINEL_MODULES.partnerVendas(),
    partnerApiGet: vi.fn().mockResolvedValue(choices),
    partnerApiWrite: vi.fn(), loadPartnerVendas: vi.fn(),
    panelPartnerSlug: 'loja', panelPartnerToken: 'sessao',
  };
}

describe('PDV e pedidos do painel clássico', () => {
  it('Novo pedido inicia com origem própria e não atribui entrega a outro vendedor', async () => {
    const { app, sent } = classic();
    app.saleForm.seller_token_id = seller.id;
    await app.submitOrder();
    expect(sent[0]).toMatchObject({ source_tag: 'porta', fulfillment_mode: 'delivery' });
    expect(sent[0]).not.toHaveProperty('source_reason');
    expect(sent[0]).not.toHaveProperty('seller_token_id');
  });

  it.each(['posFinalizeSale', 'submitOrder', 'saveSale'])('%s só permite indicação 2W explícita pelo dono e limpa a origem', async method => {
    const { app, sent } = classic();
    const field = method === 'submitOrder' ? 'orderForm' : 'saleForm';
    app.saleForm.partner_stock_id = 'produto';
    const form = app[field];
    form.source_tag = '2w';
    for (const reason of ['   abc   ', 'A'.repeat(241)]) {
      form.source_reason = reason;
      await app[method]();
      expect(app.flash).toHaveBeenLastCalledWith('partner_sale_source_reason_required');
    }
    form.source_reason = '  Indicação da Rede  ';
    app.isOwner = false;
    await app[method]();
    expect(app.flash).toHaveBeenLastCalledWith('partner_sale_source_forbidden');
    expect(sent).toHaveLength(0);
    app.isOwner = true;
    await app[method]();
    expect(sent[0]).toMatchObject({ source_tag: '2w', source_reason: 'Indicação da Rede' });
    expect(sent[0]).not.toHaveProperty('seller_token_id');
    expect(app[field]).toMatchObject({ source_tag: 'porta', source_reason: '' });
  });

  it('atribui no balcão e limpa a seleção após finalizar, limpar ou mudar a origem', async () => {
    const { app, sent } = classic();
    app.isOwner = false;
    const form = app.saleForm;
    await form.loadSellers(app, () => app.api('vendas/vendedores'));
    form.seller_token_id = seller.id;
    form.source_tag = 'walkin_telefone';
    form.onSourceChange();
    expect(form.seller_token_id).toBe('');
    form.seller_token_id = seller.id;
    await app.posFinalizeSale();
    expect(sent[0]).toMatchObject({ source_tag: 'walkin_telefone', seller_token_id: seller.id });
    expect(form.seller_token_id).toBe('');
    form.seller_token_id = seller.id;
    app.posClearCart();
    expect(form.seller_token_id).toBe('');
  });

  it('um erro ou negativa não oferece vendedores nem confirma uma seleção desatualizada', async () => {
    const { app, sent } = classic();
    app.api.mockResolvedValueOnce({ ...choices, can_assign: false });
    await app.saleForm.loadSellers(app, () => app.api('vendas/vendedores'));
    expect(app.saleForm.canChooseSeller).toBe(false);
    app.saleForm.seller_token_id = seller.id;
    await app.posFinalizeSale();
    expect(sent).toHaveLength(0);
    app.api.mockRejectedValueOnce(new Error('offline'));
    await app.saleForm.loadSellers(app, () => app.api('vendas/vendedores'));
    expect(app.saleForm.canChooseSeller).toBe(false);
    expect(app.saleForm.saleSellerError).toBe(true);
  });

  it('preserva a chave e o vendedor na repetição após falha de rede', async () => {
    const { app, sent } = classic();
    await app.saleForm.loadSellers(app, () => app.api('vendas/vendedores'));
    app.saleForm.seller_token_id = seller.id;
    app.uuid = vi.fn(() => 'chave-transacao');
    app.api.mockRejectedValueOnce(new Error('offline'));
    await app.posFinalizeSale();
    expect(app.saleForm.seller_token_id).toBe(seller.id);
    await app.posFinalizeSale();
    expect(app.uuid).toHaveBeenCalledTimes(1);
    expect(sent[0]).toMatchObject({ idempotency_key: 'chave-transacao', seller_token_id: seller.id });
    expect(sent[0]).not.toHaveProperty('source_reason');
  });

  it('ignora o retorno de uma sessão anterior', async () => {
    const { app } = classic();
    const pending = app.saleForm.loadSellers(app, () => app.api('vendas/vendedores'));
    app.applySession('outra-sessao');
    await pending;
    expect(app.saleForm.saleSellers).toEqual([]);
    expect(app.saleForm.seller_token_id).toBe('');
  });
});

describe('balcão do painel moderno', () => {
  it('atribui somente na venda local recebida e limpa o formulário', async () => {
    const app = modern();
    await app.partnerVendasNew();
    app.partnerVendasAdd({ stock_id: 'produto', quantity_on_hand: 2, sale_price: 60 });
    const form = app.partnerVendas.form;
    expect(form.canChooseSeller).toBe(true);
    form.seller_token_id = seller.id;
    form.payment_status = 'receivable';
    expect(form.canChooseSeller).toBe(false);
    await app.partnerVendasSubmit();
    expect(app.partnerApiWrite).not.toHaveBeenCalled();
    form.payment_status = 'received';
    await app.partnerVendasSubmit();
    expect(app.partnerApiWrite).toHaveBeenCalledWith('vendas', 'POST', expect.objectContaining({
      source_tag: 'walkin_balcao', seller_token_id: seller.id,
    }));
    expect(app.partnerVendas.form.seller_token_id).toBe('');
  });

  it('entrega descarta o vendedor, e uma sessão encerrada descarta a lista', async () => {
    const app = modern();
    await app.partnerVendasNew();
    app.partnerVendas.form.seller_token_id = seller.id;
    app.partnerVendasSetFulfillment('delivery');
    expect(app.partnerVendas.form.seller_token_id).toBe('');
    const pending = app.partnerVendasNew();
    app.panelPartnerSlug = 'outra-loja';
    await pending;
    expect(app.partnerVendas.form.sellers).toEqual([]);
  });

  it('preserva a chave e a atribuição ao repetir, sem reaproveitar a sessão em outro login', async () => {
    const app = modern();
    await app.partnerVendasNew();
    app.partnerVendasAdd({ stock_id: 'produto', quantity_on_hand: 2, sale_price: 60 });
    app.partnerVendas.form.seller_token_id = seller.id;
    app.partnerApiWrite.mockRejectedValueOnce(new Error('offline'));
    await app.partnerVendasSubmit();
    const payload = app.partnerApiWrite.mock.calls[0][2];
    expect(payload.seller_token_id).toBe(seller.id);
    expect(app.partnerVendas.form.seller_token_id).toBe(seller.id);
    app.partnerVendasSetFulfillment('pickup');
    expect(app.partnerVendas.form.idempotency_key).toBe(payload.idempotency_key);
    await app.partnerVendasSubmit();
    expect(app.partnerApiWrite.mock.calls[1][2]).toEqual(payload);
    app.partnerVendasClose(true);
    expect(app.partnerVendas.form.sellers).toEqual([]);
  });

  it('oculta escolhas sem permissão e mantém o checkout normal', async () => {
    const app = modern();
    app.partnerApiGet.mockResolvedValueOnce({ ...choices, can_assign: false });
    await app.partnerVendasNew();
    expect(app.partnerVendas.form.canChooseSeller).toBe(false);
    app.partnerVendasAdd({ stock_id: 'produto', quantity_on_hand: 2, sale_price: 60 });
    await app.partnerVendasSubmit();
    expect(app.partnerApiWrite.mock.calls[0][2]).not.toHaveProperty('seller_token_id');
  });
});
