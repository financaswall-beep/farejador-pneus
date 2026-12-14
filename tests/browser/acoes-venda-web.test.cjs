// Exercita as duas interfaces reais com API local fictícia e toda a rede interceptada.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.FAREJADOR_PLAYWRIGHT_MODULE || 'playwright');

async function verify(page, modern, canNegotiate, canCancel) {
  const errors = [], writes = [];
  const permissions = { vendas: true, minhas_vendas: true, negociar_preco: canNegotiate, cancelar_vendas: canCancel };
  const product = { stock_id: 'pneu', item_name: 'Pneu', item_type: 'pneu', tire_size: '80/100-14',
    quantity_on_hand: 10, quantity_reserved: 0, quantity_available: 10, sale_price: 75 };
  const row = { status: 'confirmed', order_id: 'teste', payment_status: 'received', payment_method: 'Pix',
    customer_name: 'Cliente fictício', created_at: new Date().toISOString(), fulfillment_mode: 'pickup',
    received_amount: 75, total_amount: 75, items: [{...product, quantity: 1, unit_price: 75}] };
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(enabled => {
    sessionStorage.setItem('farejador_partner_token_meier', 'ps_' + 'c'.repeat(64));
    if (enabled) sessionStorage.setItem('farejador_panel_workplace', JSON.stringify({
      kind: 'partner', slug: 'meier', modern_panel_enabled: true, id: 'partner:meier', name: 'Loja Méier',
    }));
  }, modern);
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== 'http://localhost') return route.abort();
    if (req.method() !== 'GET') {
      writes.push(req.method() + ' ' + url.pathname);
      return route.abort();
    }
    if (url.pathname.startsWith('/parceiro/meier/api/')) {
      const json = {
        me: { role: 'funcionario', permissions, modern_panel_enabled: modern, slug: 'meier',
          unit_name: 'Loja Méier', display_name: 'Maria', sale_recovery_scope: 'a'.repeat(64) },
        produtos: { rows: [product] }, vendas: { rows: [row] }, 'vendas/vendedores': { can_assign: false, sellers: [] },
      }[url.pathname.slice('/parceiro/meier/api/'.length)] || { rows: [] };
      return route.fulfill({ json });
    }
    const shared = /^\/(contrato-equipe|convites-unidades|venda-pendente|login-unidades|filiais|configuracao-loja)\.(css|js)$/.test(url.pathname);
    const root = path.resolve(modern && !shared ? 'painel/public' : 'parceiro/public');
    const name = url.pathname.replace(/^\/(?:admin\/painel\/?|parceiro\/meier\/)?/, '') || 'index.html';
    const file = path.resolve(root, name);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
    return route.fulfill({ path: file });
  });

  await page.goto('http://localhost' + (modern ? '/admin/painel' : '/parceiro/meier/'));
  if (modern) {
    const sale = page.getByRole('button', { name: 'Nova venda', exact: true });
    await sale.waitFor();
    await page.getByText('Cliente fictício', { exact: true }).filter({ visible: true }).first().waitFor();
    assert.equal(await page.getByRole('button', { name: 'Cancelar', exact: true }).count(), canCancel ? 1 : 0);
    await sale.click();
    await page.getByRole('button', { name: /80\/100-14/ }).click();
    const price = page.locator('input[x-model="item.unit_price"]:visible');
    assert.equal(await price.isEditable(), canNegotiate);
    assert.equal(await price.inputValue(), '75');
    const discount = page.locator('input[x-model="partnerVendas.form.discount_amount"]');
    assert.equal(await discount.isVisible(), canNegotiate);
    assert.equal(await discount.isDisabled(), !canNegotiate);
  } else {
    await page.locator('.pos-product-card:visible').first().click();
    const discount = page.locator('.pos-discount-input input');
    assert.equal(await discount.isVisible(), canNegotiate);
    assert.equal(await discount.isDisabled(), !canNegotiate);
    const clear = page.getByRole('button', { name: 'Limpar carrinho' });
    await clear.click();
    assert(await clear.isDisabled());
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
}

test('Ação de venda com permissões independentes nos painéis web da loja', async t => {
  const browser = await chromium.launch({ channel: process.env.FAREJADOR_BROWSER_CHANNEL || 'msedge', headless: true });
  try {
    for (const [modern, width, negotiate, cancel] of [
      [true, 390, false, true], [true, 1366, true, false], [true, 1366, false, false],
      [false, 1366, false, true], [false, 1366, true, false],
    ]) {
      await t.test((modern ? 'Moderno ' : 'Clássico ') + width + ', negociar ' + negotiate + ', cancelar ' + cancel, async () => {
        const page = await browser.newPage({ viewport: { width, height: 960 }, locale: 'pt-BR', serviceWorkers: 'block' });
        try { await verify(page, modern, negotiate, cancel); } finally { await page.close(); }
      });
    }
  } finally { await browser.close(); }
});
