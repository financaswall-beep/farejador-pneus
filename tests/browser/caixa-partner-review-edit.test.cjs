// Rode contra scripts/prova-parceiro-inicio.cjs. Os dados são fictícios e o POST de venda é bloqueado.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.FAREJADOR_PLAYWRIGHT_MODULE || 'playwright');
const base = 'http://127.0.0.1:' + (process.env.PARTNER_PREVIEW_PORT || '8765');

async function checarBotaoDeIcone(botao) {
  assert(await botao.locator('svg').isVisible(), 'o ícone precisa estar visível');
  const box = await botao.boundingBox();
  assert(box && box.width >= 44 && box.height >= 44, 'área de toque de ' + await botao.getAttribute('aria-label') + ' ' + JSON.stringify(box));
}

async function conferirValor(campo, esperado) {
  assert.equal((await campo.innerText()).replace(/\s+/g, ' ').trim(), 'R$ ' + esperado);
}

async function exercitarCarrinho(page, podeNegociar = true) {
  let reservedPirelli = 2;
  let envios = 0;
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== base) return route.abort();
    if (req.method() === 'GET' && url.pathname === '/parceiro/meier/api/me') {
      const response = await route.fetch();
      const { modules, ...identity } = await response.json();
      return route.fulfill({response, json: { ...identity, permissions: { ...modules, negociar_preco: podeNegociar } }});
    }
    if (req.method() === 'GET' && url.pathname === '/parceiro/meier/api/produtos') {
      const response = await route.fetch();
      const catalog = await response.json();
      for (const row of catalog.rows) {
        if (row.tire_size === '80/100-14') {
          row.quantity_on_hand = 14;
          row.quantity_reserved = reservedPirelli;
        }
        if (row.tire_size === '100/90-18') row.is_tracked = false;
      }
      return route.fulfill({response, json: catalog});
    }
    if (req.method() === 'POST' && /\/api\/(?:caixa\/)?vendas\/?$/.test(url.pathname)) {
      envios++;
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(base + '/_preview/parceiro?acesso=vendas&cenario=vazio#balcao');
  await page.locator('#checkout-add-item').click();
  const catalogo = page.locator('#checkout-picker');
  for (const medida of ['80/100-14', '100/90-18']) {
    await catalogo.locator('.catalog-product').filter({hasText: medida}).locator('.catalog-add').click();
  }
  await catalogo.locator('#checkout-picker-done').click();

  const itens = page.locator('#checkout-lines .co-line');
  const primeiro = itens.filter({ hasText: '80/100-14' });
  const segundo = itens.filter({ hasText: '100/90-18' });
  const total = page.locator('#checkout-total');
  const revisar = page.locator('#checkout-review-button');
  const editar = primeiro.getByRole('button', { name: /Editar preço de .*80\/100-14/ });
  const excluir = primeiro.getByRole('button', { name: /Remover .*80\/100-14/ });
  assert.equal(await itens.count(), 2);
  assert(await primeiro.getByText('Preço unitário', {exact:true}).isVisible());
  assert(await primeiro.getByText('Quantidade', {exact:true}).isVisible());
  assert(await primeiro.getByText('Subtotal do item', {exact:true}).isVisible());
  const saldo = primeiro.locator('.pc-line-stock');
  assert(await saldo.getByText('Disponíveis na loja', {exact:true}).isVisible());
  assert(await saldo.getByText('12 un.', {exact:true}).isVisible());
  assert.match(await segundo.locator('.pc-line-stock').innerText(), /Sem controle de estoque/);
  if (!podeNegociar) {
    assert.equal(await itens.locator('.co-line-price').count(), 0);
    await checarBotaoDeIcone(excluir);
    await excluir.click();
    await conferirValor(total, '110,00');
    await revisar.click();
    const modal = page.locator('#checkout-review-modal');
    assert.equal(await modal.locator('input').count(), 0);
    assert(await modal.locator('#checkout-confirm-button').isEnabled());
    await conferirValor(modal.locator('[data-checkout-review-total]'), '110,00');
    assert(await modal.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(envios, 0);
    return;
  }
  await checarBotaoDeIcone(editar);
  await checarBotaoDeIcone(excluir);
  assert(await itens.evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1)));
  await conferirValor(total, '185,00');

  await primeiro.getByRole('button', {name:/Aumentar quantidade/}).click();
  await conferirValor(primeiro.locator('.co-line-total'), '150,00');
  assert(await primeiro.getByText(/^R\$\s*75,00$/).isVisible());
  await conferirValor(segundo.locator('.co-line-total'), '110,00');
  await conferirValor(total, '260,00');

  assert(await saldo.getByText('12 un.', {exact:true}).isVisible());
  const dialogo = page.locator('#checkout-price-dialog');
  const preco = dialogo.locator('input');
  const aplicar = dialogo.getByRole('button', {name:'Aplicar preço', exact:true});
  await editar.click();
  await preco.fill('0');
  assert(await aplicar.isDisabled());
  await preco.fill('69,90');
  await dialogo.getByRole('button', {name:'Cancelar', exact:true}).click();
  await conferirValor(primeiro.locator('.co-line-total'), '150,00');
  await conferirValor(total, '260,00');
  await editar.click();
  assert.equal(await preco.inputValue(), '75,00');
  await preco.fill('69,90');
  await aplicar.click();
  await conferirValor(primeiro.locator('.co-line-total'), '139,80');
  assert(await primeiro.getByText(/^R\$\s*69,90$/).isVisible());
  await conferirValor(segundo.locator('.co-line-total'), '110,00');
  await conferirValor(total, '249,80');

  // Uma reserva feita fora do Balcão muda o saldo e preserva a venda em edição.
  reservedPirelli = 6;
  await page.locator('#checkout-add-item').click();
  await catalogo.locator('.catalog-product').filter({hasText:'80/100-14'}).locator('.catalog-stock').filter({hasText:/8/}).waitFor();
  await page.locator('#checkout-picker-done').click();
  await saldo.getByText('8 un.', {exact:true}).waitFor();
  assert(await primeiro.getByText(/^R\$\s*69,90$/).isVisible());
  await conferirValor(primeiro.locator('.co-line-total'), '139,80');
  await revisar.click();
  const review = page.locator('#checkout-review-modal');
  assert.equal(await review.locator('.checkout-review-line').count(), 2);
  await conferirValor(review.locator('[data-checkout-review-total]'), '249,80');
  assert(await review.locator('#checkout-confirm-button').isEnabled());
  assert(await review.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await review.getByRole('button', {name:'Editar venda', exact:true}).click();
  assert(await review.isHidden());
  await conferirValor(total, '249,80');

  await excluir.click();
  assert.equal(await primeiro.count(), 0);
  assert.equal(await itens.count(), 1);
  await conferirValor(segundo.locator('.co-line-total'), '110,00');
  await conferirValor(total, '110,00');
  await revisar.click();
  assert.equal(await review.locator('.checkout-review-line').count(), 1);
  await conferirValor(review.locator('[data-checkout-review-total]'), '110,00');
  await review.getByRole('button', {name:'Editar venda', exact:true}).click();
  await segundo.getByRole('button', {name:/Remover .*100\/90-18/}).click();
  assert.equal(await itens.count(), 0);
  assert(await page.locator('#checkout-empty-cart').isVisible());
  assert(await revisar.isDisabled());
  await conferirValor(total, '0,00');
  await page.locator('#checkout-add-item').click();
  await catalogo.locator('[data-catalog-type="service"]').click();
  await catalogo.locator('.catalog-product').filter({hasText:'Montagem de pneu'}).locator('.catalog-add').click();
  await page.locator('#checkout-picker-done').click();
  const servico = itens.filter({hasText:'Montagem de pneu'});
  assert(await servico.isVisible());
  assert.equal(await servico.locator('.pc-line-stock').count(), 0);
  assert.equal(envios, 0);
}

test('editar o preço e excluir itens do Balcão afetam apenas o item escolhido e atualizam a revisão', async t => {
  const browser = await chromium.launch({ channel: process.env.FAREJADOR_BROWSER_CHANNEL || 'msedge', headless:true });
  try {
    for (const [width, height] of [[390,844], [820,1180]]) {
      await t.test('Preço da loja sem negociação em ' + width + ' × ' + height, async () => {
        const page = await browser.newPage({ viewport:{ width, height }, hasTouch:true, locale:'pt-BR', serviceWorkers:'block' });
        try { await exercitarCarrinho(page, false); } finally { await page.close(); }
      });
    }
    for (const [width, height, hasTouch] of [[320,640,true], [390,844,true], [820,1180,true], [1440,900,false]]) {
      await t.test(width + ' × ' + height, async () => {
        const page = await browser.newPage({ viewport:{ width, height }, hasTouch, locale:'pt-BR', serviceWorkers:'block' });
        try { await exercitarCarrinho(page); } finally { await page.close(); }
      });
    }
  } finally { await browser.close(); }
});
