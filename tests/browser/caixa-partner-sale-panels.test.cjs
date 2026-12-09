// Com a prévia de scripts/prova-parceiro-inicio.cjs rodando, execute com node --test.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require(process.env.FAREJADOR_PLAYWRIGHT_MODULE || 'playwright');
const base = 'http://127.0.0.1:' + (process.env.PARTNER_PREVIEW_PORT || '8765');

async function exercitarTelas(page) {
  let vendasEnviadas = 0;
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== base) return route.abort();
    if (req.method() === 'POST' && /^\/parceiro\/[^/]+\/api\/vendas\/?$/.test(url.pathname)) {
      vendasEnviadas++;
      return route.abort();
    }
    return route.continue();
  });

  await page.goto(base + '/_preview/parceiro?acesso=vendas&cenario=vazio#balcao');
  const cliente = page.locator('#checkout-customer-button');
  const form = page.locator('#checkout-customer-form');
  await cliente.click();
  await form.getByLabel('Nome', { exact: true }).fill('Joana Teste');
  await form.getByLabel(/Telefone/).fill('21900000000');
  await form.getByRole('button', { name: 'Salvar cliente' }).click();
  assert.match(await cliente.innerText(), /Joana Teste/);
  await cliente.click();
  assert.equal(await form.getByLabel(/Telefone/).inputValue(), '(21) 90000-0000');
  await form.getByLabel('Nome', { exact: true }).fill('Edição descartada');
  await form.getByRole('button', { name: 'Voltar', exact: true }).click();
  assert.match(await cliente.innerText(), /Joana Teste/);

  const abrirCatalogo = page.getByRole('button', { name: /Adicionar item/ });
  await abrirCatalogo.click();
  const catalogo = page.getByRole('dialog', { name: 'Adicionar item' });
  await catalogo.getByRole('searchbox').fill('80/100-14');
  const produto = catalogo.locator('.catalog-product').filter({ hasText: '80/100-14' }).first();
  await produto.locator('.catalog-add').click();
  await produto.getByRole('button', { name: 'Adicionar uma unidade' }).click();
  assert.match(await catalogo.locator('#checkout-picker-count').innerText(), /2 itens/);
  assert.match(await catalogo.locator('#checkout-picker-total').innerText(), /150,00/);
  await catalogo.getByRole('button', { name: 'Voltar à venda' }).click();
  assert.match(await page.locator('#checkout-total').innerText(), /150,00/);
  await abrirCatalogo.click();
  assert.match(await catalogo.locator('#checkout-picker-count').innerText(), /2 itens/);
  await catalogo.getByRole('button', { name: 'Fechar produtos' }).click();

  await page.locator('#partner-home-sales').click();
  const venda = page.locator('#sales-list .sale-card').first();
  const valor = await venda.locator('.sale-amount').innerText();
  await venda.getByRole('button', { name: /Ver detalhes/ }).click();
  const detalhe = page.locator('#receipt-modal');
  const total = detalhe.locator('.pr-total strong');
  await total.waitFor();
  assert.equal((await total.innerText()).trim(), valor.trim());
  assert(await detalhe.getByRole('heading', { name: 'Minha comissão' }).isVisible());
  await detalhe.getByRole('button', { name: 'Voltar para Vendas' }).click();
  assert(await venda.isVisible());
  await page.locator('#partner-home-cash').click();
  assert.match(await cliente.innerText(), /Joana Teste/);
  assert.match(await page.locator('#checkout-total').innerText(), /150,00/);
  assert.equal(vendasEnviadas, 0);
}

test('O vendedor edita o carrinho e consulta uma venda sem perder os dados nem finalizar uma nova venda', async t => {
  const browser = await chromium.launch({ channel: process.env.FAREJADOR_BROWSER_CHANNEL || 'msedge', headless: true });
  try {
    for (const [width, height] of [[390, 844], [820, 1180]]) {
      await t.test(width + ' × ' + height, async () => {
        const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, locale: 'pt-BR' });
        try { await exercitarTelas(page); } finally { await page.close(); }
      });
    }
  } finally { await browser.close(); }
});
