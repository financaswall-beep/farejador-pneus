import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function panel() {
  const sandbox: any = { window: {}, sessionStorage: { getItem: vi.fn(() => 'prova') } };
  runInNewContext(readFileSync('painel/public/app.partner-resumo.js', 'utf8'), sandbox);
  return Object.assign(sandbox.window.partnerUnitComparison(), {
    panelPartnerToken: 'local', isPartnerPanel: () => true, hasPanelModule: () => true,
    formatCurrency: (n: number) => 'R$ ' + n, partnerApiFetch: vi.fn(),
  });
}

describe('comparação mensal de unidades autorizadas', () => {
  it('mantém dados ausentes distintos dos totais zerados e informa falha parcial', async () => {
    const app = panel();
    const totals = { sales_month: 0, orders_month: 12, cash_in_month: null };
    app.partnerApiFetch.mockResolvedValue({ json: async () => ({ totals, rows: [], partial: true }) });
    await app.partnerCompareUnits();
    expect(app.partnerApiFetch).toHaveBeenCalledWith('resumo-unidades', { headers: { 'X-Unit-Access': 'prova' } });
    expect(app.partnerUnits.data.partial).toBe(true);
    expect(app.partnerUnitsValue(totals,'sales_month')).toBe('R$ 0');
    expect(app.partnerUnitsValue(totals,'orders_month')).toBe('12');
    expect(app.partnerUnitsValue(totals,'cash_in_month')).toBe('—');
    app.partnerApiFetch.mockRejectedValue({ status: 403 });
    await app.partnerCompareUnits();
    expect(app.partnerUnits.data).toBeNull();
    expect(app.partnerUnits.error).toContain('não permite');
  });

  it('descarta resposta após saída e não consulta sem faturamento', async () => {
    const app = panel();
    app.partnerApiFetch.mockResolvedValue({ json: async () => ({ totals: {}, rows: [] }) });
    const response = app.partnerCompareUnits();
    app.partnerUnitsClose();
    await response;
    expect(app.partnerUnits.open).toBe(false);
    expect(app.partnerUnits.data).toBeNull();
    app.hasPanelModule = (key: string) => key !== 'faturamento';
    await app.partnerCompareUnits();
    expect(app.partnerApiFetch).toHaveBeenCalledTimes(1);
  });
});
