import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function fixture() {
  const env: Record<string, any> = { window: {} };
  for (const file of ['painel/public/business-time.js', 'painel/public/app.partner-colaboradores.finance.js',
    'painel/public/app.partner-colaboradores.js', 'parceiro/public/contrato-equipe.js']) {
    runInNewContext(readFileSync(file, 'utf8'), env);
  }
  const mod = env.window.PAINEL_MODULES;
  const rows = [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Bruno' }];
  const units = ['centro', 'norte', 'sul'].map((slug, i) => ({
    slug, name: slug, active: true, job_role: 'gerente', payment_day: 8,
    salary_frequency: 'monthly', base_salary: i ? 0 : 4000, benefits: i ? 0 : 600,
  }));
  const agreement = { id: 'cid', job_role: 'gerente', starts_on: '2028-01-01', ends_on: null,
    payer_slug: 'centro', unit_slugs: ['centro', 'norte'], statements: [] as object[], status: 'active' };
  const info = { employer: 'Empresa A', units, month: '2028-01-01', contracts: [] as any[] };
  const get = vi.fn().mockResolvedValue(info);
  const write = vi.fn().mockResolvedValue({ ok: true, id: 'cid' });
  const app = {
    ...mod.partnerColaboradores(), ...mod.partnerColaboradoresFinance(), ...env.window.FarejadorTeamContract(),
    currentPage: 'colaboradores', panelPartnerSlug: 'centro', panelPartnerToken: 'token-ana',
    panelWorkplace: { role: 'owner' }, isPartnerPanel: () => true,
    partnerApiGet: get, partnerApiWrite: write, formatCurrency: (v: any) => 'R$ ' + v,
    $nextTick: (fn: () => void) => fn(),
  };
  app.partnerColaboradores.rows = rows;
  app.partnerColaboradoresSetTab('contratos');
  app.ct.member = 'a';
  return { app, rows, units, info, agreement, get, write, state: app.ct };
}

describe('Acordo de folha mensal do parceiro', () => {
  it('é local à aba do dono e não faz consultas para gerente, vendedor ou Matriz', async () => {
    const { app, get, write } = fixture();
    app.partnerColaboradores.tab = 'equipe';
    app.panelWorkplace.role = 'funcionario';
    app.partnerColaboradoresSetTab('contratos');
    expect(app.partnerColaboradores.tab).toBe('equipe');
    app.partnerColaboradores.tab = 'contratos';
    await app.ctLoad();
    app.isPartnerPanel = () => false;
    app.panelWorkplace.role = 'owner';
    await app.ctLoad();
    expect(get).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('exige duas lojas, uma pagadora com salário mensal, conferência e consentimento explícito', async () => {
    const { app, state, get, write } = fixture();
    await app.ctLoad();
    expect(get).toHaveBeenCalledWith('funcionarios/a/contratos');
    app.ctStart('create');
    expect(app.ctProblem()).toContain('mais uma loja');
    state.edit.slugs = ['centro', 'norte', 'sul'];
    expect(app.ctProblem()).toBe('');
    app.ctReview();
    await app.ctSave();
    expect(write).not.toHaveBeenCalled();
    state.edit.agreed = true;
    await Promise.all([app.ctSave(), app.ctSave()]);
    expect(write).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith('funcionarios/a/contratos', 'POST', {
      payer_slug: 'centro', unit_slugs: ['centro', 'norte', 'sul'], job_role: 'gerente', starts_on: '2028-01-01',
      expected: { base_salary: 4000, benefits: 600, payment_day: 8 }, confirm: true,
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(state.notice).toContain('registrado');
  });

  it('permite pagadora diferente da unidade aberta e bloqueia benefício duplicado ou salário semanal', async () => {
    const { app, units, state } = fixture();
    app.panelPartnerSlug = 'norte';
    await app.ctLoad();
    app.ctStart('create');
    state.edit.slugs = ['norte', 'centro'];
    expect(app.ctProblem()).toContain('pagadora');
    state.edit.payer = 'centro';
    expect(app.ctProblem()).toBe('');
    units[1]!.benefits = 1;
    expect(app.ctProblem()).toContain('benefícios');
    units[1]!.benefits = 0;
    units[0]!.salary_frequency = 'weekly';
    expect(app.ctProblem()).toContain('semanais');
    units[0]!.active = false;
    expect(app.ctProposal()).toBeNull();
  });

  it('não reutiliza a revisão depois de mudança de valor, operador ou unidade', async () => {
    const { app, units, state, write } = fixture();
    await app.ctLoad();
    app.ctStart('create');
    state.edit.slugs.push('norte');
    app.ctReview();
    state.edit.agreed = true;
    units[0]!.base_salary++;
    await app.ctSave();
    expect(state.edit.review).toBeNull();
    app.ctReview();
    state.edit.agreed = true;
    app.panelPartnerToken = 'outro';
    expect(app.ctMatches()).toBe(false);
    await app.ctSave();
    app.panelPartnerToken = 'token-ana';
    app.panelPartnerSlug = 'norte';
    expect(app.ctMatches()).toBe(false);
    await app.ctSave();
    expect(write).not.toHaveBeenCalled();
  });

  it('despreza respostas ao trocar de colaborador ou sair da aba', async () => {
    const { app, state, get, info } = fixture();
    let resolve!: (data: any) => void;
    get.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const first = app.ctLoad();
    state.member = 'b';
    await app.ctLoad();
    resolve({ ...info, employer: 'Acesso anterior' });
    await first;
    expect(state.data.employer).toBe('Empresa A');
    app.destroy();
    expect(app.ctMatches()).toBe(false);
  });

  it('não mostra zero em caso de dados incompletos e não repete POST incerto', async () => {
    const { app, state, get, write } = fixture();
    expect(app.ctMoney(null)).toBe('Indisponível');
    get.mockResolvedValueOnce({ units: [] });
    await app.ctLoad();
    expect(state.data).toBeNull();
    await app.ctLoad();
    app.ctStart('create');
    state.edit.slugs.push('norte');
    app.ctReview();
    state.edit.agreed = true;
    write.mockResolvedValueOnce({});
    await app.ctSave();
    await app.ctSave();
    expect(write).toHaveBeenCalledOnce();
    expect(state.data).toBeNull();
    expect(state.error).toContain('confirmação');
  });

  it('fecha no último dia real do mês e não permite cancelar se já há demonstrativo', async () => {
    const { app, state, info, agreement, write } = fixture();
    agreement.statements.push({ month: '2028-01-01', origins: [] });
    info.contracts = [agreement];
    await app.ctLoad();
    expect(app.ctMayStart()).toBe(false);
    app.ctStart('cancelar', agreement);
    expect(state.edit.review).toBeNull();
    app.ctStart('encerrar', agreement);
    state.edit.month = '2027-12';
    expect(app.ctProposal()).toBeNull();
    state.edit.month = '2028-02';
    app.ctReview();
    state.edit.agreed = true;
    await app.ctSave();
    expect(write).toHaveBeenCalledWith('funcionarios/a/contratos/cid/encerrar', 'POST',
      { ends_on: '2028-02-29', confirm: true });
  });

  it('não cancela mês anterior, não altera encerramento e respeita o início futuro do contrato', async () => {
    const { app, state, info, agreement } = fixture();
    info.contracts = [agreement];
    await app.ctLoad();
    agreement.starts_on = '2027-12-01';
    expect(app.ctCanCancel(agreement)).toBe(false);
    agreement.starts_on = '2028-03-01';
    agreement.status = 'scheduled';
    app.ctStart('encerrar', agreement);
    expect(state.edit.month).toBe('2028-03');
    state.edit.month = '2028-02';
    expect(app.ctProposal()).toBeNull();
    info.contracts[0].ends_on = '2028-03-31';
    expect(app.ctCanCancel(agreement)).toBe(false);
    state.edit.month = '2028-04';
    expect(app.ctProposal()).toBeNull();
  });

  it('cancelamento só com confirmação e trata fechamento concorrente', async () => {
    const { app, state, info, agreement, write } = fixture();
    info.contracts = [agreement];
    await app.ctLoad();
    app.ctStart('cancelar', agreement);
    await app.ctSave();
    expect(write).not.toHaveBeenCalled();
    state.edit.agreed = true;
    write.mockRejectedValueOnce({ code: 'payroll_period_closed' });
    await app.ctSave();
    expect(write).toHaveBeenCalledWith('funcionarios/a/contratos/cid/cancelar', 'POST', { confirm: true });
    expect(state.error).toContain('fechamento');
    expect(state.data).toBeNull();
  });
});
