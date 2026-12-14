// Painel real, arquivos locais e respostas sintéticas. Toda a rede é interceptada.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.FAREJADOR_PLAYWRIGHT_MODULE || 'playwright');
async function verify(page, width, access, includeFields) {
  const errors = [];
  const directory = path.resolve('parceiro/public');
  const permissions = { resumo: true, faturamento: true, ...access };
  const data = { sales_month: '350.00', orders_month: 2 };
  if (includeFields) Object.assign(data, {
    stock_items: 2, low_stock_items: 1, open_receivables_total: 50, purchases_month: 0,
    pending_cost_items_month: 0, cogs_month: 100, expenses_month: 50, estimated_result_month: 200,
    cash_in_month: 300, cash_out_month: 150, cash_net_month: 150, net_future_position: 120,
  });
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(3800);
  await page.addInitScript(() => {
    sessionStorage.setItem('farejador_partner_token_meier', 'ps_' + 'c'.repeat(64));
  });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== 'http://localhost') return route.abort();
    const part = url.pathname.replace(/^\/parceiro\/meier\//, '');
    if (part.startsWith('api/')) {
      const json = {
        'api/me': { role: 'funcionario', permissions, slug: 'meier', unit_name: 'Loja Méier', display_name: 'Maria' },
        'api/resumo': { rows: [data] },
        'api/fluxo-caixa': { rows: [{ overdue_in: 0, overdue_out: 0 }] },
        'api/estoque': { rows: [{ id: '1', available_quantity: 10, quantity: 10, item_name: 'Pneu' }] },
      }[part] || { rows: [] };
      return route.fulfill({ json });
    }
    const file = path.resolve(directory, part.replace(/^\//, '') || 'index.html');
    if (!file.startsWith(directory + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.goto('http://localhost/parceiro/meier/');
  const summary = page.locator(width <= 768 ? '.mobile-summary-owner' : '.desktop-summary');
  await summary.getByText(/350,00/).first().waitFor();
  const active = async label => (await summary.getByText(label, { exact: true }).count()) > 0;
  assert.equal(await active('Estoque atual'), !!permissions.estoque && includeFields);
  assert.equal(await active('Dinheiro da loja'), !!permissions.financeiro && includeFields);
  assert.equal(await active('A receber'), !!permissions.financeiro && includeFields);
  assert.equal(await active('Comissões'), false);
  if (permissions.financeiro && width > 768) {
    await page.locator('.pos-nav-item').filter({ hasText: 'Financeiro' }).first().click();
    await page.getByText('Financeiro do parceiro').waitFor();
    assert.equal(await page.locator('#chartFinanceRevenuePos').count(), 1);
    assert.equal(await page.locator('#chartFinanceCostsPos').count(), !!permissions.ver_margem && includeFields ? 1 : 0);
    assert.equal(await page.getByText('Compras do mês').count(), includeFields ? 1 : 0);
    assert.equal(await page.getByText('Saúde da loja').count(), permissions.ver_margem && permissions.estoque && includeFields ? 1 : 0);
  }
  assert.deepEqual(errors, []);
}

test('Indicadores do clássico respeitam o perfil e os campos recebidos', async t => {
  const browser = await chromium.launch({ channel: process.env.FAREJADOR_BROWSER_CHANNEL || 'msedge', headless: true });
  try {
    const full = { estoque: true, financeiro: true, ver_margem: true };
    for (const [name, width, access, fields] of [
      ['celular sem financeiro nem estoque', 390, {}, true],
      ['tablet com campos incompletos', 768, full, false],
      ['computador sem acesso à margem', 1366, { financeiro: true }, true],
      ['computador com campos incompletos', 1366, full, false],
      ['computador completo', 1366, full, true],
    ]) {
      await t.test(name, async () => {
        const page = await browser.newPage({ viewport: { width, height: 960 }, locale: 'pt-BR', serviceWorkers: 'block' });
        try { await verify(page, width, access, fields); } finally { await page.close(); }
      });
    }
  } finally { await browser.close(); }
});
