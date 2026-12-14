import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

import { listOperationWorkplaces, selectUnitChannels } from '../../../src/admin/caixa/operation-auth.js';
vi.mock('../../../src/persistence/db.js', () => ({ pool: {} }));
vi.mock('../../../src/parceiro/people.js', () => ({ authenticatePersonCredentials: vi.fn() }));

function storage() {
  const map = new Map<string, string>();
  return { getItem: (key: string) => map.get(key), setItem: (key: string, value: string) => map.set(key, value),
    removeItem: (key: string) => map.delete(key) };
}

async function openPartner(permissions: Record<string, boolean>, modern = true) {
  const session_token = 'ps_' + 'a'.repeat(64);
  const me = { slug: 'loja', permissions, modern_panel_enabled: modern, role: 'funcionario' };
  const fetch = vi.fn(async () => ({ ok: true, json: async () => me }));
  const shell: any = { window: {}, fetch, localStorage: storage(), sessionStorage: storage(),
    location: { replace: vi.fn() }, document: { getElementById: () => null }, lucide: { createIcons() {} } };
  for (const file of ['parceiro/public/login-unidades.js', 'painel/public/app.api.js',
    'painel/public/app.nav.js', 'painel/public/app.partner-api.js', 'painel/public/app.core.js']) {
    runInNewContext(readFileSync(file, 'utf8'), shell, { filename: file });
  }
  const app: any = {
    currentPage: 'resumo', $nextTick: (f: () => void) => f(), $watch: vi.fn(),
    loadClientes: vi.fn(), startClientesLive: vi.fn(), stopClientesLive: vi.fn(), loadPartnerResumo: vi.fn(),
  };
  for (const key of ['api', 'nav', 'partnerApi', 'core']) {
    Object.defineProperties(app, Object.getOwnPropertyDescriptors(shell.window.PAINEL_MODULES[key]()));
  }
  shell.window.FarejadorUnits.enter({ mode: 'direct', scope: 'partner', channel: 'panel',
    session_token, modern_panel_enabled: true, slug: 'loja' });
  shell.window.FarejadorUnits.mount = vi.fn();
  await app.init();
  return { app, fetch, shell, mount: shell.window.FarejadorUnits.mount.mock.calls[0]?.[0] };
}

describe('entrada direta por função no painel da loja', () => {
  it.each([
    ['clientes', 'clientes-loja', 'Clientes'],
    ['pedidos', 'pedidos-loja', 'Pedidos'],
    ['batepapo', 'avisos-loja', 'Avisos'],
  ])('abre o único módulo autorizado para %s, sem iniciar a Matriz', async (permission, page, title) => {
    const { app, fetch, shell } = await openPartner({ [permission]: true });
    expect(shell.location.replace).toHaveBeenCalledExactlyOnceWith('/admin/painel');
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/parceiro/loja/api/me', expect.anything());
    expect(app.liveMenu.map((item: any) => [item.id, item.label])).toEqual([[page, title]]);
    expect(app.currentPage).toBe(page);
    expect(app.firstPanelPage()).toBe(page);
    for (const pageId of ['resumo', 'clientes', 'bot', 'marketing', 'rede', 'vendas']) {
      expect(app.panelPageEnabled(pageId)).toBe(false);
      app.currentPage = pageId;
      app.activatePanelPage(pageId);
      expect(app.currentPage).toBe(page);
    }
    expect(app.loadClientes).not.toHaveBeenCalled();
    expect(app.startClientesLive).not.toHaveBeenCalled();
    expect(app.loadPartnerResumo).not.toHaveBeenCalled();
    const html = readFileSync('painel/public/index.html', 'utf8');
    expect(html).toContain(`currentPage === '${page}'`);
    expect(html).toContain(`panelPageEnabled('${page}')`);
    expect(html).toContain(`src="/${page}.js`);
  });

  it('mantém as telas atuais prioritárias e Clientes da Matriz separado', async () => {
    const { app } = await openPartner({ estoque: true, clientes: true, pedidos: true, batepapo: true });
    expect(app.currentPage).toBe('estoque');
    expect(app.liveMenu).toHaveLength(4);
    app.panelScope = 'matrix';
    app.panelModules = ['clientes', 'pedidos', 'batepapo'];
    expect(app.liveMenu.map((item: any) => item.id)).toEqual(['clientes']);
    app.activatePanelPage('clientes');
    expect(app.loadClientes).toHaveBeenCalledOnce();
    expect(app.startClientesLive).toHaveBeenCalledOnce();
  });

  it('preserva o retorno da loja ao portal anterior quando o servidor desliga o moderno', async () => {
    const { app, shell } = await openPartner({ clientes: true }, false);
    expect(shell.location.replace).toHaveBeenLastCalledWith('/parceiro/loja/');
    expect(app.adminAuthenticated).toBeFalsy();
  });

  it('trava a troca enquanto o cadastro ou a foto estiverem em edição', async () => {
    const { app, mount } = await openPartner({ clientes: true, batepapo: true });
    for (const key of ['editingCustomer', 'preparingPhoto']) {
      app.panelWorkplace[key] = true;
      expect(typeof mount.canSwitch()).toBe('string');
      app.panelWorkplace[key] = false;
      expect(mount.canSwitch()).toBe(true);
    }
  });

  it.each(['clientes', 'pedidos', 'batepapo'])('abre o painel no celular sem inventar acesso à Operação para %s', async key => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({
      rows: [{ slug: 'loja', role: 'funcionario', modern_panel_enabled: true, ['allow_' + key]: true }],
    });
    const workplaces = await listOperationWorkplaces('test', 'pessoa', { query }, 'unified');
    expect(workplaces).toHaveLength(1);
    const selected = selectUnitChannels({ workplaces, personId: 'pessoa', username: 'operador' }, true, 'operation');
    expect(selected?.workplaces).toMatchObject([{ id: 'partner:loja', channel: 'panel',
      modules: { [key]: true, vendas: false, faturamento: false } }]);
  });

  it('mantém o app para o colaborador que também tem acesso ao balcão', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({
      rows: [{ slug: 'loja', role: 'funcionario', allow_clientes: true, allow_vendas: true }],
    });
    const workplaces = await listOperationWorkplaces('test', 'pessoa', { query }, 'unified');
    const result = { workplaces, personId: 'pessoa', username: 'operador' };
    expect(selectUnitChannels(result, true, 'operation')?.workplaces[0]?.channel).toBe('operation');
    expect(selectUnitChannels(result, true, 'panel')?.workplaces[0]?.channel).toBe('panel');
  });

  it('codifica a busca sem permitir uma URL fora do escopo da loja', async () => {
    const { app, fetch } = await openPartner({ clientes: true });
    await app.partnerApiFetch('clientes/buscar', { customerQuery: 'José & teste' });
    expect(fetch).toHaveBeenLastCalledWith('/parceiro/loja/api/clientes/buscar?q=Jos%C3%A9%20%26%20teste',
      expect.objectContaining({ credentials: 'same-origin' }));
    await expect(app.partnerApiFetch('../foo')).rejects.toThrow('invalid_partner_resource');
    await expect(app.partnerApiFetch('/admin/api/clientes')).rejects.toThrow('invalid_partner_resource');
  });
});
