// Execute com scripts/prova-parceiro-inicio.cjs rodando. A prévia cria uma sessão fictícia por página.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const sharp = require('sharp');
const { chromium } = require(process.env.FAREJADOR_PLAYWRIGHT_MODULE || 'playwright');
const base = 'http://127.0.0.1:' + (process.env.PARTNER_PREVIEW_PORT || '8765');
const url = base + '/_preview/parceiro?acesso=vendas&cenario=vazio#balcao';
const button = (root, name) => root.getByRole('button', { name, exact: true });
const loginFiles = new Map([
  ['/login', 'login.html'], ['/login.js', 'login.js'], ['/login.css', 'login.css'],
  ['/login-unidades.js', 'login-unidades.js'], ['/login-unidades.css', 'login-unidades.css'],
]);

async function checkLayout(root) {
  const overflow = await root.evaluate(el => [document.documentElement, el, ...el.querySelectorAll('button, .pf-row, .pf-summary')]
    .filter(n => n.clientWidth && n.scrollWidth > n.clientWidth + 1).map(n => n.className || n.tagName));
  assert.deepEqual(overflow, []);
}

async function checkLogout(page, changed = false) {
  await page.waitForURL(base + (changed ? '/login?operacao=1&senha=alterada' : '/login'));
  await page.locator('#form-login').waitFor();
  if (changed) await page.getByText(/Senha alterada/).waitFor();
  for (const storage of ['sessionStorage', 'localStorage']) {
    for (const key of ['2w_caixa_token', 'farejador_partner_token_meier', 'farejador_operation_entry', 'farejador_unit_access']) {
      assert.equal(await page.evaluate(([s, k]) => window[s].getItem(k), [storage, key]), null);
    }
  }
  assert.equal(await page.locator('#partner-home-avatar, .pf-screen').count(), 0);
}

async function editPhone(page, profile) {
  const dialog = page.locator('.pf-dialog');
  const phone = dialog.getByLabel('Celular', { exact: true });
  const save = button(dialog, 'Salvar celular');
  await button(profile, 'Editar celular').tap();
  await checkLayout(dialog);
  assert.equal(await phone.inputValue(), '(21) 99999-1234');
  await phone.fill('abc123');
  assert.equal(await phone.inputValue(), '(21) 99999-1234');
  await phone.fill('20999991234');
  await save.tap();
  await dialog.getByRole('alert').filter({ hasText: /DDD/ }).waitFor();
  await phone.fill('');
  await save.tap();
  await profile.getByText('Não informado').waitFor();
  await button(profile, 'Editar celular').tap();
  await phone.fill('+55 (11) 99999-4321');
  assert.equal(await phone.inputValue(), '(11) 99999-4321');
  await save.tap();
  await profile.getByText('(11) 99999-4321').waitFor();
}

async function changePicture(page, profile, action, color) {
  const camera = action === 'Tirar foto';
  const dialog = page.locator('.pf-dialog');
  const avatar = page.locator('#partner-home-avatar');
  const original = await avatar.getAttribute('src');
  await button(profile, camera ? 'Adicionar foto' : 'Alterar foto').tap();
  await checkLayout(dialog);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(dialog, action).tap()]);
  assert.equal(await chooser.element().getAttribute('capture'), camera ? 'user' : null);
  const buffer = await sharp({ create: { width: 480, height: 420, channels: 3, background: color } }).png().toBuffer();
  await chooser.setFiles({ buffer, name: 'teste.png', mimeType: 'image/png' });
  await dialog.getByAltText('Prévia da foto').waitFor();
  await button(dialog, 'Salvar foto').tap();
  await dialog.waitFor({ state: 'detached' });
  await page.waitForFunction(old =>
    ['#partner-home-avatar', '.pf-identity img'].every(selector => {
      const img = document.querySelector(selector);
      return img?.naturalWidth && img.src !== old;
    }), original);
  assert(await avatar.isVisible());
  assert.equal(await avatar.getAttribute('src'), await profile.locator('.pf-identity img').getAttribute('src'));
}

async function changePassword(page, profile) {
  await button(profile, 'Alterar senha').tap();
  const dialog = page.locator('.pf-dialog');
  await checkLayout(dialog);
  const save = button(dialog, 'Salvar senha');
  const alert = dialog.getByRole('alert');
  const current = dialog.getByLabel('Senha atual', { exact: true });
  const next = dialog.getByLabel('Nova senha', { exact: true });
  const repeat = dialog.getByLabel('Repetir nova senha', { exact: true });
  await current.fill('senha-incorreta');
  await next.fill('curta');
  await save.tap();
  await alert.filter({ hasText: '12' }).waitFor();
  await next.fill('nova-senha-de-teste');
  await repeat.fill('confirmação-diferente');
  await save.tap();
  await alert.filter({ hasText: 'não coincidem' }).waitFor();
  await repeat.fill('nova-senha-de-teste');
  await save.tap();
  await alert.filter({ hasText: 'Senha atual incorreta' }).waitFor();
  await current.fill('senha-da-previa');
  await save.tap();
  await checkLogout(page, true);
}

async function exerciseProfile(page) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', route => {
    const req = route.request(), target = new URL(req.url());
    if (target.origin !== base) return route.abort();
    // A prévia serve somente a Operação. Forneça os arquivos da tela de entrada local.
    const file = loginFiles.get(target.pathname);
    if (file) return route.fulfill({ path: resolve(__dirname, '../../parceiro/public', file) });
    if (req.method() === 'POST' && /\/api\/(?:caixa\/)?vendas\/?$/.test(target.pathname)) {
      errors.push('Tentativa de enviar venda');
      return route.abort();
    }
    return route.continue();
  });
  for (const hash of ['#entregas', '#vendas']) {
    await page.goto(base + '/operacao' + hash);
    await page.waitForURL(base + '/login?operacao=1' + hash);
    await page.locator('#form-login').waitFor();
  }
  await page.goto(url);
  await page.locator('#checkout-add-item').tap();
  const picker = page.locator('#checkout-picker');
  await picker.locator('.catalog-product').filter({ hasText: '80/100-14' }).locator('.catalog-add').tap();
  await picker.locator('#checkout-picker-done').tap();
  const open = page.locator('#partner-home-profile');
  const profile = page.locator('.pf-screen');
  await open.tap();
  await profile.getByRole('heading', { name: 'Meu perfil' }).waitFor();
  assert.equal(new URL(page.url()).hash, '#meu-perfil');
  await profile.getByText('João Meier').waitFor();
  await profile.getByText('Vendedor').waitFor();
  await checkLayout(profile);
  await editPhone(page, profile);
  await changePicture(page, profile, 'Tirar foto', '#197249');
  await changePicture(page, profile, 'Galeria', '#416dbf');
  await checkLayout(profile);
  await button(profile, 'Minha loja').tap();
  await page.waitForURL('**#minha-loja');
  await page.getByRole('heading', { name: 'Minha loja', exact: true }).waitFor();
  await page.getByRole('button', { name: /^Voltar/ }).tap();
  await profile.getByText('(11) 99999-4321').waitFor();
  await button(profile, 'Voltar').tap();
  await page.waitForURL('**#balcao');
  await page.locator('#checkout-lines .co-line').filter({ hasText: '80/100-14' }).waitFor();
  assert.match(await page.locator('#checkout-total').innerText(), /R\$\s*75,00/);
  await page.reload();
  await page.locator('#partner-home-avatar').waitFor();
  await open.tap();
  await profile.getByText('(11) 99999-4321').waitFor();
  await profile.locator('.pf-identity img').waitFor();
  await button(profile, 'Sair da conta').tap();
  await checkLogout(page);
  await page.goto(url.replace('#balcao', '&nova=1#balcao'));
  await open.tap();
  await profile.getByText('(21) 99999-1234').waitFor();
  assert.equal(await page.locator('#partner-home-avatar').getAttribute('src'), null);
  await changePassword(page, profile);
  assert.deepEqual(errors, []);
}

test('perfil do colaborador mantém o Balcão, atualiza a própria conta e limpa a sessão', async t => {
  const browser = await chromium.launch({ channel: process.env.FAREJADOR_BROWSER_CHANNEL || 'msedge', headless: true });
  try {
    for (const [width, height] of [[320, 640], [390, 844], [820, 1180]]) {
      await t.test(width + ' × ' + height, async () => {
        const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true, locale: 'pt-BR', serviceWorkers: 'block' });
        page.setDefaultTimeout(5000);
        try { await exerciseProfile(page); } finally { await page.close(); }
      });
    }
  } finally { await browser.close(); }
});
