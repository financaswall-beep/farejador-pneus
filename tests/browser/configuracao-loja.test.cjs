// Painel real, arquivos locais e respostas sintéticas. Toda a rede é interceptada.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.FAREJADOR_PLAYWRIGHT_MODULE || 'playwright');
const out = process.env.FAREJADOR_STORE_PREVIEWS;
async function verify(page, width, owner) {
  const errors = [], puts = [], gets = [];
  const directory = path.resolve('painel/public');
  const store = {
    loja: { display_name: 'Borracharia Méier', address_street: 'Rua das Oficinas', address_number: '100',
      cep: '20780-000', address_neighborhood: 'Méier', address_complement: 'Loja 3', address_city: 'Rio de Janeiro',
      maps_url: 'https://maps.example/meier', opening_hours_text: 'Segunda a sexta, das 8h às 18h',
      faz_entrega: true, tem_retirada: true, delivery_radius_km: 12.5, latitude: -22.916, longitude: -43.221 },
    coverage: [{ municipio: 'rio de janeiro', city_wide: false, neighborhoods: ['meier', 'tijuca'] },
      { municipio: 'niteroi', city_wide: true, neighborhoods: [] }],
  };
  const hours = { schema_ready: true, hours: null, legacy_text: store.loja.opening_hours_text };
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
    if (pathname === '/api/network/municipalities') {
      return route.fulfill({ json: { state: 'RJ', municipalities: ['Niterói', 'Rio de Janeiro', 'São Gonçalo'] } });
    }
    if (pathname.startsWith('/parceiro/meier/api/')) {
      const resource = pathname.slice('/parceiro/meier/api/'.length);
      if (req.method() === 'PUT') {
        const body = req.postDataJSON();
        puts.push([resource, body]);
        if (resource === 'configuracoes/loja') Object.assign(store.loja, body, { address_confirmed_at: '2026-12-14' });
        if (resource === 'configuracoes/atendimento') Object.assign(store.loja, body);
        if (resource === 'configuracoes/cobertura') {
          store.coverage = body.municipios.map(name => {
            const municipio = name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            return store.coverage.find(c => c.municipio === municipio) || { municipio, city_wide: true, neighborhoods: [] };
          });
        }
        if (resource === 'configuracoes/horarios') {
          hours.hours = body.hours;
          hours.legacy_text = store.loja.opening_hours_text = 'Texto semanal';
          return route.fulfill({ json: hours });
        }
        return route.fulfill({ json: { updated: true } });
      }
      if (req.method() !== 'GET') return route.abort();
      gets.push(resource);
      const data = {
        me: { role: owner ? 'owner' : 'funcionario', permissions: { resumo: true, faturamento: true },
          modern_panel_enabled: true, slug: 'meier', unit_name: store.loja.display_name, display_name: 'Carlos' },
        configuracoes: store, 'configuracoes/horarios': hours,
      }[resource] || { rows: [] };
      return route.fulfill({ json: data });
    }
    const partnerScript = /^\/(contrato-equipe|convites-unidades|venda-pendente|login-unidades|filiais|configuracao-loja)\.(css|js)$/.test(pathname);
    const root = partnerScript ? path.resolve('parceiro/public') : directory;
    const file = path.resolve(root, pathname === '/admin/painel' ? 'index.html'
      : pathname.replace(/^\/(admin\/painel\/)?/, ''));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
    return route.fulfill({ path: file });
  });
  await page.goto('http://localhost/admin/painel');
  const button = name => page.getByRole('button', { name, exact: true });
  await page.locator('#partner-summary-title').waitFor();
  const open = button('Configurações da loja');
  if (!owner) {
    assert.equal(await open.count(), 0);
    assert.equal(gets.some(r => r.startsWith('configuracoes')), false);
    assert.deepEqual(errors, []);
    return;
  }
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Configurações da loja' });
  const control = name => dialog.getByRole('button', { name, exact: true });
  const input = name => dialog.getByLabel(name, { exact: true });
  async function check(section) {
    assert.deepEqual(errors, []);
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, section);
    if (!out) return;
    fs.mkdirSync(out, { recursive: true });
    await dialog.evaluate(el => { el.scrollTop = 0; });
    await page.screenshot({ path: path.join(out, section + '-' + width + '.png') });
  }
  async function save(name) {
    await control(name).click();
    await dialog.getByText(/Alterações salvas/).waitFor();
  }
  await input('Nome da loja').waitFor();
  assert.equal(await dialog.getByRole('combobox', { name: 'Cidade (RJ)' }).inputValue(), 'Rio de Janeiro');
  await input('Número').fill('106');
  await check('endereco');
  await save('Confirmar endereço');
  assert.equal(store.loja.address_number, '106');
  assert.equal(store.loja.address_complement, 'Loja 3');
  assert.ok(!Object.hasOwn(puts[0][1], 'opening_hours_text'));
  await control('Atendimento').click();
  await input('Raio de entrega (km)').fill('0');
  await control('Salvar atendimento').click();
  await dialog.getByText(/informe um raio/).waitFor();
  assert.equal(puts.length, 1);
  await input('Raio de entrega (km)').fill('9,5');
  await input('Latitude').fill('-22,916524');
  await check('atendimento');
  await save('Salvar atendimento');
  assert.deepEqual(puts[1][1], { faz_entrega: true, tem_retirada: true, delivery_radius_km: 9.5,
    latitude: -22.916524, longitude: -43.221 });
  await control('Cobertura').click();
  assert.equal(await control('Remover Rio de Janeiro').isVisible(), false);
  await control('Remover Niterói').click();
  await dialog.getByRole('combobox', { name: 'Nova cidade' }).selectOption('São Gonçalo');
  await control('Adicionar').click();
  await check('cobertura');
  await save('Salvar cobertura');
  assert.deepEqual(puts[2][1], {
    municipios: ['Rio de Janeiro', 'São Gonçalo'],
    expected_coverage: [
      { municipio: 'niteroi', city_wide: true, neighborhoods: [] },
      { municipio: 'rio de janeiro', city_wide: false, neighborhoods: ['meier', 'tijuca'] },
    ],
  });
  assert.deepEqual(store.coverage[0].neighborhoods, ['meier', 'tijuca']);
  await control('Horários').click();
  await input('Segunda').check();
  await input('Fechamento Segunda').fill('17:30');
  await control('Repetir segunda até sexta').click();
  await check('semana');
  await save('Salvar horários');
  assert.deepEqual(puts[3][1].hours, [1, 2, 3, 4, 5].map(day => ({ day, opens_at: '08:00', closes_at: '17:30' })));
  await control('Fechar').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  assert.deepEqual(puts.map(p => p[0]), ['loja', 'atendimento', 'cobertura', 'horarios'].map(p => 'configuracoes/' + p));
}
test('Configurações da loja no painel moderno', async t => {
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
