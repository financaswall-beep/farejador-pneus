// Com o servidor fictício de scripts/prova-parceiro-inicio.cjs rodando:
// node --test tests/browser/caixa-partner-orders-layout.test.cjs
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require(process.env.FAREJADOR_PLAYWRIGHT_MODULE || 'playwright');
const base = 'http://127.0.0.1:' + (process.env.PARTNER_PREVIEW_PORT || '8765');

async function geometry(page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    const el = sel => document.querySelector(sel);
    const rect = sel => {
      const { x, y, width, height } = el(sel).getBoundingClientRect();
      return [x, y, width, height].map(Math.round);
    };
    return {
      shell: rect('.caixa-app'),
      header: rect('.ph-header-bar'),
      nav: rect('.ph-nav'),
      storeFont: getComputedStyle(el('.ph-store')).fontSize,
      menuFont: getComputedStyle(el('.ph-nav button[aria-current=page]')).fontSize,
    };
  });
}

test('Pedidos mantém as dimensões de Balcão e Vendas em celular e tablet', async () => {
  const browser = await chromium.launch({ channel: process.env.FAREJADOR_BROWSER_CHANNEL || 'msedge', headless: true });
  try {
    for (const [width, height, hasTouch] of [[360, 760, true], [390, 844, true], [820, 1180, true], [820, 1180, false]]) {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch });
      try {
        await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
        await page.goto(base + '/_preview/parceiro?acesso=vendas&cenario=vazio#balcao');
        await page.locator('#checkout-add-item').waitFor();
        const expected = await geometry(page);
        assert.equal(expected.shell[2], width);
        for (const [tab, view] of [['orders', '.ps-home--idle'], ['sales', '#sales-panel'], ['orders', '.ps-home--idle']]) {
          await page.locator('#partner-home-' + tab).click();
          await page.locator(view).waitFor();
          assert.deepEqual(await geometry(page), expected, 'geometria de ' + tab + ' em ' + width + '×' + height);
          assert.equal(await page.locator('#partner-home-screen').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
          assert.equal(await page.locator('#partner-home-' + tab).getAttribute('aria-current'), 'page');
        }
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
});
