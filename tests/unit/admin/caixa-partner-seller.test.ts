import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { partnerScreen } from './helpers/partner-simple-dom.js';

const seller = { id: '7104825b-ec1e-46e4-a65d-d39eae5a524f', name: 'Ana' };
const roster = { can_assign: true, sellers: [seller] };

function checkout(partner = true) {
  const screen = partnerScreen(partner);
  const { C, node, context } = screen;
  const state: any = { cart: new Map() };
  const ui = { search: node('search'), searchClear: node('clear'), submitError: node('error'),
    typeButtons: [], paymentButtons: [], confirmButton: node('confirm'), reviewContent: node('review') };
  Object.assign(C.elements, { sessionName: node('name'), checkoutReviewModal: node('modal'), customerModal: node('customer') });
  C.elements.sessionName.textContent = 'João';
  if (partner) C.partnerHome.start({ display_name: 'João', role: 'funcionario', operation_role: 'vendedor' });
  C.partnerData.api = vi.fn(async () => roster);
  Object.assign(C.checkoutRuntime, { state, ui, renderCatalog: vi.fn(), renderCart: vi.fn() });
  Object.assign(context.window, { clearTimeout: vi.fn() });
  for (const module of ['catalog', 'session']) {
    runInNewContext(readFileSync('painel/public/caixa-checkout-' + module + '.js', 'utf8'), context);
  }
  C.bindCheckoutSession(C.sessionFingerprint());
  return { ...screen, state, select: node('checkout-seller'), field: node('checkout-seller-field') };
}

describe('Balcão do parceiro · atribuição de vendas', () => {
  it('não solicita equipe da Matriz e exige autorização com lista na loja', async () => {
    const matrix = checkout(false);
    await matrix.C.checkoutSellers.open();
    expect(matrix.C.partnerData.api).not.toHaveBeenCalled();
    expect(matrix.field.hidden).toBe(true);
    const { C, field } = checkout();
    for (const data of [{ ...roster, can_assign: false }, { ...roster, sellers: [] }]) {
      C.partnerData.api.mockResolvedValueOnce(data);
      await C.checkoutSellers.open();
      expect(field.hidden).toBe(true);
    }
  });

  it('mantém o próprio login por padrão e envia só o id ao atribuir', async () => {
    const { C, field, select, state, node } = checkout();
    await C.checkoutSellers.open();
    expect(C.partnerData.api).toHaveBeenCalledWith('vendas/vendedores', { cache: 'no-store' });
    expect(field.hidden).toBe(false); expect(select.value).toBe('');
    expect(C.saleRequestBody(state, { total: 150 })).not.toHaveProperty('seller_token_id');
    select.value = seller.id; await select.fire('change');
    expect(node('partner-home-operator').textContent).toBe('Operador: João');
    expect(C.saleRequestBody(state, { total: 150 })).toMatchObject({
      seller_token_id: seller.id, source_tag: 'walkin_balcao', payment_status: 'received', fulfillment_mode: 'pickup',
    });
    C.checkoutSellers.close();
    expect(node('partner-home-operator').textContent).toBe('Vendedor: João');
    await C.checkoutSellers.open();
    expect(select.value).toBe(seller.id);
    state.pendingAttempt = {}; C.checkoutSellers.sync();
    expect(select.disabled).toBe(true);
    select.value = ''; await select.fire('change');
    expect(state.seller.id).toBe(seller.id);
    C.resetCheckout();
    expect(state.seller).toBeNull(); expect(field.hidden).toBe(true);
    expect(select.children).toHaveLength(0);
  });

  it.each([['funcionario', 'gerente', 'Gerente'], ['owner', 'owner', 'Proprietário']])(
    'preserva o cargo de %s / %s ao atribuir a venda a outra pessoa', async (role, operation_role, title) => {
      const { C, select, state, node } = checkout();
      C.partnerHome.start({ display_name: 'João', role, operation_role });
      const header = node('partner-home-operator');
      await C.checkoutSellers.open();
      expect(header.textContent).toBe(title + ': João');
      select.value = seller.id;
      await select.fire('change');
      expect(header.textContent).toBe(title + ': João');
      expect(C.saleRequestBody(state, { total: 150 })).toMatchObject({ seller_token_id: seller.id });
      C.checkoutSellers.close();
      expect(header.textContent).toBe(title + ': João');
    });

  it('descarta a lista anterior se o login mudar durante a consulta', async () => {
    const { C, field, select, setSession } = checkout();
    const loading = C.checkoutSellers.open();
    setSession('outra-unidade');
    await loading;
    expect(field.hidden).toBe(true); expect(select.children).toHaveLength(0);
  });
});
