import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';
import type { RegisterWholesalePurchaseInput } from '../../src/admin/painel/queries-fornecedores-registro.js';

let db: IntegrationDb;
let supplier: string;
const actor = 'owner:prova-lotes';
const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

beforeAll(async () => {
  Object.assign(process.env, {
    NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: 'postgres://test',
    CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'test-token', LOG_LEVEL: 'error',
    WHOLESALE_FINANCE: 'true', MATRIZ_CENTRAL_LEDGER: 'true', MATRIZ_EXPENSES: 'true',
  });
  db = await startPostgres();
  const result = await db.pool.query("INSERT INTO commerce.wholesale_suppliers(environment,name) VALUES ('test','Fornecedor dos lotes QA') RETURNING id");
  supplier = result.rows[0].id;
}, 180_000);
afterAll(async () => { if (db) await stopPostgres(db); });

async function purchase(input: Partial<RegisterWholesalePurchaseInput>) {
  const { registerWholesalePurchase } = await import('../../src/admin/painel/queries-fornecedores-registro.js');
  return registerWholesalePurchase({
    environment: 'test', supplier_id: supplier, created_by: actor, idempotency_key: randomUUID(),
    receipt_status: 'received', payment_status: 'paid', payment_method: 'Pix', items: [], ...input,
  }, db.pool);
}

async function group(name: string) {
  const { createPurchaseGroup } = await import('../../src/admin/painel/queries-purchase-groups-write.js');
  return createPurchaseGroup({ environment: 'test', actor, name, idempotency_key: randomUUID() }, db.pool);
}

async function expense(group_id: string, amount: number, payment_status: 'paid' | 'pending' = 'paid') {
  const { createMatrizExpense } = await import('../../src/admin/painel/queries-financeiro-despesas-integridade.js');
  return createMatrizExpense({
    environment: 'test', created_by: actor, idempotency_key: randomUUID(), category: 'outros',
    group_id, amount, payment_status, due_date: payment_status === 'pending' ? today : null,
  }, db.pool);
}

async function sell(lot_id: string, quantity: number, expected_cost: number) {
  const { registerLotSale } = await import('../../src/admin/painel/register-lot-sale.js');
  return registerLotSale({
    new_customer: { name: 'Borracharia de teste' }, description: 'Venda parcial de lote',
    amount: quantity * 200, discount: 0, expected_cost, sold_on: today, payment_status: 'paid',
    payment_method: 'Pix', idempotency_key: randomUUID(), allocations: [{ lot_id, quantity }],
  }, actor, null, db.pool);
}

it('rateia gastos entre lotes e catálogo e preserva o custo histórico após a venda', async () => {
  const { listTireLots } = await import('../../src/admin/painel/queries-tire-lots.js');
  const { changePurchaseGroup } = await import('../../src/admin/painel/queries-purchase-groups-write.js');
  const { cancelWholesalePurchase } = await import('../../src/admin/painel/queries-fornecedores-cancel.js');
  const { removeMatrizExpense } = await import('../../src/admin/painel/queries-financeiro-despesas-remove.js');
  const trip = await group('Viagem compartilhada');
  const first = await purchase({ group_id: trip.id, freight_amount: 130, discount_amount: 50,
    lot: { description: 'Lote A de carro', vehicle_type: 'car', quantity: 60, total_cost: 6400 } });
  await purchase({ group_id: trip.id,
    lot: { description: 'Lote B de moto', vehicle_type: 'motorcycle', quantity: 25, total_cost: 2375 } });
  await db.pool.query(`WITH product AS (
    INSERT INTO commerce.products(environment,product_code,product_name,product_type,brand,tire_condition)
    VALUES ('test','RATEIO-PNEU','Pneu de viagem','tire','Pirelli','novo') RETURNING id)
    INSERT INTO commerce.tire_specs(environment,product_id,tire_size,width_mm,aspect_ratio,rim_diameter)
    SELECT 'test',id,'296/98-28',296,98,28 FROM product`);
  const catalog = await purchase({ group_id: trip.id, receipt_status: 'pending',
    payment_status: 'pending', due_date: today, payment_method: null, items: [
      { measure: '296/98-28', brand: 'Pirelli', tire_condition: 'novo', vehicle_type: 'car', quantity: 10, unit_cost: 95 },
      { measure: '296/98-28', brand: 'Michelin', tire_condition: 'novo', vehicle_type: 'car', quantity: 5, unit_cost: 95 },
    ] });
  const cancelled = await purchase({ group_id: trip.id, receipt_status: 'pending',
    lot: { description: 'Compra cancelada', quantity: 100, total_cost: 900 } });
  await cancelWholesalePurchase({ environment: 'test', purchase_id: cancelled.purchase_id,
    cancelled_by: actor, reason: 'Compra não realizada', idempotency_key: randomUUID() }, db.pool);

  await expense(trip.id, 250.01);
  await expense(trip.id, 449.99, 'pending');
  const removed = await expense(trip.id, 300);
  await removeMatrizExpense(removed.id, 'test', db.pool, {
    reason: 'Lançamento duplicado', actor_label: actor, idempotency_key: randomUUID(),
  });

  const filters = { search: 'Lote A de carro', vehicle_type: 'car' };
  const initial = await listTireLots(filters, db.pool, true);
  expect(initial.rows).toHaveLength(1);
  expect(initial.rows[0]).toMatchObject({
    unit_cost: 108, remaining_cost: 6480, full_unit_cost: 115, full_remaining_cost: 6900,
    trip_unit_share: 7, trip_lot_share: 420, trip_linked: true, trip_provisional: true,
    trip: { id: trip.id, code: trip.code, status: 'open', tires: 100, expenses: 700 },
  });
  const second = await listTireLots({ search: 'Lote B de moto' }, db.pool);
  expect(second.rows[0]).toMatchObject({ unit_cost: 95, full_unit_cost: 102, trip_lot_share: 175 });
  const stockOnly = await listTireLots(filters, db.pool);
  expect(stockOnly.rows[0]).toMatchObject({ full_unit_cost: 115, trip_linked: true, trip: null });

  const sale = await sell(first.lot_id!, 10, 1080);
  const cogs = await db.pool.query("SELECT amount FROM finance.matriz_ledger_transactions WHERE environment='test' AND source_id=$1 AND transaction_kind='cost_of_goods_sold'", [sale.order_id]);
  expect(sale.cost).toBe(1080);
  expect(Number(cogs.rows[0].amount)).toBe(1080);
  const after = await listTireLots(filters, db.pool, true);
  expect(after.rows[0]).toMatchObject({ quantity_on_hand: 50, unit_cost: 108, full_unit_cost: 115,
    remaining_cost: 5400, full_remaining_cost: 5750, trip_lot_share: 420, trip: { tires: 100 } });
  expect(after.summary).toMatchObject({ remaining_cost: 5400, full_remaining_cost: 5750 });

  await changePurchaseGroup({ group_id: trip.id, action: 'close', actor, idempotency_key: randomUUID() }, db.pool);
  const closedPending = await listTireLots(filters, db.pool, true);
  expect(closedPending.rows[0]).toMatchObject({ trip: { status: 'closed' }, trip_provisional: true });
  const { confirmWholesalePurchase } = await import('../../src/admin/painel/queries-fornecedores-registro.js');
  const items = await db.pool.query<{ id: string; quantity: number }>(
    'SELECT id,quantity FROM commerce.wholesale_purchase_items WHERE environment=$1 AND purchase_id=$2', ['test', catalog.purchase_id]);
  await confirmWholesalePurchase({ purchase_id: catalog.purchase_id, confirmed_by: actor, idempotency_key: randomUUID(),
    items: items.rows.map(item => ({ item_id: item.id, accepted_quantity: item.quantity === 5 ? 0 : item.quantity })) }, db.pool);
  const confirmed = await listTireLots(filters, db.pool, true);
  expect(confirmed.rows[0]).toMatchObject({ trip: { status: 'closed', tires: 95 }, trip_provisional: false });
});

it('conserva os centavos no saldo, atualiza viagens já vinculadas e preserva lotes avulsos', async () => {
  const { listTireLots } = await import('../../src/admin/painel/queries-tire-lots.js');
  const { changePurchaseGroup, linkPurchaseGroup } = await import('../../src/admin/painel/queries-purchase-groups-write.js');
  const trip = await group('Viagem de três pneus');
  const description = 'Lote fracionário avulso';
  const historical = await purchase({ lot: { description, quantity: 3, total_cost: 30 } });
  const filter = { search: description };
  const original = await listTireLots(filter, db.pool, true);
  expect(original.rows[0]).toMatchObject({ full_unit_cost: 10, full_remaining_cost: 30, trip_linked: false, trip: null });
  await sell(historical.lot_id!, 1, 10);
  await expense(trip.id, 1);
  await linkPurchaseGroup({ environment: 'test', group_id: trip.id, kind: 'purchase', record_id: historical.purchase_id,
    actor, idempotency_key: randomUUID() }, db.pool);
  await changePurchaseGroup({ group_id: trip.id, action: 'close', actor, idempotency_key: randomUUID() }, db.pool);

  const partial = await listTireLots(filter, db.pool, true);
  expect(partial.rows[0]).toMatchObject({ remaining_cost: 20, full_remaining_cost: 20.67, trip_lot_share: 1,
    trip_provisional: false, trip: { status: 'closed', tires: 3, expenses: 1 } });
  await sell(historical.lot_id!, 2, 20);
  const empty = await listTireLots({ ...filter, status: 'closed' }, db.pool, true);
  expect(empty.rows[0]).toMatchObject({ unit_cost: 10, remaining_cost: 0, full_remaining_cost: 0, trip_lot_share: 1 });
  expect(Number(empty.rows[0].full_unit_cost)).toBeCloseTo(10 + 1 / 3, 2);
});

it('distribui um centavo entre três compras sem perder ou multiplicar o total', async () => {
  const { listTireLots } = await import('../../src/admin/painel/queries-tire-lots.js');
  const trip = await group('Viagem com centavo residual');
  for (const letter of ['A', 'B', 'C']) {
    await purchase({ group_id: trip.id, lot: { description: 'Rateio centesimal ' + letter, quantity: 1, total_cost: 10 } });
  }
  await expense(trip.id, 0.01);
  const list = await listTireLots({ search: 'Rateio centesimal' }, db.pool, true);
  expect(list.rows).toHaveLength(3);
  const shares = list.rows.map((row: { trip_lot_share: number }) => Math.round(100 * row.trip_lot_share));
  expect(shares.sort()).toEqual([0, 0, 1]);
  const remaining = list.rows.map((row: { full_remaining_cost: number }) => Math.round(100 * row.full_remaining_cost));
  expect(remaining.sort()).toEqual([1000, 1000, 1001]);
  for (const row of list.rows) {
    expect(row.trip_unit_share).toBe(row.trip_lot_share);
    expect(row.full_unit_cost).toBe(row.full_remaining_cost);
  }
});