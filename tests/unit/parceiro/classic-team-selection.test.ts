import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function classicTeam() {
  const context: Record<string, any> = {
    window: {}, console: { warn: vi.fn() }, lucide: { createIcons() {} },
  };
  const app: Record<string, any> = {
    apiToken: 'local', saving: false, flash: vi.fn(), api: vi.fn(),
    errMessage: (error: Error) => error.message, $nextTick: (fn: () => void) => fn(),
  };
  for (const file of ['app.config.js', 'app.config.equipe.js']) {
    runInNewContext(readFileSync('parceiro/public/' + file, 'utf8'), context, { filename: file });
  }
  for (const name of ['config', 'configEquipe']) {
    const module = context.window.PARCEIRO_MODULES[name]();
    Object.defineProperties(app, Object.getOwnPropertyDescriptors(module));
  }
  const load = vi.spyOn(app, 'loadFuncConfig');
  const ana = { id: 'A', job_role: 'vendedor' };
  const caio = { id: 'B', job_role: 'estoque' };

  function open(member: typeof ana) {
    const salary = deferred<unknown>();
    app.api.mockResolvedValueOnce({ member, permissions: { vendas: member === ana } })
      .mockReturnValueOnce(salary.promise)
      .mockResolvedValueOnce({ member, active: true, kind: 'percent', value: member === ana ? 1 : 2 });
    const index = load.mock.calls.length;
    app.selectFuncionario(member);
    const done = load.mock.results[index]!.value;
    return {
      finish(amount: number, owner = member) {
        salary.resolve({ member: owner, base_salary: amount });
        return done;
      },
      fail() {
        salary.reject(new Error('Falha na remuneração'));
        return done;
      },
    };
  }
  const writes = () => app.api.mock.calls.filter(([, init]: any[]) => init?.method === 'PUT');
  return { app, ana, caio, open, writes };
}

describe('cadastro de funcionários no painel clássico', () => {
  it('avisa a vigência futura sem substituir o salário atual pelo novo valor', async () => {
    const { app, ana, open } = classicTeam();
    app.businessTodaySaoPaulo = () => '2026-12-14';
    app.formatDate = (s: string) => s.split('-').reverse().join('/');
    app.money = (v: number) => 'R$ ' + v;
    Object.assign(ana, { compensation_starts_on: '2026-12-01', base_salary: 600, salary_frequency: 'weekly' });
    await open(ana).finish(900);
    app.funcRemForm.starts_on = '2026-12-25';
    app.funcCommForm.starts_on = '2026-12-30';
    expect(app.funcScheduleNote('compensation')).toContain('25/12/2026. Salário vigente de R$ 600 por semana.');
    expect(app.funcScheduleNote('commission')).toContain('30/12/2026');
    app.funcCurrentPay.compensation_starts_on = null;
    expect(app.funcScheduleNote('compensation')).toContain('Sem salário vigente');
    app.funcRemForm.starts_on = '2026-12-14';
    expect(app.funcScheduleNote('compensation')).toBe('');
    const html = readFileSync('parceiro/public/index.html', 'utf8');
    expect(html).toContain('As regras por tipo de item substituem a comissão geral');
    expect(html).toContain("funcScheduleNote('compensation')");
    expect(html).toContain("funcScheduleNote('commission')");
  });

  it('mantém o salário, o cargo, as permissões e a comissão da última pessoa aberta', async () => {
    const { app, ana, caio, open, writes } = classicTeam();
    const a = open(ana);
    const b = open(caio);
    await b.finish(2200);
    await a.finish(1100);
    app.funcRemForm.payment_day = 10;
    await app.saveFuncConfig(ana);
    expect(writes()).toHaveLength(0);
    await app.saveFuncConfig(app.selectedFuncionario);
    expect(writes()).toHaveLength(1);
    const [path, init] = writes()[0];
    expect(path).toBe('equipe/B/configuracao');
    expect(JSON.parse(init.body)).toMatchObject({
      sections: ['compensation'],
      job_role: 'estoque', permissions: { vendas: false }, compensation: { base_salary: 2200 },
      commission: { value: 2 },
    });
  });

  it('bloqueia o envio durante a carga, após erro ou se uma das respostas for de outra pessoa', async () => {
    const { app, ana, caio, open, writes } = classicTeam();
    await open(ana).finish(1100);
    const b = open(caio);
    await app.saveFuncConfig(caio);
    await b.fail();
    expect(app.funcConfigError).toBe(true);
    await app.saveFuncConfig(caio);
    await open(caio).finish(1100, ana);
    expect(app.funcConfigError).toBe(true);
    await app.saveFuncConfig(caio);
    expect(writes()).toHaveLength(0);
    await open(caio).finish(2200);
    expect(app.funcConfigError).toBe(false);
    expect(app.funcConfigReady(caio)).toBe(true);
  });

  it('descarta a primeira resposta A e o erro B ao voltar rapidamente de B para A', async () => {
    const { app, ana, caio, open } = classicTeam();
    const first = open(ana);
    const second = open(caio);
    await open(ana).finish(1500);
    await first.finish(1100);
    await second.fail();
    expect(app.funcRemForm.base_salary).toBe(1500);
    expect(app.funcConfigReady(ana)).toBe(true);
    expect(app.funcConfigError).toBe(false);
    expect(app.flash).not.toHaveBeenCalled();
  });

  it('descarta a carga após troca de sessão ou encerramento da seleção', async () => {
    const { app, ana, open, writes } = classicTeam();
    const first = open(ana);
    app.apiToken = 'outra-sessao';
    await first.finish(1100);
    expect(app.funcConfigReady(ana)).toBe(false);
    const second = open(ana);
    app.selectedFuncionario = null;
    await second.finish(1100);
    await app.saveFuncConfig(ana);
    expect(writes()).toHaveLength(0);
  });

  it('bloqueia a troca e o duplo envio enquanto salva, liberando após uma falha', async () => {
    const { app, ana, caio, open, writes } = classicTeam();
    await open(ana).finish(1100);
    const save = deferred<unknown>();
    app.funcRemForm.base_salary = 1200;
    app.api.mockReturnValueOnce(save.promise);
    const pending = app.saveFuncConfig(ana);
    app.selectFuncionario(caio);
    await app.saveFuncConfig(ana);
    expect(app.selectedFuncionario).toBe(ana);
    expect(writes()).toHaveLength(1);
    save.reject(new Error('Falha na gravação'));
    await pending;
    expect(app.saving).toBe(false);
    expect(app.flash).toHaveBeenCalledWith('Falha na gravação');
    await open(caio).finish(2200);
    expect(app.funcConfigReady(caio)).toBe(true);
  });

  it('envia apenas os grupos editados e preserva alterações feitas durante a gravação', async () => {
    const { app, ana, open, writes } = classicTeam();
    await open(ana).finish(1100);
    await app.saveFuncConfig(ana);
    expect(writes()).toHaveLength(0);
    app.funcRemForm.benefits.push({ name: 'Alimentação', amount: 150 });
    const save = deferred<unknown>();
    app.api.mockReturnValueOnce(save.promise);
    const pending = app.saveFuncConfig(ana);
    app.funcRemForm.benefits[0].amount = 200;
    save.resolve({});
    await pending;
    await app.saveFuncConfig(ana);
    await app.saveFuncConfig(ana);
    app.funcCommForm.value = 8;
    await app.saveFuncConfig(ana);
    app.funcJobRole = 'entregador';
    await app.saveFuncConfig(ana);
    app.funcPermForm.entregas = true;
    app.funcRemForm.base_salary = 1700;
    await app.saveFuncConfig(ana);
    const bodies = writes().map(([, init]: any[]) => JSON.parse(init.body));
    expect(bodies.map((body: any) => body.sections)).toEqual([
      ['compensation'], ['compensation'], ['commission'], ['access'], ['access', 'compensation'],
    ]);
    expect(bodies[0].compensation.benefits[0].amount).toBe(150);
    expect(bodies[1].compensation.benefits[0].amount).toBe(200);
  });

  it.each([
    ['payroll_payer_conflict', 'unidade pagadora'],
    ['collaborator_not_found', 'indisponível nesta unidade'],
  ])('mostra uma mensagem clara e permite corrigir a operação em caso de %s', async (error, expected) => {
    const { app, ana, open, writes } = classicTeam();
    await open(ana).finish(1100);
    app.funcRemForm.base_salary = 2200;
    app.api.mockRejectedValueOnce({ payload: { error } });
    await app.saveFuncConfig(ana);
    expect(app.flash).toHaveBeenCalledWith(expect.stringContaining(expected));
    await app.saveFuncConfig(ana);
    expect(writes()).toHaveLength(2);
    expect(JSON.parse(writes()[1][1].body).sections).toEqual(['compensation']);
  });
});
