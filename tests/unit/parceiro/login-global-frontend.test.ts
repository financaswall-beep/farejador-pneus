import { readFileSync, statSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const html = readFileSync('parceiro/public/login.html', 'utf8');
const script = readFileSync('parceiro/public/login-unidades.js', 'utf8') + '\n' + readFileSync('parceiro/public/login.js', 'utf8');
const origin = 'https://rede.test';
const panelKey = 'farejador_panel_workplace';
const operationKey = 'farejador_operation_entry';
const partnerKey = 'farejador_partner_token_meier';
const matrix = { mode: 'direct', scope: 'matrix', channel: 'panel' };
const partner = {
  mode: 'direct', scope: 'partner', channel: 'panel', slug: 'meier',
  store_name: 'Loja Méier', session_token: 'ps_' + '1'.repeat(64),
};

// Somente os elementos que o login usa. Os ids vêm do HTML servido pela rota.
class Element {
  value = '';
  textContent = '';
  style = { display: '' };
  dataset: Record<string, string> = {};
  children: Element[] = [];
  listeners: Record<string, (ev: { preventDefault(): void }) => Promise<void> | void> = {};
  fields = new Map<string, Element>();
  focus() {}
  reset() {}
  setAttribute() {}
  appendChild(child: Element) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  querySelector(selector: string) {
    if (!this.fields.has(selector)) this.fields.set(selector, new Element());
    return this.fields.get(selector)!;
  }
  addEventListener(event: string, callback: Element['listeners'][string]) { this.listeners[event] = callback; }
  fire(event: string) { return this.listeners[event]!({ preventDefault() {} }); }
}

function storage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
}

const desktop = { userAgent: 'Windows', maxTouchPoints: 0, platform: 'Win32', coarse: false };
const tablet = { userAgent: 'Android', maxTouchPoints: 5, platform: 'Linux', coarse: true };
function page(search = '', device: Partial<typeof desktop> = {}, hash = '') {
  const navigator = { ...desktop, ...device };
  const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(m => [m[1]!, new Element()] as const));
  const byId = (id: string) => elements.get(id)!;
  const sessionStorage = storage();
  const localStorage = storage();
  const replace = vi.fn();
  const fetch = vi.fn();
  const document = {
    getElementById: byId,
    body: { classList: { toggle: vi.fn() } },
    querySelectorAll: () => [],
  };
  runInNewContext(script, {
    navigator, window: { matchMedia: () => ({ matches: navigator.coarse }) },
    document, URL, URLSearchParams, location: { origin, search, hash, replace }, fetch, sessionStorage, localStorage,
  });
  function reply(payload: unknown, status = 200) {
    fetch.mockResolvedValueOnce({ status, ok: status === 200, json: async () => payload });
  }
  async function login(payload: unknown) {
    byId('username').value = ' ana ';
    byId('password').value = 'senha-ficticia';
    reply(payload);
    await byId('form-login').fire('submit');
  }
  return { byId, local: localStorage.data, session: sessionStorage.data, replace, fetch, login, reply };
}

describe('Página única da rede', () => {
  it('usa recursos locais e mantém a entrada disponível em telas estreitas e de toque', () => {
    const css = readFileSync('parceiro/public/login.css', 'utf8');
    const routes = readFileSync('src/parceiro/login-global.route.ts', 'utf8');
    expect(html).not.toMatch(/<script[^>]+https?:\/\//i);
    expect(html).toContain('src="/login.js');
    expect(html).toContain('href="/login.css');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain('autocomplete="new-password"');
    expect(html).toContain('data-password-toggle="password"');
    expect(html + script).not.toMatch(/data-channel|panel-mobile-override|Onde quer entrar|Painel web/);
    expect(html).toContain('src="/login-unidades.js');
    expect(html).not.toContain('id="escolha"');
    expect(css).toMatch(/@media \(max-width:/);
    expect(css).toContain('url(\'/assets/login-partner-hero-v1.webp');
    expect(css).toContain('--green-700: #047857');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    for (const route of ['/login.js', '/login-unidades.js', '/login-unidades.css', '/login.css', '/assets/login-partner-hero-v1.webp']) {
      expect(routes).toContain("fastify.get('" + route + "'");
    }
    expect(statSync('parceiro/public/assets/login-partner-hero-v1.webp').size).toBeLessThan(200_000);
    const ui = page('?modo=painel&sessao=expirada');
    expect(ui.replace).not.toHaveBeenCalled();
    expect(ui.fetch).not.toHaveBeenCalled();
    expect(ui.byId('erro').textContent).toMatch(/sessão/i);
  });

  it('envia a senha uma vez, usa o cookie da Matriz e remove a escolha anterior da aba', async () => {
    const ui = page();
    ui.session.set(panelKey, 'loja anterior');
    ui.session.set(operationKey, 'transferência antiga');
    await ui.login(matrix);
    expect(ui.fetch).toHaveBeenCalledTimes(1);
    expect(ui.fetch).toHaveBeenCalledWith('/admin/api/auth/login', expect.objectContaining({
      method: 'POST', credentials: 'same-origin',
    }));
    expect(JSON.parse(ui.fetch.mock.calls[0]![1].body)).toEqual({
      username: 'ana', password: 'senha-ficticia', entry: 'unified', preferred_channel: 'panel',
    });
    expect(ui.byId('password').value).toBe('');
    expect(ui.local.size).toBe(0);
    expect([...ui.session]).toEqual([['farejador_unified_entry', '1']]);
    expect(ui.replace).toHaveBeenCalledWith('/admin/painel');
  });

  it.each([
    ['/admin/dot/authorize?state=exemplo', '/admin/dot/authorize?state=exemplo'],
    [origin + '/admin/dot/connections', '/admin/dot/connections'],
    ['//outra.test/admin/dot/authorize', '/admin/painel'],
    ['https://outra.test/admin/dot/connections', '/admin/painel'],
    ['/admin/dot/authorize#destino', '/admin/painel'],
    ['/admin/dot/outro', '/admin/painel'],
  ])('valida o retorno Dot da Matriz em %s', async (target, expected) => {
    const ui = page('?dot_return=' + encodeURIComponent(target));
    await ui.login(matrix);
    expect(ui.replace).toHaveBeenCalledWith(expected);
  });

  it.each([true, false])('usa o painel definido pela loja, moderno = %s', async modern => {
    const ui = page('?dot_return=/admin/dot/connections');
    ui.session.set(panelKey, 'loja anterior');
    ui.session.set(partnerKey, 'sessão anterior da aba');
    ui.local.set(partnerKey, 'sessão anterior do navegador');
    await ui.login({ ...partner, modern_panel_enabled: modern });
    expect(ui.replace).toHaveBeenCalledWith(modern ? '/admin/painel' : '/parceiro/meier/');
    expect(ui.local.has(partnerKey)).toBe(false);
    expect(ui.session.get(partnerKey)).toBe(partner.session_token);
    expect(JSON.parse(ui.session.get(panelKey) ?? 'null')).toEqual(modern ? {
      id: 'partner:meier', kind: 'partner', slug: 'meier', name: partner.store_name, modern_panel_enabled: true,
    } : null);
  });

  it.each([partner, { ...matrix, session_token: 'cs_' + '2'.repeat(64) }])(
    'transfere a Operação apenas para a aba da sessão $scope', async data => {
      const ui = page('?dot_return=/admin/dot/authorize');
      ui.session.set(panelKey, 'loja anterior');
      const session = { ...data, channel: 'operation' };
      await ui.login(session);
      expect(ui.replace).toHaveBeenCalledWith('/operacao');
      expect(JSON.parse(ui.session.get(operationKey)!)).toEqual(session);
      expect(ui.session.has('farejador_unit_access')).toBe(false);
      expect(ui.local.size).toBe(0);
    },
  );

  it.each([
    ['PC com mouse', desktop, 'panel'],
    ['notebook com toque e mouse', { maxTouchPoints: 5 }, 'panel'],
    ['iPhone', { userAgent: 'iPhone' }, 'operation'],
    ['tablet Android deitado', { userAgent: 'Android' }, 'operation'],
    ['iPad em modo desktop', { platform: 'MacIntel', maxTouchPoints: 5 }, 'operation'],
    ['Mac sem toque', { platform: 'MacIntel' }, 'panel'],
    ['tablet com toque sem identificação', { maxTouchPoints: 1, coarse: true }, 'operation'],
  ] as const)('entra direto e envia só a preferência de %s', async (_label, device, channel) => {
    const ui = page('', device);
    await ui.login({ ...partner, channel });
    expect(ui.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(ui.fetch.mock.calls[0]![1].body)).toEqual({
      username: 'ana', password: 'senha-ficticia', entry: 'unified', preferred_channel: channel,
    });
    expect(ui.byId('lojas')).toBeUndefined();
    expect(ui.replace).toHaveBeenCalledWith(channel === 'panel' ? '/parceiro/meier/' : '/operacao');
  });

  it('prioriza o painel para concluir um retorno validado da Matriz no tablet', async () => {
    const ui = page('?dot_return=/admin/dot/authorize', tablet);
    await ui.login(matrix);
    expect(JSON.parse(ui.fetch.mock.calls[0]![1].body).preferred_channel).toBe('panel');
    expect(ui.replace).toHaveBeenCalledWith('/admin/dot/authorize');
  });

  it('aceita o único acesso liberado pelo servidor mesmo em aparelho móvel', async () => {
    const ui = page('?dot_return=https://outra.test/admin/dot/connections', tablet);
    await ui.login(partner);
    expect(JSON.parse(ui.fetch.mock.calls[0]![1].body).preferred_channel).toBe('operation');
    expect(ui.replace).toHaveBeenCalledWith('/parceiro/meier/');
  });

  it('abre a primeira unidade sem exibir opções e mantém a autorização da troca apenas na aba', async () => {
    const ui = page('', tablet);
    await ui.login({ ...partner, channel: 'operation', unit_access: 'comprovante' });
    expect(ui.replace).toHaveBeenCalledWith('/operacao');
    expect(ui.fetch).toHaveBeenCalledTimes(1);
    expect(ui.session.get('farejador_unit_access')).toBe('comprovante');
    expect(ui.session.get(operationKey)).not.toContain('comprovante');
    expect(ui.local.size).toBe(0);
  });

  it('ao mudar de conta elimina a autorização da conta anterior', async () => {
    const ui = page();
    ui.session.set('farejador_unit_access', 'outra-conta');
    await ui.login(partner);
    expect(ui.session.has('farejador_unit_access')).toBe(false);
  });

  it.each([true, false])('no tablet, ativa a conta na mesma aba respeitando a disponibilidade do app (%s)', async enabled => {
    const ui = page('?primeiro=1&loja=meier', tablet);
    ui.byId('first-code').value = 'codigo-ficticio';
    ui.byId('first-username').value = 'ana';
    ui.byId('first-password').value = 'senha-ficticia';
    ui.reply({ session_token: partner.session_token, operation_enabled: enabled, expires_at: '2030-01-01' });
    ui.reply({ slug: 'meier', unit_name: partner.store_name, username: 'ana', role: 'owner', permissions: { vendas: true } });
    await ui.byId('form-primeiro').fire('submit');
    expect(ui.fetch).toHaveBeenCalledTimes(2);
    expect(ui.replace).toHaveBeenCalledWith(enabled ? '/operacao' : '/parceiro/meier/');
    if (enabled) expect(JSON.parse(ui.session.get(operationKey)!)).toMatchObject({
      workplace_id: 'partner:meier', username: 'ana', role: 'owner', modules: { vendas: true }, expires_at: '2030-01-01',
    });
    else expect(ui.session.has(operationKey)).toBe(false);
  });

  it.each(['#entregas', '#vendas', '#outra'])('preserva só a aba autorizada no atalho da Operação %s', async hash => {
    const ui = page('?operacao=1', desktop, hash);
    await ui.login({ ...partner, channel: 'operation' });
    expect(JSON.parse(ui.fetch.mock.calls[0]![1].body)).toMatchObject({ preferred_channel: 'operation' });
    expect(ui.replace).toHaveBeenCalledWith('/operacao' + (hash === '#outra' ? '' : hash));
  });

  it('mostra a reserva uma vez e não persiste o código nem a senha', async () => {
    const ui = page();
    ui.byId('username').value = 'ana';
    await ui.byId('btn-recuperar').fire('click');
    await ui.byId('recovery-mode').fire('click');
    ui.byId('recovery-password').value = 'ficticia';
    ui.reply({ code: 'codigo-pessoal', expires_at: '2027-04-12T12:00:00Z' });
    await ui.byId('form-recuperar').fire('submit');
    expect(ui.fetch.mock.calls[0]![0]).toBe('/admin/api/auth/recuperacao/gerar');
    expect(JSON.parse(ui.fetch.mock.calls[0]![1].body)).toEqual({ username: 'ana', password: 'ficticia' });
    expect(ui.byId('personal-code').textContent).toBe('codigo-pessoal');
    expect(ui.byId('recovery-password').value).toBe('');
    await ui.byId('code-done').fire('click');
    expect(ui.byId('personal-code').textContent).toBe('');
    expect(ui.local.size + ui.session.size).toBe(0);
    expect(ui.replace).not.toHaveBeenCalled();
  });

  it('confere a nova senha, consome o código e pede autenticação sem abrir sessão', async () => {
    const ui = page();
    await ui.byId('btn-recuperar').fire('click');
    ui.byId('recovery-user').value = 'ana';
    ui.byId('recovery-password').value = 'senha-de-teste';
    ui.byId('recovery-code').value = 'codigo-pessoal';
    await ui.byId('form-recuperar').fire('submit');
    expect(ui.fetch).not.toHaveBeenCalled();
    ui.byId('recovery-confirm').value = 'senha-de-teste';
    ui.reply({ ok: true });
    await ui.byId('form-recuperar').fire('submit');
    expect(ui.fetch.mock.calls[0]![0]).toBe('/admin/api/auth/recuperacao');
    expect(ui.byId('form-login').style.display).toBe('grid');
    expect(ui.byId('recovery-code').value).toBe('');
    expect(ui.byId('recovery-confirm').value).toBe('');
    expect(ui.local.size + ui.session.size).toBe(0);
    expect(ui.replace).not.toHaveBeenCalled();
  });

  it('ativa o dono por código e consulta o painel correto com a sessão recém-criada', async () => {
    const ui = page('?primeiro=1&loja=MEIER');
    expect(ui.byId('form-primeiro').style.display).toBe('grid');
    expect(ui.byId('first-slug').value).toBe('meier');
    ui.byId('first-code').value = 'codigo-ficticio';
    ui.byId('first-username').value = 'ana';
    ui.byId('first-password').value = 'senha-ficticia';
    ui.reply({ session_token: partner.session_token });
    ui.reply({ slug: 'meier', unit_name: partner.store_name, modern_panel_enabled: true });
    await ui.byId('form-primeiro').fire('submit');
    expect(ui.fetch).toHaveBeenNthCalledWith(1, '/parceiro/meier/api/set-credentials', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer codigo-ficticio' }),
    }));
    expect(JSON.parse(ui.fetch.mock.calls[0]![1].body)).toEqual({ username: 'ana', password: 'senha-ficticia' });
    expect(ui.fetch).toHaveBeenNthCalledWith(2, '/parceiro/meier/api/me', expect.objectContaining({
      headers: { Authorization: 'Bearer ' + partner.session_token },
    }));
    expect(ui.session.get(partnerKey)).toBe(partner.session_token);
    expect(ui.replace).toHaveBeenCalledWith('/admin/painel');
  });
});
