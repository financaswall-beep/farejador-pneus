import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function factory(file: string, name: string) {
  const sandbox: Record<string, any> = { window: {}, Intl, Date, encodeURIComponent,
    crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' },
    lucide: { createIcons() {} } };
  runInNewContext(readFileSync(resolve(process.cwd(), file), 'utf8'), sandbox, { filename: file });
  return sandbox.window.PAINEL_MODULES[name]();
}

function makeApp() {
  const app: any = {
    isPartnerPanel: () => true, hasPanelModule: () => true,
    $nextTick: (callback: () => void) => callback(), formatCurrency: (value: number) => String(value),
  };
  for (const [file, name] of [
    ['painel/public/app.partner-vendas.js', 'partnerVendas'],
    ['painel/public/app.partner-vendas.dashboard.js', 'partnerVendasDashboard'],
  ]) Object.defineProperties(app, Object.getOwnPropertyDescriptors(factory(file, name)));
  return app;
}

describe('dashboard de vendas da unidade', () => {
  it.each(['dispatched', 'failed'])('protege a reserva quando a entrega está em %s', async (delivery_status) => {
    const app = makeApp();
    app.partnerApiWrite = vi.fn();
    const row = { order_id: '1', status: 'confirmed', fulfillment_mode: 'delivery', delivery_status };
    expect(app.partnerVendas.returnRequired(row)).toBe(true);
    expect(app.partnerVendasStatus(row)).toBe(delivery_status === 'failed' ? 'Aguarda retorno' : 'Em entrega');
    await app.partnerVendasCancel(row, 'Desistência');
    expect(app.partnerApiWrite).not.toHaveBeenCalled();
    expect(app.partnerVendas.returnRequired({ ...row, status: 'cancelled' })).toBe(false);
  });

  it('atualiza a lista e orienta sobre o retorno se a entrega saiu em outra tela', async () => {
    const app = makeApp();
    app.partnerApiWrite = vi.fn().mockRejectedValue({ status: 409, code: 'delivery_return_required' });
    app.loadPartnerVendas = vi.fn();
    const row = { order_id: '1', status: 'confirmed', fulfillment_mode: 'delivery', delivery_status: 'pending' };
    await app.partnerVendasCancel(row, 'Desistência');
    expect(app.partnerApiWrite).toHaveBeenCalledOnce();
    expect(app.loadPartnerVendas).toHaveBeenCalledOnce();
    expect(app.partnerVendas.actionError).toMatch(/Logística.*retorno/);
    expect(app.partnerVendas.error).toBe('');
    expect(app.partnerVendas.notice).toBe('');
  });

  it.each(['pending', 'delivered'])('preserva cancelamento de entrega %s após confirmação', async (delivery_status) => {
    const app = makeApp();
    app.partnerApiWrite = vi.fn();
    app.loadPartnerVendas = vi.fn();
    const row = { order_id: '1', status: 'confirmed', fulfillment_mode: 'delivery', delivery_status };
    expect(app.partnerVendas.returnRequired(row)).toBe(false);
    await app.partnerVendasCancel(row, null);
    expect(app.partnerApiWrite).not.toHaveBeenCalled();
    await app.partnerVendasCancel(row, ' Desistência ');
    expect(app.partnerApiWrite).toHaveBeenCalledWith('vendas/1', 'DELETE', { reason: 'Desistência' });
    expect(app.partnerVendas.notice).toContain('Venda cancelada');
  });

  it('protege a tabela e os cartões e não reabre entregas em rota nos dois painéis', () => {
    const modern = readFileSync('painel/public/index.html', 'utf8');
    expect(modern.match(/row.status!=='cancelled'&&!partnerVendas\.returnRequired\(row\)/g)).toHaveLength(2);
    expect(modern).toContain('x-text="partnerVendas.actionError"');
    expect(modern).not.toContain("partnerLogisticaMove(partnerLogisticaSelected(),'pending'");
    expect(readFileSync('parceiro/public/index.html', 'utf8')).not.toContain("setDeliveryStatus(d, 'pending')");
  });

  it('não realiza retirada ou entrega pendente e separa recebido de a receber', () => {
    const app = makeApp();
    const createdAt = new Date().toISOString();
    app.partnerVendas.rows = [
      { order_id: '1', created_at: createdAt, status: 'confirmed', total_amount: 100,
        received_amount: 100, fulfillment_mode: 'pickup', awaiting_pickup: false,
        items: [{ quantity: 2 }] },
      { order_id: '2', created_at: createdAt, status: 'confirmed', total_amount: 200,
        received_amount: 0, fulfillment_mode: 'pickup', awaiting_pickup: false,
        items: [{ quantity: 1 }] },
      { order_id: '3', created_at: createdAt, status: 'confirmed', total_amount: 50,
        received_amount: 0, fulfillment_mode: 'pickup', awaiting_pickup: true, items: [] },
      { order_id: '4', created_at: createdAt, status: 'confirmed', total_amount: 60,
        received_amount: 0, fulfillment_mode: 'delivery', delivery_status: 'pending', items: [] },
      { order_id: '5', created_at: createdAt, status: 'cancelled', total_amount: 70,
        received_amount: 70, fulfillment_mode: 'pickup', awaiting_pickup: false, items: [] },
    ];

    expect(app.partnerVendasMetrics).toEqual({
      revenue: 300, received: 100, orders: 2, tires: 3, average: 150, receivable: 200,
    });
    expect(app.partnerVendasStatusSummary).toEqual({
      confirmed: 2, pickup: 1, delivery: 1, cancelled: 1,
    });
  });

  it('mantém período e filtros aplicados à mesma lista operacional', () => {
    const app = makeApp();
    const now = new Date().toISOString();
    app.partnerVendas.rows = [
      { order_id: 'confirmed', created_at: now, status: 'confirmed',
        fulfillment_mode: 'pickup', awaiting_pickup: false, items: [] },
      { order_id: 'pending', created_at: now, status: 'confirmed',
        fulfillment_mode: 'delivery', delivery_status: 'pending', items: [] },
    ];
    app.partnerVendasSetPeriod('today');
    app.partnerVendasSetFilter('pendentes');
    expect(app.partnerVendasFiltered().map((row: any) => row.order_id)).toEqual(['pending']);
    app.partnerVendasSetFilter('confirmadas');
    expect(app.partnerVendasFiltered().map((row: any) => row.order_id)).toEqual(['confirmed']);
  });
});
