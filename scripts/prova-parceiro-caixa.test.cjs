// Executar com node --test scripts/prova-parceiro-caixa.test.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { fixturePayload } = require('./prova-parceiro-dados.cjs');

function session(access = 'vendas') {
  const authorization = 'Bearer preview-only-esperando:' + access + ':' + randomUUID();
  return (route, body) => fixturePayload({ method: body ? 'POST' : 'GET', headers: { authorization } },
    new URL('/parceiro/meier/api/' + route, 'http://localhost'), body);
}

function venda(api) {
  const catalog = api('produtos').rows;
  assert.ok(catalog.every(row => /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(row.stock_id)));
  const product = catalog.find(row => row.sale_price === 75);
  return { idempotency_key: randomUUID(), source_tag: 'walkin_balcao', payment_status: 'received',
    payment_method: 'Pix', received_amount: 150, fulfillment_mode: 'pickup',
    items: [{ partner_stock_id: product.stock_id, quantity: 2, reference_unit_price: 75, unit_price: 75 }] };
}

test('venda de duas peças mantém uma baixa e um recibo após repetição e preserva o estoque da outra sessão', () => {
  const api = session(), other = session();
  const input = venda(api);
  const before = api('minhas-vendas').summary;
  const saved = api('vendas', input);
  assert.deepEqual(api('vendas', input), saved);
  assert.deepEqual(api('vendas/por-chave/' + input.idempotency_key), { found: true, ...saved });
  const history = api('minhas-vendas');
  assert.equal(history.summary.revenue, before.revenue + 150);
  assert.equal(history.summary.sales_count, before.sales_count + 1);
  assert.equal(history.sales[0].order_id, saved.order_id);
  assert.equal(api('minhas-vendas/' + saved.order_id).items[0].quantity, 2);
  assert.equal(other('vendas/por-chave/' + input.idempotency_key).found, false);
  assert.equal(other('operacao/estoque').rows.find(row => row.stock_id === 'stock-1').quantity_on_hand, 5);
  assert.equal(api('operacao/estoque').rows.find(row => row.stock_id === 'stock-1').quantity_on_hand, 3);
  api('operacao/estoque/stock-1/saldo', { quantity_on_hand: 8 });
  assert.equal(api('produtos').rows.find(row => row.stock_id === input.items[0].partner_stock_id).quantity_on_hand, 8);
  assert.throws(() => api('vendas', { ...input, received_amount: 100 }), {statusCode: 409});
});

test('recusa vendas por perfil, por identificador inválido e por saldo insuficiente sem alterar o estoque', () => {
  const api = session(), limited = session('retiradas');
  const input = venda(api), item = input.items[0];
  assert.throws(() => limited('vendas', input), {statusCode: 403});
  assert.throws(() => api('vendas', { ...input, items: [{ ...item, partner_stock_id: 'stock-1' }] }), {statusCode: 400});
  assert.throws(() => api('vendas', { ...input, items: [item, { ...item, quantity: 6 }] }), {statusCode: 422});
  assert.equal(api('vendas/por-chave/' + input.idempotency_key).found, false);
  assert.equal(api('produtos').rows.find(row => row.stock_id === item.partner_stock_id).quantity_on_hand, 5);
});
