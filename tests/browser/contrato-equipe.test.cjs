// Painel real, arquivos locais e respostas sintéticas. Toda a rede é interceptada.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.FAREJADOR_PLAYWRIGHT_MODULE || 'playwright');
const out = process.env.FAREJADOR_CONTRACT_PREVIEWS;
const members = [
  { id: 'marina', name: 'Marina Costa', active: true, job_role: 'gerente' },
  { id: 'rafael', name: 'Rafael Alves', active: true, job_role: 'vendedor' },
];
const units = [
  { slug: 'meier', name: 'Borracharia Méier', base_salary: 4000, benefits: 600 },
  { slug: 'tijuca', name: 'Borracharia Tijuca', base_salary: 0, benefits: 0 },
  { slug: 'centro', name: 'Borracharia Centro', base_salary: 0, benefits: 0 },
].map(u => ({ ...u, job_role: 'gerente', active: true, payment_day: 5, salary_frequency: 'monthly' }));
const agreement = {
  id: 'contrato-1', payer_slug: 'meier', unit_slugs: units.map(u => u.slug), job_role: 'gerente',
  starts_on: '2026-10-01', ends_on: null, status: 'active', base_salary: 4000, benefits: 600, payment_day: 5,
  statements: [{ month: '2026-11-01', base_salary: 4000, benefits: 600, commission_amount: 700,
    total_due: 5300, open_amount: 0, due_date: '2026-12-05', status: 'paid',
    origins: units.map(({ slug, name }, index) => ({
      slug, name, commission_amount: [300, 250, 150][index], earned_amount: [300, 250, 150][index], adjustment_amount: 0,
    })) }],
};
async function verify(page, width, owner) {
  const errors = [], posts = [], gets = [];
  let ended = false, cancelled = false;
  const directory = path.resolve('painel/public');
  const fixture = { employer: 'Auto Pneus Carioca', month: '2026-12-01', units };
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    sessionStorage.setItem('farejador_panel_workplace', JSON.stringify({
      kind: 'partner', slug: 'meier', modern_panel_enabled: true, id: 'partner:meier', name: 'Borracharia Méier',
    }));
    sessionStorage.setItem('farejador_partner_token_meier', 'ps_' + 'c'.repeat(64));
  });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), pathname = url.pathname;
    if (url.origin !== 'http://localhost') return route.abort();
    if (pathname.startsWith('/parceiro/meier/api/')) {
      const resource = pathname.slice('/parceiro/meier/api/'.length);
      if (req.method() === 'POST') {
        posts.push([resource, req.postDataJSON()]);
        if (resource.endsWith('/encerrar')) ended = true;
        if (resource.endsWith('/cancelar')) cancelled = true;
        if (ended || cancelled) return route.fulfill({ json: { ok: true } });
        return route.fulfill({ status: 201, json: { ok: true, id: 'contrato-2' } });
      }
      if (req.method() !== 'GET') return route.abort();
      gets.push(resource);
      const data = {
        me: { role: owner ? 'owner' : 'funcionario', permissions: { colaboradores: true },
          modern_panel_enabled: true, slug: 'meier', unit_name: units[0].name, display_name: 'Carlos' },
        funcionarios: { rows: [] }, equipe: { members, unit_name: units[0].name },
        'funcionarios/marina/contratos': { ...fixture, contracts: [{ ...agreement, ends_on: ended ? '2026-12-31' : null }] },
        'funcionarios/rafael/contratos': { ...fixture, contracts: posts.length
          ? [{ ...agreement, starts_on: '2026-12-01', id: 'contrato-2', statements: [], status: cancelled ? 'cancelled' : 'active' }] : [] },
      }[resource] || { rows: [] };
      return route.fulfill({ json: data });
    }
    const partnerScript = /^\/(contrato-equipe|convites-unidades|venda-pendente|login-unidades|filiais)\.(css|js)$/.test(pathname);
    const root = partnerScript ? path.resolve('parceiro/public') : directory;
    const file = path.resolve(root, pathname === '/admin/painel' ? 'index.html'
      : pathname.replace(/^\/(admin\/painel\/)?/, ''));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.goto('http://localhost/admin/painel');
  const button = name => page.getByRole('button', { name, exact: true });
  const section = page.locator('[aria-labelledby="ct-title"]');
  await page.getByText('Marina Costa', { exact: true }).first().waitFor();
  if (!owner) {
    assert.equal(await button('Contratos').count(), 0);
    assert.equal(await section.count(), 0);
    assert.equal(gets.some(resource => resource.includes('/contratos')), false);
    assert.deepEqual(errors, []);
    return;
  }
  async function shot(name) {
    assert.equal(await section.evaluate(e => e.scrollWidth <= e.clientWidth + 1), true, 'Conteúdo maior que o painel');
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= document.body.clientWidth + 1), true);
    if (out) {
      fs.mkdirSync(out, { recursive: true });
      const target = name === 'demonstrativo' ? section.locator('details')
        : name === 'unidades' ? section.locator('fieldset') : section.getByRole('checkbox', { name: /Conferi as lojas/ });
      await target.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
      await page.screenshot({ path: path.join(out, name + '-' + width + '.png') });
    }
  }
  await button('Contratos de Marina Costa').click();
  await section.getByText('Total da folha').waitFor();
  assert.equal(await section.locator('header select').inputValue(), 'marina');
  assert.match(await section.locator('summary').innerText(), /5\.300,00/);
  for (const amount of ['300,00', '250,00', '150,00']) {
    assert.ok((await section.locator('details section').innerText()).includes(amount));
  }
  assert.equal(await button('Cancelar contrato').count(), 0);
  await shot('demonstrativo');
  await section.locator('header select').selectOption('rafael');
  await button('Novo contrato').click();
  await section.getByRole('checkbox', { name: /Tijuca/ }).check();
  await section.getByRole('checkbox', { name: /Centro/ }).check();
  assert.equal(await section.getByRole('combobox', { name: /Cargo/ }).inputValue(), 'gerente');
  assert.equal(await section.getByRole('combobox', { name: /pagadora/ }).inputValue(), 'meier');
  await shot('unidades');
  await button('Conferir dados').click();
  assert.equal(await button('Confirmar contrato').isDisabled(), true);
  await section.getByRole('checkbox', { name: /Conferi as lojas/ }).check();
  await shot('revisao');
  await button('Confirmar contrato').click();
  await section.getByText('Contrato compartilhado registrado.').waitFor();
  assert.deepEqual(posts, [['funcionarios/rafael/contratos', {
    starts_on: '2026-12-01', job_role: 'gerente', payer_slug: 'meier', unit_slugs: units.map(u => u.slug),
    expected: { base_salary: 4000, benefits: 600, payment_day: 5 }, confirm: true,
  }]]);
  await button('Cancelar contrato').click();
  await section.getByRole('checkbox', { name: /autorizo o cancelamento/ }).check();
  await button('Confirmar cancelamento').click();
  await section.getByText('Contrato cancelado.').waitFor();
  await section.locator('header select').selectOption('marina');
  await button('Definir último mês').click();
  await button('Conferir dados').click();
  await section.getByRole('checkbox', { name: /autorizo o encerramento/ }).check();
  await button('Confirmar encerramento').click();
  await section.getByText('Encerramento do contrato registrado.').waitFor();
  assert.deepEqual(posts.slice(1), [
    ['funcionarios/rafael/contratos/contrato-2/cancelar', { confirm: true }],
    ['funcionarios/marina/contratos/contrato-1/encerrar', { ends_on: '2026-12-31', confirm: true }],
  ]);
  assert.deepEqual(errors, []);
}
test('Contratos e folha compartilhada no painel moderno', async t => {
  const browser = await chromium.launch({ channel: process.env.FAREJADOR_BROWSER_CHANNEL || 'msedge', headless: true });
  try {
    for (const [width, height, owner] of [[390, 844, true], [768, 1024, true], [1366, 900, true], [1024, 768, false]]) {
      await t.test(width + ' × ' + height + (owner ? ' dono' : ' funcionário'), async () => {
        const page = await browser.newPage({ viewport: { width, height }, locale: 'pt-BR', serviceWorkers: 'block' });
        try { await verify(page, width, owner); } finally { await page.close(); }
      });
    }
  } finally { await browser.close(); }
});
