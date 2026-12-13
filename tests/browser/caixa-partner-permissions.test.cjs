// Execute com a prévia local de scripts/prova-parceiro-inicio.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const sharp = require('sharp');
const { chromium } = require(process.env.FAREJADOR_PLAYWRIGHT_MODULE || 'playwright');
const base = 'http://127.0.0.1:' + (process.env.PARTNER_PREVIEW_PORT || '8765');
const member = { id: 'funcionario', label: 'João Silva', job_role: 'vendedor', username: 'joao' };

async function checkLayout(page, width) {
  await page.evaluate(() => document.fonts.ready);
  const layout = await page.locator('.ps-access-page').evaluate(el => ({
    overflow: [el, ...el.querySelectorAll('label,button,.ps-access-copy')].filter(x => x.scrollWidth > x.clientWidth + 1).map(x => x.className),
    save: el.querySelector('button[type="submit"]').getBoundingClientRect().bottom,
    width: el.getBoundingClientRect().width,
  }));
  assert.deepEqual(layout.overflow, []);
  assert(layout.width > width * 0.88, JSON.stringify(layout));
  if (width >= 390) assert(layout.save <= page.viewportSize().height, JSON.stringify(layout));
}

async function exercise(page, width) {
  const errors = [];
  const photo = width === 768 ? await sharp({ create: { width: 90, height: 90, channels: 3, background: '#075337' } }).webp().toBuffer() : null;
  let saved;
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', route => {
    const req = route.request(), target = new URL(req.url());
    if (target.origin !== base) return route.abort();
    if (target.pathname.endsWith('/api/funcionarios')) return route.fulfill({ json: { rows: [member] } });
    if (target.pathname.endsWith('/funcionarios/funcionario/foto')) {
      if (!req.headers().authorization) errors.push('Foto sem autenticação');
      if (photo) return route.fulfill({ contentType: 'image/webp', body: photo });
      return route.fulfill({ status: 204 });
    }
    if (target.pathname.endsWith('/funcionarios/funcionario/config')) return route.fulfill({
      json: { permissions: { vendas: true, minhas_vendas: true, pedidos: true } },
    });
    if (target.pathname.endsWith('/funcionarios/funcionario/permissoes') && req.method() === 'PUT') {
      saved = req.postDataJSON();
      return route.fulfill({ json: { permissions: saved } });
    }
    return route.continue();
  });
  await page.goto(base + '/_preview/parceiro?acesso=dono#minha-loja');
  await page.getByRole('button', { name: /^Funcionários/ }).tap();
  await page.getByRole('button', { name: member.label }).tap();
  const access = key => page.locator('.ps-access-form input[name="' + key + '"]');
  await access('vendas').waitFor();
  assert(await access('minhas_vendas').isChecked());
  assert(!await access('faturamento').isChecked());
  assert(!await access('comissoes_equipe').isChecked());
  assert(!await access('atribuir_vendas').isChecked());
  assert.equal(await page.locator('.ps-access-person .ps-team-avatar').textContent(), 'JS');
  if (photo) await page.waitForFunction(() => document.querySelector('.ps-access-person img')?.naturalWidth === 90);
  if (process.env.PARTNER_CAPTURE_DIR && (width === 390 || width === 820)) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(process.env.PARTNER_CAPTURE_DIR, width < 600 ? 'celular.png' : 'tablet.png') });
  }
  await checkLayout(page, width);
  await access('vendas').tap();
  assert(await access('atribuir_vendas').isDisabled());
  await access('comissoes_equipe').tap();
  await page.locator('.ps-access-more > summary').tap();
  assert(await access('resumo').isDisabled());
  await access('faturamento').tap();
  assert(await access('resumo').isEnabled());
  await access('resumo').tap();
  await page.getByRole('button', { name: 'Salvar permissões' }).tap();
  await page.getByRole('heading', { name: 'Funcionários' }).waitFor();
  assert(saved);
  assert.equal(saved.pedidos, true);
  assert.equal(saved.vendas, false);
  assert.equal(saved.minhas_vendas, true);
  assert.equal(saved.comissoes_equipe, true);
  assert.equal(saved.faturamento, true);
  assert.equal(saved.resumo, true);
  assert.deepEqual(errors, []);
}

async function exerciseSales(page, personal) {
  let requestedPersonal = false;
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', route => {
    const target = new URL(route.request().url());
    if (target.origin !== base) return route.abort();
    if (target.pathname.endsWith('/me')) return route.fulfill({ json: {
      display_name: 'João Silva', role: 'funcionario', slug: 'meier', store_name: 'Borracharia Meier',
      permissions: { vendas: false, minhas_vendas: personal, faturamento: true, comissoes_equipe: true },
    } });
    if (target.pathname.endsWith('/api/faturamento')) return route.fulfill({ json: { sales_month: 12000 } });
    if (target.pathname.endsWith('/api/comissao/equipe')) return route.fulfill({ json: {
      total_commission: 100, rows: [{ label: 'Ana Silva', commission_amount: 100 }],
    } });
    if (target.pathname.endsWith('/api/minhas-vendas')) requestedPersonal = true;
    return route.continue();
  });
  await page.goto(base + '/_preview/parceiro?acesso=vendas#vendas');
  const monthly = page.locator('.ps-sales-month');
  await monthly.getByText(/12\.000,00/).waitFor();
  await monthly.getByText('Ver por funcionário').tap();
  await monthly.getByText('Ana Silva').waitFor();
  assert.equal(await monthly.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  assert.equal(await page.getByRole('heading', { name: 'Minhas vendas' }).count(), personal ? 1 : 0);
  assert.equal(requestedPersonal, personal);
  assert.deepEqual(errors, []);
}

test('dono configura permissões de funcionário sem vincular Balcão e consultas', async t => {
  const browser = await chromium.launch({ channel: process.env.FAREJADOR_BROWSER_CHANNEL || 'msedge', headless: true });
  try {
    for (const [width, height] of [[320, 640], [390, 844], [768, 1024], [820, 1180]]) {
      await t.test(width + ' × ' + height, async () => {
        const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true, locale: 'pt-BR', serviceWorkers: 'block' });
        page.setDefaultTimeout(5000);
        try { await exercise(page, width); } finally { await page.close(); }
      });
    }
    for (const personal of [false, true]) {
      await t.test('consultas mensais ' + (personal ? 'com' : 'sem') + ' vendas pessoais', async () => {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'pt-BR', serviceWorkers: 'block' });
        page.setDefaultTimeout(5000);
        try { await exerciseSales(page, personal); } finally { await page.close(); }
      });
    }
  } finally { await browser.close(); }
});
