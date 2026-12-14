import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const shared = readFileSync('parceiro/public/venda-pendente.js', 'utf8');
const script = readFileSync(new URL('../../../painel/public/caixa-checkout-submit.js', import.meta.url), 'utf8');
function browser(storage = new Map<string, string>()) {
  const field = () => ({ textContent: '', disabled: false, classList: { add: vi.fn(), remove: vi.fn() } });
  const state: any = { cart: new Map([['p1', { product: { product_id: 'p1' }, quantity: 1 }]]),
    payment: 'pix', customerName: 'Cliente Balcão', customerPhone: '', busy: false };
  const ui = { submitError: field(), confirmButton: field() };
  const C: any = { checkoutRuntime: { state, ui, cartTotals: () => ({ valid: true, total: 20 }), renderCart: vi.fn(), submitErrorMessage: () => 'Recusada' },
    keys: { user: 'user' }, scope: () => 'matrix', slug: () => 'main', stored: () => 'operador',
    sessionFingerprint: () => 'same-session', checkoutSessionChanged: () => false,
    saleRequestBody: () => ({ payment_method: state.payment, idempotency_key: state.idempotencyKey, items: [{ product_id: 'p1', quantity: 1 }] }),
    operationPath: (_partner: string, matrix: string) => matrix,
    authenticatedFetch: vi.fn(), json: async (r: any) => r.payload,
    elements: { checkoutReviewModal: field(), receiptModal: field() }, loadCatalog: vi.fn(), loadSales: vi.fn(),
    isPartner: () => false, renderReceipt: vi.fn(), showToast: vi.fn() };
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  };
  C.saleRecoveryScope = 'a'.repeat(64);
  const context = { localStorage, window: { Caixa: C, crypto: { randomUUID: () => 'fixture-key' } },
    sessionStorage: { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
    Map, JSON, encodeURIComponent };
  vm.runInNewContext(shared + '\n' + script, context);
  function partner(scope = 'a'.repeat(64)) {
    C.saleRecoveryScope = scope;
    C.isPartner = () => true;
    C.scope = () => 'partner';
    C.restoreCheckoutAttempt();
  }
  return { C, state, ui, storage, partner };
}

describe('Caixa: confirmação incerta', () => {
  it('conclui o balcão sem buscar o histórico quando o dono liberou só o registro', async () => {
    const { C, state, partner } = browser();
    partner();
    Object.assign(C, { state: {}, isPartner: () => true, canModule: (key: string) => key === 'vendas',
      partnerHome: { currentTab: () => 'partner-cash', open: vi.fn() },
      bindCheckoutSession: vi.fn(), checkoutSellers: { open: vi.fn() } });
    C.authenticatedFetch.mockResolvedValue({ ok: true, payload: { order_id: 'saved-order' } });
    await C.confirmCheckoutSale();
    expect(state.cart.size).toBe(0);
    expect(C.loadCatalog).toHaveBeenCalledOnce();
    expect(C.partnerHome.open).not.toHaveBeenCalled();
    expect(C.loadSales).not.toHaveBeenCalled();
    expect(C.showToast).toHaveBeenCalledWith(expect.stringContaining('Venda registrada'));
  });
  it('preserva tentativa antes do envio e recupera após reload sem novo POST', async () => {
    const first = browser();
    first.C.authenticatedFetch.mockImplementation(async () => {
      expect(first.storage.size).toBe(1);
      throw new TypeError('Failed to fetch');
    });
    await first.C.confirmCheckoutSale();
    expect(first.state.pendingAttempt.body.idempotency_key).toBe('caixa-fixture-key');
    expect(first.ui.submitError.textContent).toContain('Verificar venda');
    const reloaded = browser(first.storage);
    reloaded.C.restoreCheckoutAttempt();
    reloaded.C.authenticatedFetch.mockResolvedValue({ ok: true, payload: { found: true, order_id: 'saved-order' } });
    await reloaded.C.confirmCheckoutSale();
    expect(reloaded.C.authenticatedFetch).toHaveBeenCalledTimes(1);
    expect(reloaded.C.authenticatedFetch.mock.calls[0][0]).toContain('/por-chave/caixa-fixture-key');
    expect(reloaded.state.cart.size).toBe(0);
    expect(first.storage.size).toBe(0);
  });

  it('parceiro guarda apenas a chave e não reenvia após recarga sem carrinho', async () => {
    const first = browser();
    first.partner();
    first.state.customerName = 'Cliente de teste';
    first.state.customerPhone = '21999999999';
    first.C.authenticatedFetch.mockRejectedValueOnce(new Error('offline'));
    await first.C.confirmCheckoutSale();
    expect([...first.storage.entries()]).toEqual([['2w_sale_v1:' + 'a'.repeat(64), 'caixa-fixture-key']]);
    const other = browser(first.storage);
    other.partner('b'.repeat(64));
    expect(other.state.pendingAttempt).toBeUndefined();
    const next = browser(first.storage);
    next.state.cart.clear();
    next.partner();
    expect(next.state.pendingAttempt.lookupOnly).toBe(true);
    for (const payload of [{}, { found: true }, { found: 'false' }, { found: false, order_id: 'duplicada' }]) {
      next.C.authenticatedFetch.mockResolvedValueOnce({ ok: true, payload });
      await next.C.confirmCheckoutSale();
      expect(next.state.recovery.missing).toBe(false);
    }
    next.C.authenticatedFetch.mockResolvedValueOnce({ ok: true, payload: { found: false } });
    await next.C.confirmCheckoutSale();
    expect(next.state.recovery.missing).toBe(true);
    expect(first.storage.size).toBe(1);
    next.C.authenticatedFetch.mockResolvedValueOnce({ ok: true, payload: { found: true, order_id: 'pedido' } });
    await next.C.confirmCheckoutSale();
    expect(next.C.authenticatedFetch).toHaveBeenCalledTimes(6);
    expect(next.C.authenticatedFetch.mock.calls.every(([url]: string[]) => url.includes('/por-chave/'))).toBe(true);
    expect(first.storage.size).toBe(0);
  });

  it('o parceiro não envia se a chave não puder ser guardada ou a loja não identificar o operador', async () => {
    const s = browser();
    s.storage.set = () => { throw new Error('sem espaço'); };
    s.partner();
    await s.C.confirmCheckoutSale();
    expect(s.C.authenticatedFetch).not.toHaveBeenCalled();
    expect(s.ui.submitError.textContent).toContain('não foi enviada');
    const blocked = browser();
    blocked.partner('sem-escopo');
    await blocked.C.confirmCheckoutSale();
    expect(blocked.state.recoveryBlocked).toBe(true);
    expect(blocked.C.authenticatedFetch).not.toHaveBeenCalled();
  });

  it('descarta dados antigos na conversão e não apaga a venda de outra sessão', async () => {
    const s = browser();
    s.storage.set('2w_checkout_attempt:["partner","main","operador"]', JSON.stringify({
      body: { idempotency_key: 'caixa-legado-1234', customer_phone: '21999999999' }, cart: [],
    }));
    s.partner();
    expect([...s.storage.values()]).toEqual(['caixa-legado-1234']);
    s.C.authenticatedFetch.mockImplementationOnce(async () => {
      s.C.sessionFingerprint = () => 'outro-login';
      return { ok: true, payload: { found: true, order_id: 'pedido' } };
    });
    await s.C.confirmCheckoutSale();
    expect([...s.storage.values()]).toEqual(['caixa-legado-1234']);
    expect(s.C.loadCatalog).not.toHaveBeenCalled();
  });

  it('repete corpo e chave congelados quando a consulta não encontrou a venda', async () => {
    const b = browser();
    b.C.authenticatedFetch.mockResolvedValueOnce({ ok: false, status: 500, payload: { error: 'internal_error' } });
    await b.C.confirmCheckoutSale();
    const original = b.C.authenticatedFetch.mock.calls[0][1].body;
    b.state.payment = 'dinheiro'; // mesmo mutação fora da UI não muda o payload congelado
    b.C.authenticatedFetch.mockResolvedValueOnce({ ok: true, payload: { found: false } })
      .mockResolvedValueOnce({ ok: true, payload: { order_id: 'new-order' } });
    await b.C.confirmCheckoutSale();
    expect(b.C.authenticatedFetch.mock.calls[2][1].body).toBe(original);
  });

  it('não envia quando não consegue preservar a tentativa', async () => {
    const storage = new Map();
    storage.set = () => { throw new Error('quota'); };
    const b = browser(storage);
    await b.C.confirmCheckoutSale();
    expect(b.C.authenticatedFetch).not.toHaveBeenCalled();
    expect(b.ui.submitError.textContent).toContain('não foi enviada');
  });

  it('resposta sem confirmação e conflito mantêm a recuperação obrigatória', async () => {
    for (const response of [{ ok: true, payload: {} },
      { ok: false, status: 409, payload: { error: 'partner_sale_conflict' } },
      { ok: false, status: 409, payload: { error: 'partner_sale_seller_immutable' } },
      { ok: false, status: 409, payload: { error: 'walkin_idempotency_conflict' } }]) {
      const b = browser();
      b.C.authenticatedFetch.mockResolvedValue(response);
      await b.C.confirmCheckoutSale();
      expect(b.state.pendingAttempt).toBeTruthy();
      expect(b.storage.size).toBe(1);
    }
  });
  it.each([[403, 'partner_sale_price_forbidden'], [409, 'partner_sale_price_changed'],
    [409, 'partner_sale_price_missing']] as const)('libera o carrinho após consulta negativa e recusa %i %s', async (status, error) => {
    const { C, state, storage, partner } = browser();
    partner();
    C.authenticatedFetch.mockRejectedValueOnce(new TypeError('offline'));
    await C.confirmCheckoutSale();
    expect(storage.size).toBe(1);
    const body = C.authenticatedFetch.mock.calls[0][1].body;
    C.authenticatedFetch.mockResolvedValueOnce({ ok: true, payload: { found: false } })
      .mockResolvedValueOnce({ ok: false, status, payload: { error } });
    await C.confirmCheckoutSale();
    expect(C.authenticatedFetch.mock.calls[2][1].body).toBe(body);
    expect(state.pendingAttempt).toBeNull();
    expect(storage.size).toBe(0);
    expect(state.cart.size).toBe(1);
    expect(C.loadCatalog).toHaveBeenCalledOnce();
  });
  it('só libera para rever o vendedor após consulta sem pedido e recusa explícita da loja', async () => {
    const { C, state, storage, partner } = browser();
    partner();
    C.checkoutSellers = { open: vi.fn() };
    state.seller = { id: 'vendedor', name: 'Ana' };
    C.saleRequestBody = () => ({ seller_token_id: state.seller.id, idempotency_key: state.idempotencyKey });
    C.authenticatedFetch.mockRejectedValueOnce(new TypeError('offline'));
    await C.confirmCheckoutSale();
    expect(state.pendingAttempt.body.seller_token_id).toBe('vendedor');
    expect(state.pendingAttempt.sellerName).toBe('Ana');
    C.authenticatedFetch.mockResolvedValueOnce({ ok: true, payload: { found: false } })
      .mockResolvedValueOnce({ ok: false, status: 400, payload: { error: 'partner_sale_seller_ineligible' } });
    await C.confirmCheckoutSale();
    expect(C.checkoutSellers.open).toHaveBeenCalledTimes(1);
    expect(state.seller).toBeNull(); expect(state.pendingAttempt).toBeNull();
    expect(state.cart.size).toBe(1); expect(storage.size).toBe(0);
  });
});
