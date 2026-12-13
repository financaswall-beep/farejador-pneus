// Somente contra scripts/prova-parceiro-inicio.cjs. Nenhuma venda sai do navegador.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.FAREJADOR_PLAYWRIGHT_MODULE || 'playwright');
const base = 'http://127.0.0.1:' + (process.env.PARTNER_PREVIEW_PORT || '8765');
const seller = { id: '71000000-0000-4000-8000-000000000009', name: 'Ana Santos' };

async function exercise(page) {
  const sends = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== base) return route.abort();
    if (url.pathname.endsWith('/vendas/vendedores')) {
      return route.fulfill({ json: { can_assign: true, sellers: [seller] } });
    }
    if (url.pathname.includes('/vendas/por-chave/')) return route.fulfill({ json: { found: false } });
    if (req.method() === 'POST' && url.pathname.endsWith('/api/vendas')) {
      sends.push(req.postDataJSON());
      if (sends.length === 1) return route.abort();
      return route.fulfill({ json: { order_id: 'teste', status: 'paid' } });
    }
    return route.continue();
  });

  await page.goto(base + '/_preview/parceiro?acesso=dono&cenario=vazio#balcao');
  const select = page.getByRole('combobox', { name: 'Vendedor' });
  await select.waitFor();
  assert.equal(await select.inputValue(), '');
  const rect = await select.boundingBox();
  assert(rect.height >= 44 && rect.x >= 0 && rect.x + rect.width <= page.viewportSize().width);
  await select.selectOption(seller.id);
  await page.locator('#partner-home-sales').click();
  assert.equal(await select.isVisible(), false);
  await page.locator('#partner-home-cash').click();
  await select.waitFor();
  assert.equal(await select.inputValue(), seller.id);
  await page.locator('#checkout-add-item').click();
  await page.locator('#checkout-picker .catalog-product').filter({ hasText: '80/100-14' }).locator('.catalog-add').click();
  await page.locator('#checkout-picker-done').click();
  const review = page.locator('#checkout-review-button');
  const modal = page.locator('#checkout-review-modal');
  const confirm = page.locator('#checkout-confirm-button');
  if (page.viewportSize().width === 820) {
    const box = await review.boundingBox(), bar = await page.locator('#partner-home-cash').boundingBox();
    assert(box.y + box.height < bar.y, 'A revisão não pode ficar sob o menu do tablet.');
  }
  await review.click();
  const meta = modal.locator('.checkout-review-meta');
  assert.match(await meta.innerText(), /Vendedor\s*Ana Santos/i);
  assert.match(await meta.innerText(), /Operador\s*João Meier/i);
  await confirm.click();
  await modal.getByRole('button', { name: /verificar venda/i }).waitFor();
  assert.equal(sends[0].seller_token_id, seller.id);
  await page.reload();
  await select.waitFor();
  assert.equal(await select.inputValue(), seller.id);
  assert(await select.isDisabled());
  await review.click();
  assert.match(await meta.innerText(), /Ana Santos/);
  await confirm.click();
  await modal.waitFor({ state: 'hidden' });
  await select.waitFor();
  assert.equal(await select.inputValue(), '');
  assert(await select.isEnabled());
  assert.equal(sends.length, 2);
  assert.deepEqual(sends[0], sends[1]);
  assert.deepEqual(errors, []);
}

test('Atribuição mostra o vendedor, mantém o operador e preserva a tentativa após falha', async t => {
  const browser = await chromium.launch({ channel: process.env.FAREJADOR_BROWSER_CHANNEL || 'msedge', headless: true });
  try {
    for (const [width, height] of [[390, 844], [820, 1180], [1180, 820]]) {
      await t.test(width + ' × ' + height, async () => {
        const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, locale: 'pt-BR' });
        try { await exercise(page); } finally { await page.close(); }
      });
    }
  } finally { await browser.close(); }
});
