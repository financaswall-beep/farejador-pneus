import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const source = (file: string) => readFileSync(file, 'utf8');
const unit = { slug: 'meier', role: 'owner', unit_name: 'Méier', permissions: { vendas: true }, modern_panel_enabled: true };
const token = 'ps_' + 'f'.repeat(64);
const key = 'farejador_partner_token_meier';

function panel() {
  const data = new Map([[key, token], ['farejador_unit_access', 'unidades'], ['farejador_unified_entry', 'entrada']]);
  const storage = { getItem: (k: string) => data.get(k) ?? null, removeItem: (k: string) => data.delete(k) };
  const units = { mount: vi.fn(), unmount: vi.fn() };
  const sandbox: Record<string, any> = {
    window: { FarejadorUnits: units },
    document: { getElementById: (id: string) => id },
    location: { replace: vi.fn() },
    sessionStorage: storage, localStorage: storage, fetch: vi.fn(),
  };
  for (const file of ['painel/public/app.api.js', 'painel/public/app.partner-api.js', 'parceiro/public/app.auth.js', 'parceiro/public/venda-pendente.js']) {
    runInNewContext(source(file), sandbox);
  }
  const modules = sandbox.window.PAINEL_MODULES;
  const state: any = {
    ...modules.api(), ...modules.partnerApi(), panelPageEnabled: () => true,
    isPartnerPanel() { return this.panelScope === 'partner'; },
  };
  return { state, units, data, fetch: sandbox.fetch, classic: sandbox.window.PARCEIRO_MODULES.auth };
}

describe('seletor nas barras superiores dos painéis', () => {
  it('usa a sessão da Matriz, sem token do parceiro, e protege uma venda aberta', async () => {
    const { state, fetch, units, data } = panel();
    fetch.mockResolvedValue({ ok: true, json: async () => ({ user: { auth_type: 'session' }, modules: [] }) });
    await state.ensureCredentials();
    const selector = units.mount.mock.calls[0]![0];
    expect(selector).toMatchObject({ id: 'matrix', channel: 'panel', anchor: 'matrix-unit-anchor' });
    expect(selector).not.toHaveProperty('token');
    expect(selector.canSwitch()).toBe(true);
    state.saleModalOpen = true;
    expect(selector.canSwitch()).toMatch(/venda/);
    await state.logoutAdmin();
    expect(units.unmount).toHaveBeenCalled();
    expect(data.has('farejador_unified_entry')).toBe(false);
    expect(data.has('farejador_unit_access')).toBe(false);
  });

  it('não oferece troca na sessão emergencial da Matriz', async () => {
    const { state, fetch, units } = panel();
    fetch.mockResolvedValue({ ok: true, json: async () => ({ user: { auth_type: 'emergency' } }) });
    await state.ensureCredentials();
    expect(units.mount).not.toHaveBeenCalled();
  });

  it('usa a unidade validada em /me e impede a troca até o fim do envio no painel moderno', async () => {
    const { state, fetch, units, data } = panel();
    fetch.mockResolvedValueOnce({ ok: true, json: async () => unit });
    await state.ensurePartnerPanelCredentials({ id: 'partner:outra', slug: unit.slug });
    const selector = units.mount.mock.calls[0]![0];
    expect(selector).toMatchObject({ id: 'partner:meier', channel: 'panel', token, anchor: 'panel-unit-anchor' });
    state.partnerVendas = { form: { open: true } };
    expect(selector.canSwitch()).toMatch(/venda/);
    state.partnerVendas.form.open = false;
    fetch.mockResolvedValueOnce({ ok: true, json: async () => ({}) });
    const save = state.partnerApiWrite('vendas', 'POST', {});
    expect(selector.canSwitch()).toMatch(/envio/);
    await save;
    expect(selector.canSwitch()).toBe(true);
    expect(data.get(key)).toBe(token);
    selector.clear();
    expect(data.has(key)).toBe(false);
    expect(state.adminAuthenticated).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('uma tentativa nesta loja impede a troca após recarga, uma de outra loja não', async () => {
    const { state, fetch, units, data } = panel();
    const scope = 'a'.repeat(64);
    state.partnerVendas = { form: {} };
    data.set('2w_sale_v1:' + 'b'.repeat(64), 'caixa-outra-unidade');
    fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ ...unit, sale_recovery_scope: scope }) });
    await state.ensurePartnerPanelCredentials({ slug: unit.slug });
    const selector = units.mount.mock.calls[0]![0];
    expect(selector.canSwitch()).toBe(true);
    data.set('2w_sale_v1:' + scope, 'caixa-minha-unidade');
    expect(selector.canSwitch()).toMatch(/venda pendente/);
    expect(data.get(key)).toBe(token);
  });

  it('no clássico protege carrinhos e rascunhos e limpa somente após confirmação', () => {
    const { classic, units, data } = panel();
    const app = {
      slug: unit.slug, apiToken: token, tokenKey: key, saleForm: { resetAttribution: vi.fn() },
      stopPhotoGlobal: vi.fn(), chatDraft: '', photoSending: {}, posCart: [1], orderCart: [1], chatOrderCart: [],
    };
    classic.mountUnits(app, () => false);
    const selector = units.mount.mock.calls[0]![0];
    expect(selector).toMatchObject({ id: 'partner:meier', channel: 'panel', token, anchor: 'classic-unit-anchor' });
    expect(selector.canSwitch()).toMatch(/venda/);
    app.posCart = [];
    expect(selector.canSwitch()).toMatch(/pedido/);
    app.orderCart = [];
    expect(selector.canSwitch()).toBe(true);
    expect(data.get(key)).toBe(token);
    selector.clear();
    expect(data.has(key)).toBe(false);
    expect(app.saleForm.resetAttribution).toHaveBeenCalledWith(app);
  });
});
