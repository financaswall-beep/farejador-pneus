import { describe, expect, it, vi } from 'vitest';
import { partnerScreen } from './helpers/partner-simple-dom.js';

const loja = {
  display_name: 'Borracharia Meier', opening_hours_text: '8h às 18h', faz_entrega: true, tem_retirada: true, delivery_radius_km: 5,
  address_street: 'Rua A', address_number: '32', address_neighborhood: 'Méier', address_city: 'Rio de Janeiro',
  address_complement: 'Loja B', cep: '20720-010', maps_url: 'https://example.com/mapa',
};
function setup() {
  const screen = partnerScreen();
  screen.C.partnerData.api = vi.fn(async (resource: string) => resource === 'configuracoes' ? { loja: { ...loja } }
    : resource === 'configuracoes/horarios' ? { schema_ready: true, hours: [{ day: 1, opens_at: '08:00', closes_at: '18:00' }] } : { rows: [] });
  screen.C.partnerHome.sync('partner-profile');
  return screen;
}
async function loaded() { const screen = setup(); await screen.C.partnerStore.load(true); return screen; }
function submit(screen: ReturnType<typeof setup>) {
  const form: any = screen.root.querySelectorAll('form')[0]; form.reportValidity = () => true; return form.fire('submit');
}
const settle = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };

describe('Minha loja do parceiro', () => {
  it('mostra ajustes reais, funcionários e som, sem uma aba do rodapé selecionada', async () => {
    const screen = await loaded();
    expect(screen.root.textContent).toContain('Dias de abertura e fechamento');
    expect(screen.root.textContent).toContain('Funcionários');
    expect(screen.root.textContent).toContain('Entrega até 5 km');
    expect(screen.button('Som dos avisos').attributes['role']).toBe('switch');
    expect(screen.node('partner-home-orders').attributes['aria-current']).toBeUndefined();
  });
  it('não consulta nem oferece ajustes administrativos ao funcionário', async () => {
    const screen = partnerScreen(); screen.storage.set('role', 'funcionario');
    screen.C.partnerData.api = vi.fn(); screen.C.partnerHome.sync('partner-profile'); await settle();
    expect(screen.C.partnerData.api).not.toHaveBeenCalled();
    expect(screen.root.textContent).toContain('Funcionário da loja');
    expect(screen.root.textContent).not.toContain('Gerencie sua equipe');
    expect(screen.button('SAIR DA CONTA')).toBeDefined();
  });
  it('preserva nome e todo o endereço atual ao salvar somente o horário', async () => {
    const screen = await loaded(); screen.C.partnerStoreForm.hours(); await settle();
    const inputs = screen.root.querySelectorAll('input');
    inputs.find(input => input.attributes['aria-label'] === 'Segunda: abertura')!.value = '09:00';
    inputs.find(input => input.attributes['aria-label'] === 'Segunda: fechamento')!.value = '17:00';
    const fresh = { ...loja, address_street: 'Rua alterada em outra sessão', address_number: '99' };
    screen.C.partnerData.api.mockImplementation(async (resource: string) => resource === 'configuracoes' ? { loja: fresh } : { updated: true });
    await submit(screen); await settle();
    const call = screen.C.partnerData.api.mock.calls.find(([resource, options]: any[]) => resource === 'configuracoes/horarios' && options?.method === 'PUT');
    expect(JSON.parse(call[1].body)).toEqual({ hours: [{ day: 1, opens_at: '09:00', closes_at: '17:00' }] });
    expect(screen.C.partnerData.api.mock.calls.some(([resource]: any[]) => resource === 'configuracoes/loja')).toBe(false);
  });
  it('não faz PUT em outra sessão se o logout ocorrer durante a leitura do cadastro', async () => {
    const screen = await loaded();
    let resolve: (value: any) => void = () => {};
    screen.C.partnerData.api.mockImplementation(() => new Promise(value => { resolve = value; }));
    screen.C.partnerStoreForm.hours(); await submit(screen); screen.setSession('session-b'); screen.C.partnerStore.leave();
    resolve({ schema_ready: true, hours: [{ day: 1, opens_at: '08:00', closes_at: '18:00' }] }); await settle();
    expect(screen.C.partnerData.api.mock.calls.filter(([, options]: any[]) => options?.method === 'PUT')).toHaveLength(0);
    expect(screen.C.showToast).not.toHaveBeenCalled();
  });
  it('mantém formulário e dados digitados durante atualização de avisos', async () => {
    const screen = await loaded(); screen.C.partnerStoreForm.hours(); await settle();
    const page = screen.root.children[0]; const input = screen.root.querySelectorAll('input')[0]; input.value = '09:30';
    await input.fire('input');
    screen.C.partnerHome.render(); expect(screen.root.children[0]).toBe(page); expect(input.value).toBe('09:30');
  });
  it('valida retirada e entrega e zera o raio quando a loja deixa de entregar', async () => {
    const screen = await loaded(); screen.C.partnerStoreForm.service();
    const inputs: any[] = screen.root.querySelectorAll('input'); inputs[0].checked = false; inputs[1].checked = false;
    await submit(screen); await settle();
    expect(screen.root.textContent).toContain('Escolha retirada');
    expect(screen.C.partnerData.api.mock.calls.some(([resource]: any[]) => resource === 'configuracoes/atendimento')).toBe(false);
    inputs[0].checked = true; await submit(screen); await settle();
    const call = screen.C.partnerData.api.mock.calls.find(([resource]: any[]) => resource === 'configuracoes/atendimento');
    expect(JSON.parse(call[1].body)).toEqual({ faz_entrega: false, tem_retirada: true, delivery_radius_km: null });
  });
  it('mostra erro com tentativa e não usa dados fictícios como configuração real', async () => {
    const screen = setup(); screen.C.partnerData.api.mockRejectedValue(new Error('offline'));
    await settle(); await screen.C.partnerStore.load(true);
    expect(screen.root.textContent).toContain('Não consegui carregar');
    expect(screen.button('TENTAR DE NOVO')).toBeDefined();
  });
  it('impede que uma lista atrasada de funcionários reabra após voltar', async () => {
    const screen = await loaded(); let resolve: (value: any) => void = () => {};
    screen.C.partnerData.api.mockImplementation(() => new Promise(value => { resolve = value; }));
    const pending = screen.C.partnerTeam.open(); screen.C.partnerStore.back(); resolve({ rows: [{ id: 'x', label: 'Pedro' }] }); await pending;
    expect(screen.root.textContent).toContain('Minha loja'); expect(screen.root.textContent).not.toContain('Pedro');
  });
  it('envia todas as permissões reais, inclusive as desmarcadas', async () => {
    const screen = await loaded();
    screen.C.partnerData.api.mockImplementation(async (resource: string) => resource === 'funcionarios' ? { rows: [{ id: 'x', label: 'Pedro', username: 'pedro', revoked_at: null }] }
      : resource.endsWith('/config') ? { permissions: { vendas: true, atribuir_vendas: true, pedidos: true, clientes: true } } : {});
    await screen.C.partnerTeam.open(); await screen.button('Pedro').click(); await settle();
    const inputs: any[] = screen.root.querySelectorAll('input');
    const assignment = inputs.find(input => input.attributes['aria-label'] === 'Atribuir vendas');
    expect(assignment.checked).toBe(true);
    inputs[0].checked = false; await inputs[0].fire('change');
    expect(assignment.checked).toBe(false); expect(assignment.disabled).toBe(true);
    await submit(screen); await settle();
    const call = screen.C.partnerData.api.mock.calls.find(([resource]: any[]) => resource === 'funcionarios/x/permissoes');
    const payload = JSON.parse(call[1].body);
    expect(Object.keys(payload)).toHaveLength(19);
    expect(payload).toMatchObject({ negociar_preco: false, cancelar_vendas: false, ver_margem: false });
    expect(payload).toMatchObject({ vendas: false, atribuir_vendas: false, pedidos: true, clientes: true });
  });
  it('distingue mudar a função e aplicar o modelo no app antes de salvar', async () => {
    const screen = await loaded();
    screen.C.partnerData.api.mockImplementation(async (resource: string) => resource === 'funcionarios'
      ? { rows: [{ id: 'x', label: 'João', job_role: 'vendedor', revoked_at: null }] }
      : resource.endsWith('/config') ? { permissions: { vendas: true, minhas_vendas: true } } : {});
    await screen.C.partnerTeam.open(); await screen.button('João').click(); await settle();
    const role = screen.root.querySelector('select')!;
    expect(role.value).toBe('vendedor');
    role.value = 'gerente'; await role.fire('change');
    const switches = Object.fromEntries(screen.root.querySelectorAll('input').map((el: any) => [el.name, el]));
    expect(switches.faturamento.checked).toBe(false);
    await screen.button('Aplicar modelo de gerente').click();
    expect(switches.faturamento.checked).toBe(true);
    expect(switches.financeiro.checked).toBe(false);
    expect(screen.root.textContent).toContain('Acessos após salvar — Registrar vendas, Atribuir vendas');
    expect(screen.C.partnerData.api.mock.calls.some(([path]: any[]) => path.endsWith('/permissoes'))).toBe(false);
    await submit(screen); await settle();
    const call = screen.C.partnerData.api.mock.calls.find(([path]: any[]) => path.endsWith('/permissoes'));
    expect(JSON.parse(call[1].body)).toMatchObject({
      job_role: 'gerente', atribuir_vendas: true, minhas_vendas: true, faturamento: true, resumo: true,
      financeiro: false, batepapo: false, comissoes_equipe: true,
    });
  });
  it('edita consultas independentes no balcão e exige faturamento para o resumo', async () => {
    const screen = await loaded();
    screen.C.partnerData.api.mockImplementation(async (resource: string) => resource === 'funcionarios'
      ? { rows: [{ id: 'x', label: 'João Silva', job_role: 'vendedor', revoked_at: null }] }
      : resource.endsWith('/config') ? { permissions: { vendas: false, minhas_vendas: true, estoque: true, resumo: true } } : {});
    await screen.C.partnerTeam.open(); await screen.button('João Silva').click(); await settle();
    expect(screen.root.textContent).toContain('Vendedor');
    const switches = Object.fromEntries(screen.root.querySelectorAll('input').map((el: any) => [el.name, el]));
    expect(switches.minhas_vendas.checked).toBe(true);
    expect(switches.vendas.checked).toBe(false);
    expect(switches.atribuir_vendas.disabled).toBe(true);
    expect(switches.negociar_preco.disabled).toBe(true);
    expect(switches.cancelar_vendas.disabled).toBe(true);
    expect(switches.ver_margem.disabled).toBe(true);
    expect(switches.resumo.checked).toBe(false);
    expect(switches.resumo.disabled).toBe(true);
    switches.faturamento.checked = true; await switches.faturamento.fire('change');
    expect(switches.resumo.disabled).toBe(false);
    switches.resumo.checked = true; await switches.resumo.fire('change');
    expect(switches.ver_margem.disabled).toBe(false);
    switches.ver_margem.checked = true;
    switches.comissoes_equipe.checked = true;
    switches.faturamento.checked = false; await switches.faturamento.fire('change');
    await submit(screen); await settle();
    const call = screen.C.partnerData.api.mock.calls.find(([resource]: any[]) => resource === 'funcionarios/x/permissoes');
    expect(JSON.parse(call[1].body)).toMatchObject({ vendas: false, minhas_vendas: true, faturamento: false,
      resumo: false, ver_margem: false, comissoes_equipe: true, estoque: true, atribuir_vendas: false });
  });
  it('mantém apenas as iniciais quando troca de sessão antes de carregar a foto', async () => {
    const screen = await loaded();
    let resolve: (value: any) => void = () => {};
    screen.C.authenticatedFetch = vi.fn(() => new Promise(value => { resolve = value; }));
    screen.C.partnerData.api.mockImplementation(async (resource: string) => resource === 'funcionarios'
      ? { rows: [{ id: 'x', label: 'João Silva', revoked_at: null }] } : { permissions: { vendas: true } });
    await screen.C.partnerTeam.open(); await screen.button('João Silva').click(); await settle();
    expect(screen.C.authenticatedFetch).toHaveBeenCalledWith('/parceiro/meier/api/funcionarios/x/foto', { cache: 'no-store' });
    screen.setSession('outra');
    resolve({ ok: true, blob: async () => ({ type: 'image/webp', size: 25 }) });
    await settle();
    expect(screen.root.querySelectorAll('img')).toHaveLength(0);
    expect(screen.root.querySelector('.ps-team-avatar')?.textContent).toBe('JS');
    expect(screen.context.URL.createObjectURL).not.toHaveBeenCalled();
  });
  it('não entra na tela simples nem consulta suas APIs na matriz', async () => {
    const screen = partnerScreen(false); screen.C.partnerData.api = vi.fn(); screen.C.partnerStore.render(); await screen.C.partnerStore.load();
    expect(screen.C.partnerData.api).not.toHaveBeenCalled(); expect(screen.root.textContent).toBe('');
  });
});
