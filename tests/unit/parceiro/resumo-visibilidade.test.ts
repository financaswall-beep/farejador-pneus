import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function setup() {
  const destroy = vi.fn(), canvas = {}, draw = vi.fn();
  const env: any = {
    window: { _financeCostsPosChart: { destroy }, _financeRevenuePosChart: { destroy } },
    document: { getElementById: () => canvas }, Chart: draw,
  };
  for (const file of ['app.config', 'app.resumo', 'app.charts.pdv']) {
    runInNewContext(readFileSync('parceiro/public/' + file + '.js', 'utf8'), env);
  }
  const app: any = {
    role: 'funcionario', permissions: { resumo: true, faturamento: true },
    resumo: { sales_month: '350.00', orders_month: 2, cash_in_month: '230.00', cash_out_month: '80',
      cash_net_month: '150.00', open_receivables_total: 120, stock_items: 2, low_stock_items: 0,
      net_future_position: 90, cogs_month: 100, expenses_month: 50, purchases_month: 0,
      estimated_result_month: 200, pending_cost_items_month: 0, has_pending_cost_month: false },
    fluxoCaixa: { overdue_in: '0', overdue_out: '0' },
  };
  for (const key of ['config', 'chartsPdv']) {
    Object.defineProperties(app, Object.getOwnPropertyDescriptors(env.window.PARCEIRO_MODULES[key]()));
  }
  return { app, cards: () => env.window.partnerSummaryCards(app), destroy, draw };
}

describe('Resumo e Financeiro clássicos por permissão e dados recebidos', () => {
  it('ignora números protegidos ainda presentes após revogação', () => {
    const { app, cards } = setup();
    expect(cards()).toMatchObject({ sales: true, cash: false, stock: false, receivables: false,
      costs: false, result: false, health: false, purchases: false });
    app.permissions.compras = true;
    expect(cards().purchases).toBe(true);
    app.permissions.estoque = true;
    app.permissions.financeiro = true;
    expect(cards()).toMatchObject({ cash: true, stock: true, receivables: true, costs: false, result: false, health: false });
    app.permissions.ver_margem = true;
    expect(cards().health).toBe(true);
    app.permissions.faturamento = false;
    expect(cards()).toMatchObject({ sales: false, costs: false, revenueChart: false, health: false });
  });

  it('preserva zeros reais, oculta números ausentes e suspende a pontuação incompleta', () => {
    const { app, cards } = setup();
    app.role = 'owner';
    expect(cards()).toMatchObject({ health: true, purchases: true, costs: true, cash: true, stock: true });
    delete app.resumo.low_stock_items;
    expect(cards()).toMatchObject({ health: false, stock: true, result: true });
    app.resumo.stock_items = '';
    app.resumo.cash_out_month = null;
    delete app.resumo.purchases_month;
    delete app.resumo.cogs_month;
    expect(cards()).toMatchObject({ health: false, purchases: false, costs: false, cash: false, stock: false });
    app.resumo = null;
    expect(cards().sales).toBe(false);
  });

  it('sinaliza custo pendente sem exibir resultado, margem ou pontuação como zero', () => {
    const { app, cards } = setup();
    app.role = 'owner';
    app.resumo.pending_cost_items_month = 1;
    app.resumo.estimated_result_month = null;
    expect(cards()).toMatchObject({ pending: true, result: true, health: false });
    delete app.resumo.pending_cost_items_month;
    expect(cards()).toMatchObject({ pending: false, result: false, health: false });
  });

  it('desfaz gráficos anteriores sem desenhar custos ou faturamento quando o perfil muda', () => {
    const { app, destroy, draw } = setup();
    app.permissions.financeiro = true;
    app.permissions.faturamento = false;
    app.renderFinanceCostsPosChart();
    app.renderFinanceRevenuePosChart();
    expect(destroy).toHaveBeenCalledTimes(2);
    expect(draw).not.toHaveBeenCalled();
  });
});
