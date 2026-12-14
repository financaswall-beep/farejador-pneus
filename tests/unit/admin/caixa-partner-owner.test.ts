import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { partnerScreen } from './helpers/partner-simple-dom.js';

const permissions = {
  vendas: true, minhas_vendas: true, estoque: true, entregas: true, retiradas: true,
  resumo: true, faturamento: true, comissoes_equipe: true, colaboradores: true, financeiro: true, clientes: true,
};
const summary = {
  slug: 'meier', sales_month: '4350.00', orders_month: 18, cash_net_month: '1900.45',
  cash_in_month: 2300, cash_out_month: 399.55, open_payables_total: '110', open_receivables_total: '200',
  movement_series: Array.from({ length: 7 }, (_, i) => ({ day: '2026-12-0' + (1 + i), orders: i, total: 25 * i })),
};
const team = { summary: { unassigned_sales: 2 }, collaborators: [
  { name: 'João', sales_count: 7, revenue: 855, commission_amount: 51.25 },
] };
function app(role = 'owner', multiple = false) {
  const fixture = partnerScreen(true, permissions);
  const { C, node, context, location } = fixture;
  runInNewContext(readFileSync('painel/public/caixa-partner-units.js', 'utf8'), context);
  runInNewContext(readFileSync('painel/public/caixa-partner-owner.js', 'utf8'), context);
  C.slug = () => 'meier';
  C.state.systemNotificationLoadState = 'ready';
  C.state.systemNotifications = [{ id: 'partner-stock-approvals', title: '2 solicitações aguardam aprovação' }];
  C.partnerData.start = vi.fn();
  C.partnerData.state.ready = true;
  C.partnerData.api = vi.fn(async (path: string) => path.startsWith('resumo')
    ? { rows: [summary] } : path.startsWith('equipe/') ? team : { rows: [] });
  const operation_role = role;
  if (role === 'gerente') role = 'funcionario';
  C.syncSessionMetadata({ role, permissions });
  if (multiple) context.sessionStorage.getItem = () => 'prova-da-aba';
  C.partnerHome.start({ role, operation_role, permissions, store_name: 'Borracharia Méier' });
  location.hash = '';
  const nav = () => ['summary', 'orders', 'cash', 'sales', 'stock', 'buy', 'management']
    .filter(key => !node('partner-home-' + key).hidden);
  return { ...fixture, nav };
}

describe('Operação do proprietário de uma unidade parceira', () => {
  it('abre o resumo por padrão com as cinco abas do dono e mantém os atalhos', async () => {
    const { C, root, nav, node, location } = app();
    expect(nav()).toEqual(['summary', 'orders', 'cash', 'sales', 'management']);
    expect(C.initialOperationTab()).toBe('partner-summary');
    C.showTab(C.initialOperationTab());
    await vi.waitFor(() => expect(root.textContent).toContain('4.350,00'));
    expect(root.textContent).toContain('150,00');
    expect(root.textContent).toContain('1.900,45');
    expect(root.textContent).toContain('2 solicitações aguardam aprovação');
    expect(root.querySelectorAll('.po-day')).toHaveLength(7);
    expect(node('partner-home-summary').attributes['aria-current']).toBe('page');
    expect(root.textContent).toContain('Desempenho da equipe');
    location.hash = '#pedidos'; expect(C.initialOperationTab()).toBe('partner-home');
    location.hash = '#meus-pneus'; expect(C.initialOperationTab()).toBe('partner-stock');
    location.hash = '#comprar'; expect(C.initialOperationTab()).toBe('partner-buy');
    await node('partner-home-management').click();
    expect(root.textContent).toContain('Comprar da Matriz');
    expect(root.textContent).toContain('Funcionários');
    expect(node('partner-home-management').attributes['aria-current']).toBe('page');
    expect(node('partner-home-summary').attributes['aria-current']).toBeUndefined();
  });
  it('mantém o menu do funcionário, mesmo com indicadores autorizados, e recusa as telas privativas', () => {
    const { C, nav, location } = app('funcionario');
    expect(nav()).toEqual(['orders', 'cash', 'sales', 'stock', 'buy']);
    for (const hash of ['', '#resumo', '#gestao', '#financeiro', '#desempenho', '#clientes']) {
      location.hash = hash;
      expect(C.initialOperationTab()).toBe('partner-home');
    }
    C.partnerHome.open('partner-summary');
    expect(C.partnerData.api).not.toHaveBeenCalled();
    const matrix = partnerScreen(false, permissions);
    expect(matrix.C.authorizedOperationTab('partner-summary')).toBe('cash');
  });
  it('não troca falhas por zero e não mistura as consultas da equipe com o faturamento total', async () => {
    const { C, root } = app();
    C.partnerData.api.mockRejectedValueOnce(new Error('offline'));
    C.partnerHome.open('partner-summary');
    await vi.waitFor(() => expect(root.textContent).toContain('Tentar novamente'));
    expect(root.textContent).not.toContain('0,00');
    C.partnerHome.open('partner-performance');
    await vi.waitFor(() => expect(root.textContent).toContain('João'));
    expect(root.textContent).toContain('51,25');
    expect(root.textContent).toContain('2 vendas sem vendedor');
  });
  it('descarta leituras tardias e limpa valores ao mudar de unidade ou sair', async () => {
    const { C, root, setSession } = app();
    let finish!: (value: unknown) => void;
    C.partnerData.api.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    C.partnerHome.open('partner-summary');
    setSession('outra-loja');
    finish({ rows: [summary] });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(root.textContent).not.toContain('4.350,00');
    C.partnerHome.reset();
    expect(root.textContent).toBe('');
  });
  it.each(['owner', 'gerente'])('consulta autorizada de várias unidades sem mudar a unidade ativa, como %s', async role => {
    const { C, node, root, location } = app(role, true);
    location.hash = '#unidades';
    const amount = { sales_month: 4350, orders_month: 25, cash_net_month: null, stock_items: null };
    C.partnerData.api.mockResolvedValueOnce({ period: 'month', available_units: 1, total_units: 2, partial: true, totals: amount,
      rows: [{ unit_name: 'Méier', available: true, ...amount }, { unit_name: 'Tijuca', available: false }] });
    C.showTab(C.initialOperationTab());
    await vi.waitFor(() => expect(root.textContent).toContain('Resultado parcial'));
    expect(C.partnerData.api).toHaveBeenCalledWith('resumo-unidades',
      expect.objectContaining({ headers: { 'X-Unit-Access': 'prova-da-aba' }, cache: 'no-store' }));
    expect(root.textContent).toContain('4.350,00');
    expect(root.textContent).toContain('Tijuca');
    expect(root.textContent).not.toContain('Movimento líquido');
    expect(node('partner-home-store').textContent).toBe('Borracharia Méier');
    expect(node(role === 'gerente' ? 'partner-home-sales' : 'partner-home-management').attributes['aria-current']).toBe('page');
  });
  it('não consulta outra loja sem prova da entrada única nem com permissão de vendedor', () => {
    for (const fixture of [app('owner'), app('funcionario', true)]) {
      fixture.location.hash = '#unidades';
      expect(fixture.C.initialOperationTab()).toBe('partner-home');
      expect(fixture.C.partnerData.api).not.toHaveBeenCalled();
    }
  });
  it('consulta as contas da unidade sem recalcular saldos de títulos parcialmente pagos', async () => {
    const { C, root } = app();
    C.partnerData.api.mockResolvedValueOnce({ rows: [summary] })
      .mockResolvedValueOnce({ rows: [{ status: 'open', amount: '4900.00', open_amount: '4400.00', due_date: '2026-12-13' }] })
      .mockRejectedValueOnce(new Error('offline'));
    C.partnerHome.open('partner-finance');
    await vi.waitFor(() => expect(root.textContent).toContain('4.400,00'));
    expect(root.textContent).not.toContain('4.900,00');
    expect(root.textContent).toContain('13/12/2026');
    expect(root.textContent).toContain('Tentar novamente');
  });
  it('descarta uma busca de clientes superada e limpa o conteúdo ao sair da consulta', async () => {
    const { C, root } = app();
    let finish!: (payload: unknown) => void;
    C.partnerData.api.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ rows: [{ name: 'Novo registro', purchases: 1, total_spent: 75 }] });
    C.partnerHome.open('partner-customers');
    const field = root.querySelector('input')!;
    const form = root.querySelector('form')!;
    field.value = 'anterior'; await form.fire('submit');
    field.value = 'novo'; await form.fire('submit');
    await vi.waitFor(() => expect(root.textContent).toContain('Novo registro'));
    finish({ rows: [{ name: 'Resposta superada', purchases: 3, total_spent: 300 }] });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(root.textContent).not.toContain('Resposta superada');
    C.partnerHome.open('partner-management');
    expect(root.textContent).not.toContain('Novo registro');
  });
  it('rejeita resposta com slug divergente e preserva os avisos ao indisponibilizar o resumo', async () => {
    const { C, root } = app();
    C.partnerData.api.mockResolvedValueOnce({ rows: [{ ...summary, slug: 'tijuca' }] });
    C.partnerHome.open('partner-summary');
    await vi.waitFor(() => expect(root.textContent).toContain('Tentar novamente'));
    expect(root.textContent).not.toContain('4.350,00');
    expect(root.textContent).toContain('2 solicitações aguardam aprovação');
  });
});
