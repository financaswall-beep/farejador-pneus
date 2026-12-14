import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function setup() {
  const sandbox: Record<string, any> = { window: { confirm: vi.fn().mockReturnValue(true) } };
  for (const file of ['painel/public/app.municipios.js', 'parceiro/public/configuracao-loja.js']) {
    runInNewContext(readFileSync(file, 'utf8'), sandbox, { filename: file });
  }
  const store: any = {
    loja: {
      display_name: 'Loja Méier', address_street: 'Rua Exemplo', address_number: '42',
      address_neighborhood: 'Méier', address_city: 'Rio de Janeiro', address_complement: 'Loja 3',
      cep: '20780-000', opening_hours_text: 'Antigo', maps_url: 'https://maps.example/loja',
      address_confirmed_at: null, faz_entrega: true, tem_retirada: true, delivery_radius_km: 12.5,
      latitude: -22.916, longitude: -43.221,
    },
    permissions: { vendas: true },
    coverage: [
      { municipio: 'rio de janeiro', city_wide: false, neighborhoods: ['meier', 'tijuca'] },
      { municipio: 'niteroi', city_wide: true, neighborhoods: [] },
    ],
  };
  const schedule: any = { schema_ready: true, hours: null, legacy_text: 'Antigo', status: { text: 'Sem horário semanal.' } };
  const get = vi.fn(async (part: string) => structuredClone(part === 'configuracoes' ? store : schedule));
  const write = vi.fn(async (part: string, method: string, body: any) => {
    expect(method).toBe('PUT');
    if (part === 'configuracoes/horarios') {
      schedule.hours = structuredClone(body.hours);
      schedule.legacy_text = store.loja.opening_hours_text = 'Gerado pelo servidor';
      return schedule;
    }
    if (part === 'configuracoes/loja') Object.assign(store.loja, body, { address_confirmed_at: '2026-12-14' });
    if (part === 'configuracoes/atendimento') Object.assign(store.loja, body);
    if (part === 'configuracoes/cobertura') {
      store.coverage = body.municipios.map((name: string) => {
        const municipio = app.municipalityKey(name);
        return store.coverage.find((row: any) => row.municipio === municipio) || { municipio, city_wide: true, neighborhoods: [] };
      });
    }
    return { updated: true };
  });
  const dialog = { open: false, showModal: vi.fn(), close: vi.fn() };
  const app: any = {
    ...sandbox.window.PAINEL_MODULES.municipios(), ...sandbox.window.partnerStoreSettings(),
    $refs: { shopDialog: dialog }, panelPartnerSlug: 'loja', panelPartnerToken: 'token',
    adminAuthenticated: true, currentPage: 'resumo', panelWorkplace: { role: 'owner' },
    isPartnerPanel: () => true, partnerApiGet: get, partnerApiWrite: write,
    networkMunicipalities: ['Rio de Janeiro', 'Niterói', 'São Gonçalo'],
  };
  return { app, store, get, write, schedule, dialog, state: app.shop };
}

describe('Configurações do painel moderno da unidade', () => {
  it('não consulta nem altera com perfil de gerente ou na Matriz', async () => {
    const { app, get, write, dialog } = setup();
    app.panelWorkplace.role = 'funcionario';
    await app.shopShow();
    await app.shopSave();
    app.panelWorkplace.role = 'owner';
    app.isPartnerPanel = () => false;
    await app.shopShow();
    await app.shopSave();
    expect(get).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(dialog.showModal).not.toHaveBeenCalled();
  });

  it('valida o endereço e confirma mantendo a referência, o mapa, o CEP e os horários mais recentes', async () => {
    const { app, write, store, state } = setup();
    await app.shopShow();
    state.address.address_number = ' ';
    await app.shopSave();
    expect(write).not.toHaveBeenCalled();
    state.address.address_number = '42A';
    store.loja.opening_hours_text = 'Atualizado pelo app';
    await app.shopSave();
    expect(write).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith('configuracoes/loja', 'PUT', {
      display_name: 'Loja Méier', address_street: 'Rua Exemplo', address_number: '42A', address_neighborhood: 'Méier',
      address_city: 'Rio de Janeiro', address_complement: 'Loja 3', cep: '20780-000',
      maps_url: 'https://maps.example/loja',
    });
    expect(state.notice).toMatch(/salvas/);
  });

  it('não substitui por vazio quando a leitura do endereço é incompleta', async () => {
    const { app, store, write, state } = setup();
    delete store.loja.maps_url;
    await app.shopShow();
    await app.shopSave();
    expect(state.ready).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it('preserva bairros existentes, evita duplicatas e não altera o endereço ou o atendimento', async () => {
    const { app, write, state, store } = setup();
    await app.shopShow();
    app.shopTab('cobertura');
    app.shopRemoveCity('Rio de Janeiro');
    app.shopRemoveCity('Niterói');
    state.choice = 'São Gonçalo';
    app.shopAddCity();
    app.shopAddCity();
    await app.shopSave();
    expect(write).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith('configuracoes/cobertura', 'PUT', {
      municipios: ['Rio de Janeiro', 'São Gonçalo'],
      expected_coverage: [
        { municipio: 'niteroi', city_wide: true, neighborhoods: [] },
        { municipio: 'rio de janeiro', city_wide: false, neighborhoods: ['meier', 'tijuca'] },
      ],
    });
    expect(store.coverage[0].neighborhoods).toEqual(['meier', 'tijuca']);
    expect(state.notice).toMatch(/salvas/);
    state.cities = ['São Gonçalo'];
    await app.shopSave();
    expect(write).toHaveBeenCalledOnce();
  });

  it('não repete a escrita nem anuncia sucesso se os bairros mudarem durante o envio', async () => {
    const { app, state, write } = setup();
    await app.shopShow();
    app.shopTab('cobertura');
    app.shopRemoveCity('Niterói');
    write.mockRejectedValueOnce({ status: 409, code: 'coverage_changed' });
    await app.shopSave();
    expect(write).toHaveBeenCalledOnce();
    expect(state.notice).toBe('');
    expect(state.error).toContain('outra sessão');
    expect(state.error).toContain('bairros');
  });

  it.each(['cidade desconhecida', 'Rio de Janeiro'])('protege bairros antigos sob uma chave incompatível (%s)', async value => {
    const { app, state, store, write } = setup();
    store.coverage[0].municipio = value;
    await app.shopShow();
    app.shopTab('cobertura');
    expect(state.unavailable).toBe(true);
    await app.shopSave();
    expect(write).not.toHaveBeenCalled();
  });

  it('não aceita coordenadas pela metade, raio inválido ou nenhuma modalidade', async () => {
    const { app, state, write } = setup();
    await app.shopShow();
    app.shopTab('atendimento');
    const form = state.service;
    for (const raw of ['0', '', '-1', '0,001', '10000', '5x']) {
      form.radius = raw;
      await app.shopSave();
    }
    form.radius = '8,75';
    for (const pair of [['', ''], ['-22', ''], ['-91', '-43'], ['+22,1', '185'], ['1.2345678', '5']]) {
      [form.lat, form.lon] = pair;
      await app.shopSave();
    }
    form.delivery = form.pickup = false;
    await app.shopSave();
    expect(write).not.toHaveBeenCalled();
    form.delivery = true;
    form.lat = '-22,123456'; form.lon = '-43,765432';
    await app.shopSave();
    expect(write).toHaveBeenCalledWith('configuracoes/atendimento', 'PUT', {
      faz_entrega: true, tem_retirada: false, delivery_radius_km: 8.75, latitude: -22.123456, longitude: -43.765432,
    });
    expect(state.notice).toMatch(/salvas/);
  });

  it('omitir GPS preserva a posição, retirada limpa o raio e remover GPS requer intenção explícita', async () => {
    const { app, state, write } = setup();
    await app.shopShow();
    app.shopTab('atendimento');
    state.service.delivery = false;
    await app.shopSave();
    expect(write.mock.calls[0]![2]).toEqual({ faz_entrega: false, tem_retirada: true, delivery_radius_km: null });
    state.service.lat = ''; state.service.lon = '';
    await app.shopSave();
    expect(write).toHaveBeenCalledOnce();
    state.service.clear = true;
    await app.shopSave();
    expect(write.mock.calls[1]![2]).toMatchObject({ latitude: null, longitude: null });
  });

  it('preserva horários antigos, valida cada dia e salva uma única vez a semana de trabalho', async () => {
    const { app, write, state } = setup();
    await app.shopShow();
    app.shopTab('horarios');
    expect(state.legacy).toBe('Antigo');
    await app.shopSave();
    const monday = state.hours[0];
    monday.enabled = true;
    monday.closes_at = '07:59';
    await app.shopSave();
    expect(write).not.toHaveBeenCalled();
    monday.closes_at = '17:30';
    app.shopCopyMonday();
    await Promise.all([app.shopSave(), app.shopSave()]);
    expect(write).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith('configuracoes/horarios', 'PUT', {
      hours: [1, 2, 3, 4, 5].map(day => ({ day, opens_at: '08:00', closes_at: '17:30' })),
    });
    expect(state.legacy).toBe('');
    expect(state.notice).toMatch(/salvas/);
    app.shopTab('loja');
    await app.shopSave();
    expect(write.mock.calls[1]![2]).not.toHaveProperty('opening_hours_text');
  });

  it('não sobrescreve alterações de outra sessão nem anuncia êxito em caso de resposta vazia', async () => {
    const { app, state, write, store } = setup();
    await app.shopShow();
    store.loja.address_number = '10';
    await app.shopSave();
    expect(write).not.toHaveBeenCalled();
    expect(state.error).toContain('outra sessão');
    app.shopTab('atendimento');
    state.service.radius = '18';
    write.mockResolvedValueOnce({ updated: true });
    await app.shopSave();
    expect(state.notice).toBe('');
    expect(state.error).toContain('confirmar');
  });

  it('descarta retorno atrasado e não envia PUT para outro login ou outra loja', async () => {
    const { app, state, write, get } = setup();
    const pending = app.shopShow();
    app.panelPartnerSlug = 'outra';
    await pending;
    expect(state.ready).toBe(false);
    expect(state.address).toEqual({});
    app.shopDismiss(true);
    await app.shopShow();
    const saving = app.shopSave();
    expect(get).toHaveBeenCalledTimes(5);
    app.panelPartnerToken = 'outra-sessao';
    await saving;
    expect(write).not.toHaveBeenCalled();
  });
});
