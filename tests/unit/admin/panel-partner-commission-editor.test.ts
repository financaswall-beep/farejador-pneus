import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function editor(tab = 'remuneracao', scheduled = false) {
  const ctx: Record<string, any> = { window: {}, lucide: { createIcons() {} } };
  for (const file of ['painel/public/business-time.js', 'painel/public/app.partner-colaboradores.js',
    'parceiro/public/comissao-equipe.js']) runInNewContext(readFileSync(file, 'utf8'), ctx, { filename: file });
  const a = { id: 'a', active: true }, b = { id: 'b', active: true };
  const get = vi.fn(async (path: string) => {
    if (path === 'equipe') return { members: [a, b] };
    if (path === 'funcionarios') return { rows: [] };
    const member = path.includes('/a/') ? a : b;
    if (path.endsWith('/permissoes')) return { member, permissions: { vendas: true } };
    if (path.endsWith('/remuneracao')) return { member, base_salary: 1500 };
    return { member, active: true, starts_on: scheduled ? '2027-01-01' : '2026-12-01',
      kind: scheduled ? 'fixed' : 'percent', value: scheduled ? 20 : 5, itemized: scheduled,
      item_rules: scheduled ? { tire: { kind: 'fixed', value: 20 } } : undefined };
  });
  const write = vi.fn().mockResolvedValue({ saved: true });
  const app = Object.assign(ctx.window.PAINEL_MODULES.partnerColaboradores(), ctx.window.FarejadorComissao(tab), {
    isPartnerPanel: () => true, currentPage: 'colaboradores', panelWorkplace: { role: 'owner' },
    panelPartnerSlug: 'loja', panelPartnerToken: 'sessao-ficticia', partnerApiGet: get, partnerApiWrite: write,
    $nextTick: (fn: () => void) => fn(), businessTodaySaoPaulo: () => '2026-12-14',
    formatCurrency: (n: number) => 'R$ ' + n,
  });
  const state = app.partnerColaboradores;
  state.tab = tab;
  state.rows = [a, b];
  const submit = async () => app.ccValidar() && app.partnerColaboradoresSave();
  return { app, a, b, state, get, write, submit };
}

describe('editor de comissão do proprietário no moderno', () => {
  it('usa o componente nas duas entradas e limita a edição ao proprietário', () => {
    const html = readFileSync('painel/public/index.html', 'utf8');
    expect(html).toContain('src="/comissao-equipe.js?');
    for (const tab of ['equipe', 'remuneracao']) expect(html).toContain("window.FarejadorComissao('" + tab + "')");
    expect(html.match(/ccValidar\(\) && partnerColaboradoresSave\(\)/g)).toHaveLength(2);
    expect(html.match(/x-if="ccDisponivel\(\)"/g)).toHaveLength(2);
    expect(html.match(/x-model="partnerColaboradores.detail.commission.starts_on"/g)).toHaveLength(2);
    expect(html.match(/x-model.number="partnerColaboradores.detail.commission.item_rules\[group.id\].value"/g)).toHaveLength(2);
  });

  it.each(['equipe','remuneracao'])('salva só a regra por item e a vigência na aba %s', async tab => {
    const { app, a, state, write, submit } = editor(tab);
    await app.partnerColaboradoresOpen(a);
    const rule = state.detail.commission;
    expect(app.ccPrevia()).toContain('5%');
    app.ccPorItem(true);
    rule.starts_on = '2027-01-01';
    rule.settlement_frequency = 'weekly';
    rule.item_rules.tire = { kind: 'fixed', value: 7.5 };
    rule.item_rules.service = { kind: 'percent', value: 8 };
    expect(app.partnerTeamSchedule('commission')).toContain('01/01/2027');
    expect(app.ccPrevia()).toContain('semanal');
    if (tab === 'remuneracao') state.detail.permissions.financeiro = true;
    await submit();
    await submit();
    expect(write).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith('equipe/a/configuracao','PUT', expect.objectContaining({
      sections: ['commission'], commission: expect.objectContaining({
        starts_on: '2027-01-01', active: true, settlement_frequency: 'weekly', itemized: true,
        item_rules: { tire: { kind: 'fixed', value: 7.5 }, service: { kind: 'percent', value: 8 }, other: { kind: 'none', value: 0 } },
      }),
    }));
  });

  it('não transforma automaticamente o valor por pneu em valor por venda', async () => {
    const { app, a, state, write, submit } = editor('remuneracao', true);
    await app.partnerColaboradoresOpen(a);
    expect(app.partnerTeamItem('tire')).toBe('R$ 20 por pneu');
    app.ccPorItem(false);
    await submit();
    expect(write).not.toHaveBeenCalled();
    expect(state.detailError).toContain('comissão');
    Object.assign(state.detail.commission, { kind:'fixed', value:12, starts_on:'2026-12-20' });
    expect(app.ccPrevia()).toContain('R$ 12 por venda');
    expect(app.ccAvisoData()).toContain('01/01/2027');
    await submit();
    expect(write.mock.calls[0][2].commission).toMatchObject({
      itemized:false,kind:'fixed',basis:'sale',value:12,item_rules:{tire:{kind:'none',value:0}},
    });
  });

  it('valida as regras antes do envio e aceita o encerramento datado', async () => {
    const { app, a, state, write, submit } = editor();
    await app.partnerColaboradoresOpen(a);
    const rule = state.detail.commission;
    app.ccPorItem(true);
    await submit();
    expect(state.detailError).toContain('tipo');
    for (const [group, kind, value] of [['service','fixed',9],['other','fixed',5],['tire','percent',101],
        ['service','percent',3.001], ['other','percent',-5], ['tire','fixed',0]] as const) {
      rule.item_rules[group] = { kind, value };
      await submit();
      expect(state.detailError).toBeTruthy();
      rule.item_rules[group] = { kind:'none', value:0 };
    }
    rule.item_rules.tire = { kind:'fixed',value:1 };
    rule.starts_on = '2027-02-31';
    await submit();
    expect(write).not.toHaveBeenCalled();
    rule.active = false;
    rule.starts_on = '2027-02-01';
    expect(app.ccPrevia()).toContain('desativada');
    await submit();
    expect(write.mock.calls[0][2]).toMatchObject({sections:['commission'],commission:{active:false,starts_on:'2027-02-01'}});
  });

  it('impede uso por funcionário ou depois da troca de sessão, loja, perfil ou pessoa', async () => {
    const { app, a, b, state, get, write, submit } = editor();
    let release!: () => void;
    get.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({member:a,permissions:{vendas:true}});
    }));
    const delayed = app.partnerColaboradoresOpen(a);
    expect(app.ccDisponivel()).toBe(false);
    await app.partnerColaboradoresOpen(b);
    release(); await delayed;
    expect(state.detail.loadedFor).toBe('b');
    expect(app.ccDisponivel()).toBe(true);
    state.detail.commission.value = 6;
    app.panelWorkplace.role = 'funcionario';
    await submit();
    app.panelWorkplace.role = 'owner';
    app.panelPartnerSlug = 'outra-loja';
    await submit();
    app.panelPartnerSlug = 'loja';
    app.panelPartnerToken = 'outra-sessao';
    await submit();
    app.panelPartnerToken = 'sessao-ficticia';
    state.selected = a;
    await submit();
    expect(write).not.toHaveBeenCalled();
  });

  it('preserva o rascunho se a gravação falhar e descarta resposta tardia depois de trocar a sessão', async () => {
    const { app, a, state, write, submit } = editor();
    await app.partnerColaboradoresOpen(a);
    state.detail.commission.value = 9;
    const before = state.detail.baseline.commission;
    write.mockRejectedValueOnce(new Error('erro'));
    await submit();
    expect(state.detailError).toBeTruthy();
    expect(state.detail.baseline.commission).toEqual(before);
    let release!: () => void;
    write.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({saved:true}); }));
    const pending = submit();
    await submit();
    app.panelPartnerToken = 'outra-sessao';
    release(); await pending;
    expect(write).toHaveBeenCalledTimes(2);
    expect(state.detail.baseline.commission).toEqual(before);
    expect(state.notice).not.toContain('salva');
  });
});
