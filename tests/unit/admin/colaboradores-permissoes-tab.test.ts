import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const source = (file: string) => readFileSync(resolve(file), 'utf8');

function moduleOf(file: string, name: string) {
  const sandbox: any = { window: { PAINEL_MODULES: {} }, Date, Intl, Set, Object, encodeURIComponent };
  vm.runInNewContext(source(file), sandbox, { filename: file });
  const api = sandbox.window.PAINEL_MODULES[name]();
  if (name !== 'partnerColaboradoresPermissions') return api;
  vm.runInNewContext(source('painel/public/app.partner-api.js'), sandbox);
  return Object.assign(api, sandbox.window.PAINEL_MODULES.partnerColaboradoresAccess());
}

function appWith(module: object, extra: object) {
  const app: any = { $nextTick: (fn: Function) => fn(), ...extra };
  Object.defineProperties(app, Object.getOwnPropertyDescriptors(module));
  return app;
}

describe('aba de permissões dos colaboradores', () => {
  it('entrega a mesma estrutura visual na Matriz e no parceiro', () => {
    const html = source('painel/public/index.html');
    expect(html).toContain("partnerColaboradoresSetTab('permissoes')");
    expect(html).toContain("colabTab === 'permissoes'");
    expect(html).toContain('Modelo de acesso');
    expect(html).toContain('Encerrar sessões');
    expect(html).toContain('Setores permitidos na Matriz');
    expect(html).toContain('class="permission-toggle"');
    expect(html).toContain('Estas permissões valem somente para esta unidade');
  });

  it('aplica modelo e salva somente a allowlist real do parceiro', async () => {
    const write = vi.fn().mockResolvedValue({});
    const load = vi.fn().mockResolvedValue(undefined);
    const app = appWith(moduleOf(
      'painel/public/app.partner-colaboradores.permissions.js', 'partnerColaboradoresPermissions',
    ), {
      partnerApiWrite: write, loadPartnerColaboradores: load,
      partnerColaboradores: {
        permissionModel: 'estoque', selected: { id: 'u1', name: 'Ana' },
        saving: false, detailLoading: false, detailError: null,
        detail: { loadedFor: 'u1', permissions: {} }, rows: [],
      },
    });
    app.partnerColaboradoresApplyPermissionModel();
    expect(app.partnerColaboradores.detail.permissions).toMatchObject({
      estoque: true, pedidos: true, retiradas: true, vendas: false, financeiro: false,
    });
    await app.partnerColaboradoresSavePermissions();
    expect(write).toHaveBeenCalledWith('equipe/u1/permissoes', 'PUT', expect.objectContaining({
      estoque: true, pedidos: true, retiradas: true,
    }));
  });

  it('separa balcão e consultas sem conceder conversas, salários ou permissões gerais', () => {
    const app = appWith(moduleOf(
      'painel/public/app.partner-colaboradores.permissions.js', 'partnerColaboradoresPermissions',
    ), { partnerColaboradores: { selected: { active: true }, permissionModel: 'vendedor', detail: {} } });
    const state = app.partnerColaboradores;
    app.partnerColaboradoresApplyPermissionModel();
    expect(state.detail.permissions).toMatchObject({
      vendas: true, minhas_vendas: true, atribuir_vendas: false, faturamento: false,
      comissoes_equipe: false, resumo: false, financeiro: false, batepapo: false,
    });
    expect(app.partnerPermissionDisabled('resumo')).toBe(true);
    state.detail.job_role = 'gerente';
    expect(app.partnerPermissionPreview()).not.toContain('Faturamento da loja');
    state.detail.job_role = 'vendedor';
    state.permissionModel = 'gerente';
    app.partnerColaboradoresApplyPermissionModel();
    expect(state.detail.job_role).toBe('gerente');
    expect(app.partnerPermissionPreview()).toContain('Comissões da equipe');
    expect(app.partnerPermissionPreview()).not.toContain('Financeiro');
    expect(state.detail.permissions).toMatchObject({
      vendas: true, minhas_vendas: true, atribuir_vendas: true, faturamento: true,
      comissoes_equipe: true, resumo: true, financeiro: false, batepapo: false,
    });
    expect(state.detail.permissions).toMatchObject({ negociar_preco: false, cancelar_vendas: false, ver_margem: false });
    Object.assign(state.detail.permissions, { negociar_preco: true, cancelar_vendas: true, ver_margem: true });
    state.detail.permissions.resumo = false;
    app.partnerPermissionChange('resumo', false);
    expect(state.detail.permissions.ver_margem).toBe(false);
    expect(app.partnerPermissionDisabled('ver_margem')).toBe(true);
    state.detail.permissions.vendas = false;
    app.partnerPermissionChange('vendas', false);
    state.detail.permissions.faturamento = false;
    app.partnerPermissionChange('faturamento', false);
    expect(state.detail.permissions).toMatchObject({
      atribuir_vendas: false, resumo: false, minhas_vendas: true, comissoes_equipe: true,
    });
    expect(app.partnerPermissionDisabled('atribuir_vendas')).toBe(true);
    for (const key of ['negociar_preco', 'cancelar_vendas']) {
      expect(app.partnerPermissionDisabled(key)).toBe(true);
      expect(state.detail.permissions[key]).toBe(false);
    }
    expect(state.permissionModel).toBe('custom');
    expect(Array.from(app.partnerColaboradoresPermissionMeta('batepapo')).slice(0, 2))
      .toEqual(['Avisos', 'Pedidos de foto da unidade']);
  });

  it('salva somente depois da prévia e respeita ajustes no modelo de gerente', async () => {
    const write = vi.fn().mockResolvedValue({});
    const app = appWith(moduleOf(
      'painel/public/app.partner-colaboradores.permissions.js', 'partnerColaboradoresPermissions',
    ), {
      partnerApiWrite: write, loadPartnerColaboradores: vi.fn(),
      partnerColaboradores: { permissionModel: 'gerente', selected: { id: 'x', active: true },
        detail: { loadedFor: 'x', job_role: 'vendedor', originalJob: 'vendedor', permissions: {} } },
    });
    app.partnerColaboradoresApplyPermissionModel();
    expect(write).not.toHaveBeenCalled();
    app.partnerColaboradores.detail.permissions.comissoes_equipe = false;
    expect(app.partnerPermissionPreview()).not.toContain('Comissões da equipe');
    await app.partnerColaboradoresSavePermissions();
    expect(write).toHaveBeenCalledWith('equipe/x/permissoes', 'PUT', expect.objectContaining({
      job_role: 'gerente', resumo: true, atribuir_vendas: true, financeiro: false, comissoes_equipe: false,
    }));
  });

  it('mostra ao proprietário todas as permissões efetivas do parceiro', () => {
    const app = appWith(moduleOf(
      'painel/public/app.partner-colaboradores.permissions.js', 'partnerColaboradoresPermissions',
    ), {});
    expect(Array.from(app.partnerColaboradoresVisiblePermissionKeys())).toEqual([
      'vendas', 'atribuir_vendas', 'negociar_preco', 'cancelar_vendas',
      'minhas_vendas', 'faturamento', 'comissoes_equipe', 'ver_margem',
      'resumo', 'estoque', 'pedidos', 'clientes', 'entregas', 'retiradas',
      'batepapo', 'financeiro', 'compras', 'colaboradores', 'catalogo',
    ]);
  });

  it('impede funcionário parceiro e administrador da Matriz de abrir abas sensíveis', () => {
    const partner = appWith(moduleOf(
      'painel/public/app.partner-colaboradores.finance.js', 'partnerColaboradoresFinance',
    ), {
      isPartnerPanel: () => true,
      panelWorkplace: { role: 'funcionario' },
      partnerColaboradoresOwner: () => false,
      partnerColaboradores: { tab: 'equipe', selected: null },
    });
    partner.partnerColaboradoresSetTab('remuneracao');
    expect(partner.partnerColaboradores.tab).toBe('equipe');

    const matrix = appWith(moduleOf(
      'painel/public/app.colaboradores.gestao.js', 'colaboradoresGestao',
    ), {
      adminUser: { role: 'admin' }, colabTab: 'equipe', colabAtivos: [],
    });
    matrix.colabSetTab('remuneracao');
    expect(matrix.colabTab).toBe('equipe');
  });

  it('aplica modelo da Matriz e usa endpoints protegidos para salvar e encerrar sessões', async () => {
    const put = vi.fn().mockResolvedValue({});
    const post = vi.fn().mockResolvedValue({});
    const app = appWith(moduleOf(
      'painel/public/app.colaboradores.permissions.js', 'colaboradoresPermissions',
    ), {
      apiPut: put, apiPost: post, colabPermissionModel: 'gerente', colabPermForm: {},
      colabPermAvailable: ['resumo', 'bot', 'vendas', 'retiradas', 'clientes', 'compras', 'estoque', 'logistica', 'financeiro', 'rede', 'marketing', 'colaboradores', 'catalogo'],
      colabPermLocked: false, colabSaving: false, colabSelectedId: 'c1',
      colabSelected: { id: 'c1', display_name: 'Ana', panel_role: 'admin' },
      colaboradores: [{ id: 'c1', display_name: 'Ana' }],
    });
    app.colabApplyPermissionModel();
    expect(app.colabPermForm).toMatchObject({
      resumo: true, bot: true, vendas: true, compras: true, estoque: true,
      logistica: true, financeiro: true, rede: true, marketing: true,
      colaboradores: true, catalogo: true,
    });
    await app.colabSalvarPermissoes();
    await app.colabEndSessions();
    expect(put).toHaveBeenCalledWith('/admin/api/colaboradores/c1/permissoes-operacao', app.colabPermForm);
    expect(post).toHaveBeenCalledWith('/admin/api/colaboradores/encerrar-sessoes', { id: 'c1' });
  });

  it('mantém os endpoints de sessão restritos ao dono e escopados no SQL', () => {
    const matrixRoute = source('src/admin/painel/route-colaboradores.ts');
    const partnerRoute = source('src/parceiro/route.ts');
    const matrixQuery = source('src/admin/painel/queries-colaboradores-acesso.ts');
    const partnerQuery = source('src/parceiro/queries.ts');
    expect(matrixRoute).toContain("'/admin/api/colaboradores/encerrar-sessoes', { preHandler: requireAdminOwner }");
    expect(partnerRoute).toContain("'/parceiro/:slug/api/funcionarios/:tokenId/encerrar-sessoes', { preHandler: ownerOnly }");
    expect(matrixQuery).toContain('mc.environment=$1 AND mc.id=$2');
    expect(partnerQuery).toContain('partner_unit_id=$3');
  });

  it('libera só o diretório da Matriz ao administrador autorizado e mantém escritas owner-only', () => {
    const route = source('src/admin/painel/route-colaboradores.ts');
    const ui = source('painel/public/app.colaboradores.js');
    const html = source('painel/public/index.html');
    expect(route).toContain("fastify.get('/admin/api/colaboradores', { preHandler: requireAdminAuth }");
    expect(route).toContain("fastify.post('/admin/api/colaboradores', { preHandler: requireAdminOwner }");
    expect(route).toContain("'/admin/api/colaboradores/senha', { preHandler: requireAdminOwner }");
    expect(ui).toContain("this.adminUser?.role === 'owner'");
    expect(ui).toContain("await this.apiGet('/admin/api/colaboradores')");
    expect(html).toContain("x-show=\"adminUser?.role === 'owner'\"");
  });
});
