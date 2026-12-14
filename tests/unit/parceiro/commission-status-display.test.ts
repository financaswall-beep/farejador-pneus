import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import type { PartnerMyPerformanceSale } from '../../../src/parceiro/commission-ledger.js';

type Movement = Pick<PartnerMyPerformanceSale, 'canal' | 'fulfillment_mode' | 'status'> & {
  awaiting_pickup?: boolean;
};

type Modules = { comissao(): { perfStatus(s: Movement | null): string } };
const sandbox = { window: { PARCEIRO_MODULES: {} as Modules } };
runInNewContext(readFileSync('parceiro/public/app.comissao.js', 'utf8'), sandbox);
const { perfStatus } = sandbox.window.PARCEIRO_MODULES.comissao();

describe('Meu desempenho no painel clássico', () => {
  it('mostra a venda de balcão já creditada como concluída, mesmo com status confirmed', () => {
    const sale: PartnerMyPerformanceSale = {
      order_id: 'venda-balcao', created_at: '2026-12-13T15:00:00Z',
      canal: 'balcao', fulfillment_mode: 'pickup', status: 'confirmed', awaiting_pickup: false,
      amount: 150, commission_amount: 15,
    };
    expect(perfStatus(sale)).toBe('Concluída');
  });

  it('não antecipa uma retirada reservada nem uma entrega a confirmar', () => {
    expect(perfStatus({ canal: 'balcao', fulfillment_mode: 'pickup', status: 'confirmed', awaiting_pickup: true }))
      .toBe('A confirmar');
    expect(perfStatus({ canal: '2w', fulfillment_mode: 'pickup', status: 'open' })).toBe('A confirmar');
    expect(perfStatus({ canal: 'balcao', fulfillment_mode: 'delivery', status: 'confirmed' })).toBe('A confirmar');
  });

  it('mantém as etiquetas de retirada e entrega efetivadas', () => {
    expect(perfStatus({ canal: '2w', fulfillment_mode: 'pickup', status: 'paid' })).toBe('Retirado');
    expect(perfStatus({ canal: '2w', fulfillment_mode: 'delivery', status: 'paid' })).toBe('Entregue');
  });

  it('distingue estorno e ausência de lançamento', () => {
    expect(perfStatus({ canal: 'ajuste', fulfillment_mode: 'adjustment', status: 'reversed' }))
      .toBe('Estorno de comissão');
    expect(perfStatus(null)).toBe('');
  });
});
