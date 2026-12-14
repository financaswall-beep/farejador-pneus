import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const scripts = ['caixa-core.js', 'caixa-profile.js', 'caixa.js']
  .map(name => readFileSync('painel/public/' + name, 'utf8'));
const entryKey = 'farejador_unified_entry';
const accessKey = 'farejador_unit_access';

type Switcher = { id: string; anchor: Element; channel: string; token: string; canSwitch(): string | true; clear(next?: { store_name: string }): void };
class Element {
  listeners: Record<string, () => void> = {};
  classList = { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() };
  checked = true;
  dataset = {};
  querySelector = vi.fn(() => null as Element | null);
  addEventListener(name: string, fn: () => void) { this.listeners[name] = fn; }
  setAttribute() {}
  focus() {}
  reset() {}
}

function storage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
}

async function boot(partner = true, unified = true) {
  const elements = new Map<string, Element>();
  const byId = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id)!;
  };
  const document = { getElementById: byId, addEventListener: vi.fn(), querySelector: byId, querySelectorAll: () => [] };
  const sessionStorage = storage();
  const localStorage = storage();
  const token = (partner ? 'ps_' : 'cs_') + 'a'.repeat(64);
  const payload = {
    scope: partner ? 'partner' : 'matrix', username: 'ana', session_token: token, role: 'owner',
    channel: 'operation', mode: 'direct', workplace_id: partner ? 'partner:meier' : 'matrix',
    modules: { vendas: true }, expires_at: new Date(Date.now() + 100_000).toISOString(),
    ...(partner ? { slug: 'meier', permissions: { vendas: true } } : {}),
  };
  if (unified) {
    sessionStorage.setItem(entryKey, '1');
    sessionStorage.setItem(accessKey, 'troca-ativa');
    sessionStorage.setItem('farejador_operation_entry', JSON.stringify(payload));
  } else {
    localStorage.setItem('2w_caixa_token', token);
    localStorage.setItem('2w_caixa_escopo', 'matrix');
  }
  const sale = { cart: new Map(), busy: false, pendingAttempt: null as null | object, recoveryBlocked: false };
  const Caixa = {
    initialOperationTab: () => 'profile', showTab: vi.fn(), checkoutRuntime: { state: sale },
    partnerBuy: { state: { cart: new Map() } },
    unitTransition: { show: vi.fn(), finish: vi.fn() },
    partnerHome: { start: vi.fn(), reset: vi.fn(), busy: vi.fn(() => false) },
    stopPhotoNotifications: vi.fn(), stopSystemNotifications: vi.fn(),
  };
  const api = { mount: vi.fn<(options: Switcher) => void>(), unmount: vi.fn() };
  const window = { Caixa, FarejadorUnits: api, location: { replace: vi.fn() }, addEventListener: vi.fn() };
  const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => payload }));
  for (const script of scripts) runInNewContext(script, { window, document, sessionStorage, localStorage, fetch });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(api.mount).toHaveBeenCalledOnce();
  const menu = api.mount.mock.calls[0]![0];
  return { api, byId, menu, sale, Caixa, sessionStorage, token, fetch, replace: window.location.replace };
}

describe('Troca de unidade dentro da Operação', () => {
  it.each([true, false])('usa o nome e a sessão da unidade autenticada (parceiro: %s)', async partner => {
    const { menu, byId, token, api, sessionStorage, fetch, Caixa } = await boot(partner);
    expect(menu.id).toBe(partner ? 'partner:meier' : 'matrix');
    expect(menu.anchor).toBe(byId(partner ? 'partner-home-store' : 'operation-unit-label'));
    expect(menu.channel).toBe('operation');
    expect(menu.token).toBe(token);
    expect(menu.canSwitch()).toBe(true);
    expect(sessionStorage.getItem(accessKey)).toBe('troca-ativa');
    api.unmount.mockClear();
    menu.clear();
    expect(Caixa.unitTransition.show).toHaveBeenCalledOnce();
    expect(api.unmount).toHaveBeenCalledOnce();
    expect(Caixa.stopPhotoNotifications).toHaveBeenCalledOnce();
    expect(Caixa.stopSystemNotifications).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem('2w_caixa_token')).toBeNull();
    expect(sessionStorage.getItem(accessKey)).toBe('troca-ativa');
    expect(sessionStorage.getItem(entryKey)).toBe('1');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('cobre a tela com o nome do destino confirmado antes de desmontar a loja anterior', async () => {
    const { api, menu, Caixa, sessionStorage } = await boot();
    const { show } = Caixa.unitTransition;
    api.unmount.mockClear();
    Caixa.partnerHome.reset.mockClear();
    expect(menu.canSwitch()).toBe(true);
    expect(show).not.toHaveBeenCalled();
    menu.clear({ store_name: 'Tijuca' });
    expect(show).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledWith('Tijuca');
    expect(show).toHaveBeenCalledBefore(api.unmount);
    expect(show).toHaveBeenCalledBefore(Caixa.partnerHome.reset);
    expect(sessionStorage.getItem('2w_caixa_token')).toBeNull();
  });

  it('protege o rascunho, o envio e a conferência de uma venda sem apagar a sessão', async () => {
    const { menu, sale, sessionStorage, token } = await boot();
    sale.cart.set('pneu', 1);
    expect(menu.canSwitch()).toMatch(/carrinho/);
    sale.busy = true;
    expect(menu.canSwitch()).toMatch(/confirmação/);
    sale.busy = false;
    sale.pendingAttempt = {};
    expect(menu.canSwitch()).toMatch(/conferência/);
    sale.cart.clear();
    sale.pendingAttempt = null;
    sale.recoveryBlocked = true;
    expect(menu.canSwitch()).toMatch(/conferência/);
    sale.recoveryBlocked = false;
    Object.assign(sale, { recovery: { refresh: () => true } });
    expect(menu.canSwitch()).toMatch(/conferência/);
    expect(sessionStorage.getItem('2w_caixa_token')).toBe(token);
  });

  it('barra gravação, pedido no carrinho e janela aberta', async () => {
    const { menu, Caixa, byId } = await boot();
    Caixa.partnerHome.busy.mockReturnValueOnce(true);
    expect(menu.canSwitch()).toMatch(/Aguarde/);
    Caixa.partnerBuy.state.cart.set('item', 1);
    expect(menu.canSwitch()).toMatch(/compras/);
    Caixa.partnerBuy.state.cart.clear();
    byId('.caixa-app').querySelector.mockReturnValueOnce(new Element());
    expect(menu.canSwitch()).toMatch(/janela/);
    expect(menu.canSwitch()).toBe(true);
  });

  it('não limpa a nova conta se o menu anterior ficou aberto', async () => {
    const { menu, sessionStorage, Caixa } = await boot();
    sessionStorage.setItem('2w_caixa_token', 'nova-sessao');
    expect(menu.canSwitch()).toMatch(/conta mudou/);
    menu.clear({ store_name: 'Tijuca' });
    expect(Caixa.unitTransition.show).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('2w_caixa_token')).toBe('nova-sessao');
  });

  it.each([true, false])('remove a autorização e sempre volta ao login comum no logout (%s)', async unified => {
    const { sessionStorage, byId, replace, Caixa, fetch } = await boot(false, unified);
    byId('caixa-logout').listeners.click!();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(fetch).toHaveBeenCalledWith('/api/caixa/logout', expect.objectContaining({ method: 'POST' }));
    expect(sessionStorage.getItem(accessKey)).toBeNull();
    expect(sessionStorage.getItem(entryKey)).toBeNull();
    expect(sessionStorage.getItem('2w_caixa_token')).toBeNull();
    expect(replace).toHaveBeenCalledWith('/login');
    expect(Caixa.unitTransition.show).toHaveBeenCalledBefore(replace);
  });
});
