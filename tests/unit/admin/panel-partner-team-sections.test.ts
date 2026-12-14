import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function teamEditor() {
  const context: Record<string, any> = { window: {}, lucide: { createIcons() {} } };
  runInNewContext(readFileSync('painel/public/business-time.js', 'utf8'), context);
  const file = 'painel/public/app.partner-colaboradores.js';
  runInNewContext(readFileSync(file, 'utf8'), context, { filename: file });
  const app = context.window.PAINEL_MODULES.partnerColaboradores();
  context.window.confirm = vi.fn().mockReturnValue(true);
  runInNewContext(readFileSync('painel/public/app.partner-api.js', 'utf8'), context);
  Object.assign(app, context.window.PAINEL_MODULES.partnerColaboradoresAccess());
  const write = vi.fn().mockResolvedValue({ saved: true });
  const a = { id: 'A', active: true, job_role: 'vendedor' };
  const b = { id: 'B', active: true, job_role: 'estoque' };
  const get = vi.fn(async (path: string) => {
    if (path === 'equipe') return { members: [a, b] };
    if (path === 'funcionarios') return { rows: [] };
    const member = path.startsWith('equipe/A/') ? a : b;
    if (path.endsWith('/permissoes')) return { member, permissions: { vendas: member === a } };
    if (path.endsWith('/remuneracao')) return { member, base_salary: member === a ? 1100 : 2200 };
    if (path.endsWith('/comissao')) return { member, active: true, value: 5 };
    throw new Error(path);
  });
  Object.assign(app, {
    isPartnerPanel: () => true, panelWorkplace: { role: 'owner' },
    $nextTick: (fn: () => void) => fn(), partnerApiGet: get, partnerApiWrite: write,
  });
  return { app, a, b, get, write, state: app.partnerColaboradores, confirm: context.window.confirm };
}

describe('configuração do colaborador no moderno', () => {
  it('abre inativo sem buscar dados bloqueados e só recontrata após confirmação', async () => {
    const { app, a, state, get, write, confirm } = teamEditor();
    await app.partnerColaboradoresOpen({ ...a, active: false, revoked_at: '2026-12-01' });
    expect(get).not.toHaveBeenCalled();
    expect(state.detailError).toBeNull();
    expect(state.detailLoading).toBe(false);
    await app.partnerStaffAccess('pause');
    confirm.mockReturnValueOnce(false);
    await app.partnerStaffAccess('hire');
    expect(write).not.toHaveBeenCalled();
    await app.partnerStaffAccess('hire');
    expect(write).toHaveBeenCalledWith('funcionarios/A/reativar', 'POST', {});
  });

  it('suspende e libera só o acesso, e exige intenção distinta para desligar', async () => {
    const { app, a, state, write, confirm } = teamEditor();
    await app.partnerColaboradoresOpen(a);
    confirm.mockReturnValueOnce(false);
    await app.partnerStaffAccess('pause');
    expect(write).not.toHaveBeenCalled();
    await app.partnerStaffAccess('pause');
    expect(write).toHaveBeenLastCalledWith('funcionarios/A/acesso', 'PUT', { suspended: true });
    state.selected.access_suspended_at = '2026-12-14';
    await app.partnerStaffAccess('pause');
    expect(write).toHaveBeenLastCalledWith('funcionarios/A/acesso', 'PUT', { suspended: false });
    await app.partnerStaffAccess('end');
    expect(write).toHaveBeenLastCalledWith('funcionarios/A', 'DELETE', {});
    expect(write).toHaveBeenCalledTimes(3);
  });

  it('distingue o salário vigente do agendado e mostra as regras por item nos dois editores', async () => {
    const { app, a, state, get } = teamEditor();
    app.businessTodaySaoPaulo = () => '2026-12-14';
    app.formatCurrency = (v: number) => 'R$ ' + v;
    const member = { ...a, base_salary: 2000, salary_frequency: 'monthly', compensation_starts_on: '2026-12-01' };
    get.mockResolvedValueOnce({ member, permissions: {} })
      .mockResolvedValueOnce({ member, base_salary: 4000, starts_on: '2026-12-25' })
      .mockResolvedValueOnce({ member, starts_on: '2026-12-27', active: true, itemized: true, item_rules: {
        tire: { kind: 'fixed', value: 21 }, service: { kind: 'percent', value: 5 }, other: { kind: 'none', value: 0 },
      } });
    await app.partnerColaboradoresOpen(a);
    expect(app.partnerTeamSchedule('compensation')).toContain('25/12/2026. Salário vigente de R$ 2000 por mês.');
    expect(state.detail.compensation.base_salary).toBe(4000);
    expect(app.partnerTeamSchedule('commission')).toContain('27/12/2026');
    expect(['tire', 'service', 'other'].map(key => app.partnerTeamItem(key)))
      .toEqual(['R$ 21 por pneu', '5%', 'Sem comissão']);
    state.detail.compensation.starts_on = '2026-12-14';
    expect(app.partnerTeamSchedule('compensation')).toBe('Início da vigência em 14/12/2026.');
    const html = readFileSync('painel/public/index.html', 'utf8');
    expect(html.match(/partnerTeamSchedule\('compensation'\)/g)).toHaveLength(2);
    expect(html.match(/partnerTeamSchedule\('commission'\)/g)).toHaveLength(2);
    expect(html.match(/As regras por tipo de item substituem a comissão geral/g)).toHaveLength(2);
    expect(html.match(/x-show="!partnerColaboradores.detail.commission.itemized"/g)).toHaveLength(4);
  });

  it('compara o que será enviado e atualiza a referência somente após a confirmação', async () => {
    const { app, a, write, state } = teamEditor();
    await app.partnerColaboradoresOpen(a);
    await app.partnerColaboradoresSave();
    expect(write).not.toHaveBeenCalled();
    state.detail.compensation.base_salary = 1300;
    await app.partnerColaboradoresSave();
    await app.partnerColaboradoresSave();
    state.detail.commission.itemized = true;
    state.detail.commission.item_rules.tire = { kind: 'fixed', value: 12 };
    await app.partnerColaboradoresSave();
    state.detail.job_role = 'entregador';
    await app.partnerColaboradoresSave();
    state.detail.permissions.vendas = false;
    state.detail.commission.item_rules.tire.value = 18;
    await app.partnerColaboradoresSave();
    expect(write.mock.calls.map(([, , body]) => body.sections)).toEqual([
      ['compensation'], ['commission'], ['access'], ['access', 'commission'],
    ]);
  });

  it('ignora mudança de permissão pendente quando apenas o salário é salvo na aba financeira', async () => {
    const { app, a, write, state } = teamEditor();
    await app.partnerColaboradoresOpen(a);
    state.detail.permissions.financeiro = true;
    state.tab = 'remuneracao';
    state.detail.compensation.benefits.push({ name: 'Benefício', amount: 150 });
    await app.partnerColaboradoresSave();
    expect(write).toHaveBeenCalledWith('equipe/A/configuracao', 'PUT', expect.objectContaining({
      sections: ['compensation'], job_role: 'vendedor',
      compensation: expect.objectContaining({ base_salary: 1100 }),
      permissions: expect.any(Object), commission: expect.any(Object),
    }));
  });

  it('descarta respostas atrasadas ao trocar a pessoa e bloqueia dados de outro cadastro', async () => {
    const { app, a, b, get, write, state } = teamEditor();
    let release!: () => void;
    get.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ member: a, permissions: { vendas: true } });
    }));
    const first = app.partnerColaboradoresOpen(a);
    await app.partnerColaboradoresOpen(b);
    release();
    await first;
    expect(state.detail.compensation.base_salary).toBe(2200);
    state.detail.compensation.payment_day = 12;
    await app.partnerColaboradoresSave();
    expect(write).toHaveBeenCalledWith('equipe/B/configuracao', 'PUT', expect.objectContaining({
      sections: ['compensation'], job_role: 'estoque', permissions: expect.objectContaining({ vendas: false }),
    }));
    get.mockResolvedValueOnce({ member: b, permissions: {} });
    await app.partnerColaboradoresOpen(a);
    await app.partnerColaboradoresSave();
    expect(write).toHaveBeenCalledTimes(1);
    expect(state.detailError).toContain('indisponível nesta unidade');
  });

  it.each([
    ['payroll_payer_conflict', 'unidade pagadora'],
    ['collaborator_not_found', 'indisponível nesta unidade'],
  ])('explica %s e preserva a edição para uma nova tentativa', async (code, expected) => {
    const { app, a, state, write } = teamEditor();
    await app.partnerColaboradoresOpen(a);
    state.detail.compensation.base_salary = 2600;
    write.mockRejectedValueOnce({ code });
    await app.partnerColaboradoresSave();
    expect(state.detailError).toContain(expected);
    await app.partnerColaboradoresSave();
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1]![2].sections).toEqual(['compensation']);
  });
});
