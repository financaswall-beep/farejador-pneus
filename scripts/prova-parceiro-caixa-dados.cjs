// Simula apenas o caixa da loja de demonstração, em memória por sessão.
const { randomUUID } = require('node:crypto');

const service = { checkout_stock_id: '71000000-0000-4000-8000-000000000004', item_name: 'Montagem de pneu', item_type: 'servico',
  is_tracked: false, sale_price: 25, quantity_on_hand: 0, quantity_reserved: 0 };

function fail(statusCode, code) {
  throw Object.assign(new Error(code), { statusCode });
}

function checkoutFixture(req, url, input, data) {
  const resource = url.pathname.replace(/^\/parceiro\/meier\/api\//, '');
  if (resource !== 'produtos' && resource !== 'vendas' && !resource.startsWith('vendas/por-chave/')) return null;
  const bearer = String(req.headers.authorization || '');
  if (!bearer.startsWith('Bearer preview-only-')) fail(401, 'invalid_session');
  if (bearer.split(':')[1] === 'retiradas') fail(403, 'screen_forbidden');
  const catalog = [...data.stock, service];
  if (req.method === 'GET' && resource === 'produtos') {
    // A tela de estoque antiga usa aliases locais. O checkout real recebe UUIDs.
    return { rows: catalog.map(({ checkout_stock_id, ...item }) => ({ ...item, stock_id: checkout_stock_id })) };
  }
  if (req.method === 'GET' && resource.startsWith('vendas/por-chave/')) {
    const stored = data.counterSales.get(decodeURIComponent(resource.slice('vendas/por-chave/'.length)));
    return stored ? { found: true, order_id: stored.receipt.order_id, status: stored.receipt.status } : { found: false };
  }
  if (req.method !== 'POST' || resource !== 'vendas') return null;
  const key = input?.idempotency_key;
  if (typeof key !== 'string' || key.length < 8 || key.length > 120) fail(400, 'invalid_key');
  const signature = JSON.stringify(input);
  const prior = data.counterSales.get(key);
  if (prior) {
    if (prior.signature !== signature) fail(409, 'partner_sale_idempotency_conflict');
    return { order_id: prior.receipt.order_id, status: prior.receipt.status };
  }
  if (!['Dinheiro','Pix','Cartão'].includes(input.payment_method) || input.payment_status !== 'received'
    || input.source_tag !== 'walkin_balcao' || input.fulfillment_mode !== 'pickup'
    || !Array.isArray(input.items) || input.items.length === 0) fail(400, 'invalid_sale');
  const deductions = new Map();
  const items = input.items.map(line => {
    if (typeof line?.partner_stock_id !== 'string'
      || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(line.partner_stock_id)) fail(400, 'invalid_stock_id');
    const row = catalog.find(product => product.checkout_stock_id === line.partner_stock_id);
    if (!row || !Number.isInteger(line.quantity) || line.quantity < 1 || !Number.isFinite(line.unit_price)
      || line.unit_price <= 0 || !Number.isSafeInteger(Math.round(line.unit_price * 100))
      || !Number.isFinite(row.sale_price) || row.sale_price <= 0) fail(422, 'invalid_item');
    if (line.reference_unit_price !== row.sale_price) fail(409, 'partner_sale_price_changed');
    if (row.is_tracked) {
      const quantity = (deductions.get(row) || 0) + line.quantity;
      if (quantity > row.quantity_on_hand - row.quantity_reserved) fail(422, 'partner_stock_insufficient');
      deductions.set(row, quantity);
    }
    return { product_name: row.item_name, quantity: line.quantity, reference_unit_price: row.sale_price,
      unit_price: line.unit_price, line_total: Math.round(line.unit_price * 100) * line.quantity / 100,
      item_kind: row.item_type, tire_size: row.tire_size || null, vehicle_type: row.vehicle_type || null, discount_amount: 0 };
  });
  const totalCents = items.reduce((sum, item) => sum + Math.round(item.line_total * 100), 0);
  if (!Number.isSafeInteger(totalCents) || totalCents !== Math.round(input.received_amount * 100)) fail(422, 'invalid_total');
  const receipt = { order_id: randomUUID(), order_number: 'DEMO-' + (data.counterSales.size + 1),
    status: 'confirmed', created_at: new Date().toISOString(), total_amount: totalCents / 100,
    payment_method: input.payment_method, customer_name: input.customer_name || null,
    seller_name: 'João Meier', items, items_quantity: items.reduce((sum, line) => sum + line.quantity, 0),
    item_summary: items.map(item => item.product_name).join(', '), item_kind: items[0].item_kind,
    commission_amount: 0, commission_kind: 'none', source_tag: 'walkin_balcao' };
  for (const [row, quantity] of deductions) row.quantity_on_hand -= quantity;
  data.counterSales.set(key, { receipt, signature });
  return { order_id: receipt.order_id, status: receipt.status };
}
module.exports = { checkoutFixture };
