// Cenários exclusivamente locais. Não consulta Chatwoot ou banco de dados.
const stores = new Map();
const { randomUUID } = require('node:crypto');
const { checkoutFixture } = require('./prova-parceiro-caixa-dados.cjs');
const { salesFixture } = require('./prova-parceiro-vendas.cjs');
const { storeFixture } = require('./prova-parceiro-loja.cjs');
const { buyFixture } = require('./prova-parceiro-comprar.cjs');
const { pickupFixtures } = require('./prova-parceiro-retiradas-dados.cjs');
const { deliveryFixtures } = require('./prova-parceiro-entregas-dados.cjs');
function initial(scenario) {
  const item = (size, qty = 1) => ({ tire_size: size, label: size, quantity: qty, tire_condition: 'meia_vida' });
  const items = [item('90/90-18'), item('80/100-14')];
  const photo = { id: '44444444-4444-4444-8444-444444444444', order_number: 'PED-0248', tire_size: '90/90-18', brand: null, photo_count: 0, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 282000).toISOString(), status: 'pending' };
  return {
    counterSales: new Map(),
    pickups: pickupFixtures(scenario),
    deliveries: deliveryFixtures(scenario),
    photos: scenario === 'fotos-duas' ? [
      { ...photo, photo_group_id: '66666666-6666-4666-8666-666666666666', customer_name: 'Carlos', tire_condition: 'meia_vida', brand: null },
      { ...photo, id: '77777777-7777-4777-8777-777777777777', tire_size: '80/100-14', photo_group_id: '66666666-6666-4666-8666-666666666666', customer_name: 'Carlos', tire_condition: 'meia_vida', brand: null },
    ] : ['avisos', 'foto'].includes(scenario) ? [{ ...photo, customer_name: 'Carlos', tire_condition: 'meia_vida', brand: null }] : [],
    waiting: ['esperando', 'fila'].includes(scenario) ? Array.from({ length: scenario === 'fila' ? 3 : 1 }, (_, index) => ({
      id: '55555555-5555-4555-8555-' + String(index + 1).padStart(12, '5'), revision: index + 1,
      items: index === 0 ? items : [item(index === 1 ? '100/90-18' : '110/90-17')],
      expires_at: new Date(Date.now() + 282000 + index * 8000).toISOString(),
    })) : [],
    stock: [
      { ...item('90/90-18'), stock_id: 'stock-0', checkout_stock_id: '71000000-0000-4000-8000-000000000001', item_name: 'Pneu 90/90-18', sale_price: 90, vehicle_type: 'motorcycle', brand: null, item_type: 'pneu', is_tracked: true, quantity_on_hand: 3, quantity_reserved: 2 },
      { ...item('80/100-14'), stock_id: 'stock-1', checkout_stock_id: '71000000-0000-4000-8000-000000000002', item_name: 'Pneu 80/100-14', sale_price: 75, vehicle_type: 'motorcycle', brand: 'Pirelli', tire_condition: 'novo', item_type: 'pneu', is_tracked: true, quantity_on_hand: 5, quantity_reserved: 0 },
      { ...item('100/90-18'), stock_id: 'stock-2', checkout_stock_id: '71000000-0000-4000-8000-000000000003', item_name: 'Pneu 100/90-18', sale_price: 110, vehicle_type: 'motorcycle', brand: null, item_type: 'pneu', is_tracked: true, quantity_on_hand: 2, quantity_reserved: 0 },
    ],
  };
}
function fixturePayload(req, url, input) {
  const token = String(req.headers.authorization || '');
  const scenario = token.startsWith('Bearer preview-only-') ? token.slice('Bearer preview-only-'.length).split(':')[0] : 'vazio';
  if (!stores.has(token)) stores.set(token, initial(scenario));
  const data = stores.get(token);
  const pathname = url.pathname;
  const store = storeFixture(req, url, input, data);
  if (store) return store;
  const checkout = checkoutFixture(req, url, input, data);
  if (checkout) return checkout;
  const sales = salesFixture(url, Array.from(data.counterSales.values(), entry => entry.receipt));
  if (sales) return sales;
  const buy = buyFixture(req, url, input, data);
  if (buy) return buy;
  if (pathname.endsWith('/confirmacoes-estoque')) return { enabled: true, rows: data.waiting };
  if (pathname.includes('/confirmacoes-estoque/') && req.method === 'POST') {
    data.waiting = data.waiting.filter(row => row.id !== pathname.split('/').at(-1));
    return { ok: true, status: input.available ? 'confirmed' : 'rejected' };
  }
  if (pathname.endsWith('/pedidos-foto')) return { enabled: true, photo_requests: data.photos };
  if (pathname.includes('/pedidos-foto/') && pathname.endsWith('/foto') && req.method === 'POST') {
    const id = pathname.split('/pedidos-foto/')[1].split('/')[0];
    const photo = data.photos.find(row => row.id === id);
    if (photo) { photo.status = 'answered'; photo.has_photo = true; photo.photo_count += 1; }
    return { ok: true, attached: true };
  }
  if (pathname.endsWith('/retiradas')) return { rows: data.pickups, service_catalog: [] };
  if (pathname.includes('/retiradas/') && ['POST', 'DELETE'].includes(req.method)) {
    data.pickups = data.pickups.filter(row => row.order_id !== pathname.split('/retiradas/')[1].split('/')[0]);
    return req.method === 'DELETE' ? { cancelled: true } : { retrieved: true };
  }
  if (pathname.endsWith('/operacao/entregas')) return { rows: data.deliveries, summary: {} };
  if (pathname.endsWith('/operacao/reposicao')) return scenario === 'avisos' || scenario === 'reposicao' ? {
    replenishment: { measure: '100/90-18', demand_count: 4, quantity_available: 10, period_days: 7,
      measures: [{ measure: '100/90-18', demand_count: 4, quantity_available: 10 },
        { measure: '90/90-18', demand_count: 3, quantity_available: 12 },
        { measure: '80/100-14', demand_count: 2, quantity_available: 8 }] },
    rows: [['100/90-18',10],['90/90-18',12],['80/100-14',8]].map(([measure,quantity_available]) =>
      ({ measure, brand: 'Pirelli', tire_condition: 'meia_vida', vehicle_type: 'motorcycle', quantity_available })),
  } : { replenishment: null, rows: [] };
  if (pathname.includes('/api/entregas/') && req.method === 'POST') {
    const row = data.deliveries.find(item => item.order_id === pathname.split('/').at(-1));
    if (row) { row.delivery_status = input.delivery_status; row.delivery_courier = input.delivery_courier; }
    return row ? { order_id: row.order_id, delivery_status: row.delivery_status } : { error: 'delivery_not_found' };
  }
  if (pathname.endsWith('/operacao/estoque')) return { rows: data.stock };
  if (pathname.includes('/operacao/estoque/') && pathname.endsWith('/saldo') && req.method === 'POST') {
    const row = data.stock.find(item => item.stock_id === pathname.split('/').at(-2));
    if (row) row.quantity_on_hand = Math.max(Number(row.quantity_reserved || 0), input.quantity_on_hand);
    return { changed: true, stock_id: row?.stock_id, quantity_on_hand: row?.quantity_on_hand };
  }
  if (pathname.endsWith('/operacao/estoque/itens') && req.method === 'POST') {
    const row = { ...input, stock_id: 'stock-' + data.stock.length, checkout_stock_id: randomUUID(), item_type: 'pneu', is_tracked: true, quantity_reserved: 0 };
    data.stock.push(row); return { stock_id: row.stock_id };
  }
  return null;
}
module.exports = { fixturePayload };
