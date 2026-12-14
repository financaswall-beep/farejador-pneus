import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const customer = { id: 'cliente', name: 'Ana Teste', phone: '+5521999990000', address: 'Rua de Exemplo, 12', cpf: '00000000000' };
const tire = { id: 'pneu', status: 'pending', expires_at: new Date(Date.now() + 60_000).toISOString(), photo_count: 0 };
const queue = { rows: [
  { code: 'ABCD1234', fulfillment_mode: 'delivery', status: 'pending', items: [{ tire_size: '80/100-14' }] },
  { code: 'F0123456', fulfillment_mode: 'pickup', status: 'retrieved', items: [] },
] };

function component(name: string) {
  const ask = vi.fn(() => true);
  const revoke = vi.fn();
  const prepare = vi.fn(async () => ({ width: 10, height: 10, close() {} }));
  const image = { size: 150 };
  const shell: any = {
    window: { confirm: ask, FarejadorSaleRecovery: { submitPanel: (_app: any, payload: () => any) => payload() } },
    URL: { revokeObjectURL: revoke, createObjectURL: () => 'blob:preview' },
    document: { createElement: () => ({ getContext: () => ({ drawImage() {} }),
      toBlob: (callback: (photo: typeof image) => void) => callback(image) }) },
    createImageBitmap: prepare, crypto: { randomUUID: () => 'idempotency-test' },
    setInterval: () => 1, clearInterval: vi.fn(), lucide: { createIcons() {} },
  };
  const file = ({ Customers: 'clientes', Orders: 'pedidos', Alerts: 'avisos' } as Record<string, string>)[name];
  for (const source of ['painel/public/customer-fields.js', 'painel/public/app.partner-vendas.js',
    'parceiro/public/' + file + '-loja.js']) runInNewContext(readFileSync(source, 'utf8'), shell, { filename: source });
  const app: any = {
    ...shell.window.PAINEL_MODULES.partnerVendas(), adminAuthenticated: true, panelPartnerSlug: 'loja',
    panelWorkplace: { slug: 'loja' }, hasPanelModule: () => false, panelPageEnabled: (key: string) => key === file + '-loja',
    menuBadges: {}, partnerApiWrite: vi.fn(), partnerApiFetch: vi.fn(), $nextTick: (fn: () => void) => fn(),
    $refs: { customerDialog: { showModal() {}, close() {} }, customerName: { focus() {} } },
    partnerApiGet: vi.fn(async (path: string) => path === 'clientes' ? { rows: [customer] }
      : path === 'photo-requests' ? { photo_requests: [tire] } : queue),
  };
  Object.defineProperties(app, Object.getOwnPropertyDescriptors(shell.window['partnerStore' + name]()));
  return { app, ask, revoke, image };
}

describe('tarefas autorizadas na loja atual', () => {
  it.each(['Customers', 'Alerts', 'Orders'])('não carrega %s sem permissão e descarta a resposta após troca', async name => {
    const { app } = component(name);
    const allow = app.panelPageEnabled;
    app.panelPageEnabled = () => false;
    await app.init();
    expect(app.partnerApiGet).not.toHaveBeenCalled();
    app.panelPageEnabled = allow;
    const pending = app.init();
    app.panelWorkplace = { slug: 'outra' };
    app.panelPartnerSlug = 'outra';
    await pending;
    expect(app.customers || app.photoQueue || app.queue).toEqual([]);
    app.destroy();
  });

  it('edita a ficha sem apagar CPF nem endereço antigo, valida DDD e exige confirmação para excluir', async () => {
    const { app, ask } = component('Customers');
    await app.init();
    app.editStoreCustomer(customer);
    expect(app.panelWorkplace.editingCustomer).toBe(true);
    app.customerDraft.phone = '(00) 1234';
    await app.saveStoreCustomer();
    expect(app.partnerApiWrite).not.toHaveBeenCalled();
    app.customerDraft.phone = '(21) 99999-0000';
    await app.saveStoreCustomer();
    expect(app.partnerApiWrite).toHaveBeenCalledWith('clientes/cliente', 'PUT', expect.objectContaining({
      phone: customer.phone, cpf: customer.cpf, address: customer.address,
    }));
    expect(app.panelWorkplace.editingCustomer).toBe(false);
    app.editStoreCustomer(customer);
    ask.mockReturnValueOnce(false);
    await app.saveStoreCustomer(true);
    expect(app.partnerApiWrite).toHaveBeenCalledTimes(1);
    await app.saveStoreCustomer(true);
    expect(app.partnerApiWrite).toHaveBeenLastCalledWith('clientes/cliente', 'DELETE', {});
  });

  it('evita alterar cadastro existente ao criar por telefone e protege o duplo clique', async () => {
    const { app } = component('Customers');
    await app.init();
    app.editStoreCustomer();
    app.customerDraft.name = 'Bruno Teste';
    app.customerDraft.phone = customer.phone;
    app.partnerApiFetch.mockResolvedValueOnce({ json: async () => ({ rows: [customer] }) });
    await app.saveStoreCustomer();
    expect(app.partnerApiWrite).not.toHaveBeenCalled();
    expect(app.customerFormError).toMatch(/Já existe/);
    app.customerDraft.phone = '';
    await Promise.all([app.saveStoreCustomer(), app.saveStoreCustomer()]);
    expect(app.partnerApiWrite).toHaveBeenCalledExactlyOnceWith('clientes', 'POST',
      expect.objectContaining({ name: 'Bruno Teste', idempotency_key: 'idempotency-test' }));
  });

  it('só preenche a venda com cliente da lista autenticada e permissão para vender', async () => {
    const { app } = component('Customers');
    await app.init();
    app.saleForCustomer(customer);
    expect(app.partnerVendas.form.open).toBe(false);
    app.hasPanelModule = () => true;
    app.saleForCustomer({ ...customer, id: 'externo' });
    expect(app.partnerVendas.form.open).toBe(false);
    app.saleForCustomer(customer);
    expect(app.partnerVendas.form).toMatchObject({ open: true, customer_name: customer.name,
      delivery_address: customer.address, customerLink: { slug: 'loja', id: 'cliente' } });
    expect(app.partnerApiWrite).not.toHaveBeenCalled();
    expect(await app.partnerVendasSubmit()).toMatchObject({ customer_id: 'cliente' });
    app.panelPartnerSlug = 'outra';
    expect(app.partnerVendasValidation()).toMatch(/Desvincule/);
    app.panelPartnerSlug = 'loja';
    app.partnerVendas.form.customer_name = 'Outra pessoa';
    expect(app.partnerVendasValidation()).toMatch(/Desvincule/);
  });

  it('filtra pedidos com consulta própria e reaproveita o balcão só com vendas', async () => {
    const { app } = component('Orders');
    await app.init();
    expect(app.partnerApiGet).toHaveBeenCalledExactlyOnceWith('pedidos?page=1&limit=100');
    app.orderView = 'open';
    app.orderQuery = '80/100';
    expect(app.orderMatches).toEqual([queue.rows[0]]);
    app.orderView = 'done';
    app.orderQuery = '';
    expect(app.orderMatches).toEqual([queue.rows[1]]);
    app.createDelivery();
    expect(app.partnerVendas.form.open).toBe(false);
    app.hasPanelModule = (key: string) => key === 'vendas';
    app.createDelivery();
    expect(app.partnerVendas.form).toMatchObject({ open: true, fulfillment_mode: 'delivery', payment_status: 'receivable' });
    expect(app.partnerApiWrite).not.toHaveBeenCalled();
  });

  it('limita a três fotos e encaminha uma só vez após revisão', async () => {
    const { app, image, revoke } = component('Alerts');
    await app.init();
    expect(app.partnerApiGet).toHaveBeenCalledExactlyOnceWith('photo-requests');
    expect(app.menuBadges['avisos-loja']).toBe(1);
    expect(app.acceptsPhoto({ ...tire, status: 'answered', photo_count: 3 })).toBe(false);
    expect(app.acceptsPhoto({ ...tire, status: 'cancelled' })).toBe(false);
    expect(app.acceptsPhoto({ ...tire, status: 'expired' })).toBe(true);
    expect(app.acceptsPhoto({ ...tire, status: 'expired_after_answer' })).toBe(false);
    await app.choosePhoto(tire, { files: [{}] });
    expect(app.previewId).toBe(tire.id);
    expect(app.partnerApiFetch).not.toHaveBeenCalled();
    expect(app.panelWorkplace.preparingPhoto).toBe(true);
    app.partnerApiFetch.mockResolvedValueOnce({ json: async () => ({ attached: true }) });
    await Promise.all([app.sendPhoto(tire), app.sendPhoto(tire)]);
    expect(app.partnerApiFetch).toHaveBeenCalledExactlyOnceWith('photo-requests/pneu/photo', {
      method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: image,
    });
    expect(revoke).toHaveBeenCalledWith('blob:preview');
    expect(app.panelWorkplace.preparingPhoto).toBe(false);
    app.destroy();
    expect(app.menuBadges['avisos-loja']).toBeNull();
  });

  it('recusa imagem fora da unidade e não guarda a prévia ao sair', async () => {
    const { app, revoke } = component('Alerts');
    await app.init();
    await app.choosePhoto(tire, { files: [{}] });
    app.panelWorkplace = { slug: 'outra' };
    await app.sendPhoto(tire);
    expect(app.partnerApiFetch).not.toHaveBeenCalled();
    app.destroy();
    expect(revoke).toHaveBeenCalledWith('blob:preview');
    expect(app.photoQueue).toEqual([]);
  });
});
