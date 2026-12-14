import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { partnerScreen } from './helpers/partner-simple-dom.js';

const person = {
  display_name: 'João Silva', username: 'joao', role: 'funcionario',
  job_role: 'vendedor', unit_name: 'Unidade Centro', phone: '21999991234',
};
const ok = (payload: object) => ({ ok: true, json: async () => payload });
const photo = { ok: true, status: 200, blob: async () => ({ size: 250, type: 'image/webp' }) };

function setup() {
  const app = partnerScreen(true, { entregas: true });
  const { C, context, storage } = app;
  Object.assign(context, { queueMicrotask });
  for (const name of ['profile-view', 'profile']) {
    runInNewContext(readFileSync('painel/public/caixa-partner-' + name + '.js', 'utf8'), context);
  }
  storage.set('role', 'funcionario');
  C.partnerData.start = vi.fn();
  C.authenticatedFetch.mockImplementation(async (path: string) =>
    path.endsWith('/foto') ? { ok: true, status: 204 } : ok(person));
  return app;
}

describe('Meu perfil da operação do parceiro', () => {
  it('mostra a função da unidade no topo e no perfil e não a conserva após trocar de loja', async () => {
    const { C, node, root, setSession } = setup();
    C.authenticatedFetch.mockImplementation(async (path: string) =>
      path.endsWith('/foto') ? { ok: true, status: 204 } : ok({ ...person, job_role: 'colaborador' }));
    const employee = { ...person, job_role: 'colaborador', operation_role: 'gerente' };
    C.partnerHome.start(employee);
    expect(node('partner-home-operator').textContent).toBe('Gerente: João Silva');
    await node('partner-home-profile').click();
    await vi.waitFor(() => expect(root.textContent).toContain('Gerente'));
    expect(C.canModule('team')).toBe(false);
    C.partnerHome.reset();
    setSession('outra-loja');
    C.partnerHome.start({ ...employee, operation_role: 'colaborador' });
    expect(node('partner-home-operator').textContent).toBe('Colaborador: João Silva');
  });

  it.each([
    ['owner', 'gerente', 'Proprietário'], ['funcionario', 'vendedor', 'Vendedor'],
    ['funcionario', 'estoque', 'Estoquista'], ['funcionario', 'entregador', 'Entregador'],
    ['funcionario', undefined, 'Colaborador'],
  ])('preserva %s / %s mesmo com permissão de faturamento', (role, operation_role, title) => {
    const { C, node } = setup();
    C.partnerHome.start({ role, operation_role, display_name: 'Ana', permissions: { faturamento: true } });
    expect(node('partner-home-operator').textContent).toBe(title + ': Ana');
  });

  it('abre pelo avatar sem exigir vendas, preserva Minha loja e não dá acesso à Matriz', async () => {
    const { C, node, root, button, location } = setup();
    C.partnerHome.start(person);
    await node('partner-home-profile').click();
    await vi.waitFor(() => expect(root.textContent).toContain('João Silva'));
    expect(location.hash).toBe('#meu-perfil');
    expect(C.initialOperationTab()).toBe('partner-account');
    expect(node('partner-home-profile').attributes['aria-current']).toBe('page');
    expect(root.textContent).toContain('(21) 99999-1234');
    expect(root.textContent).toContain('Vendedor');
    expect(root.textContent).not.toContain('Comissão');
    await button('Minha loja').click();
    expect(location.hash).toBe('#minha-loja');
    expect(C.initialOperationTab()).toBe('partner-profile');
    expect(root.textContent).not.toContain('Gerencie sua equipe');
    expect(partnerScreen(false).C.authorizedOperationTab('partner-account')).not.toBe('partner-account');
  });

  it('a chegada da foto e as atualizações de pedidos preservam o formulário aberto', async () => {
    const { C, root, button, node, context } = setup();
    let deliver!: (value: typeof photo) => void;
    C.authenticatedFetch.mockReturnValueOnce(new Promise(resolve => { deliver = resolve; }));
    C.partnerHome.start(person);
    await node('partner-home-profile').click();
    await vi.waitFor(() => expect(button('Editar celular')).toBeDefined());
    Object.assign(root.querySelector('.pf-identity')!, { contains: () => false });
    await button('Editar celular').click();
    const input = root.querySelector('input')!;
    input.value = '(21) 98765-4321';
    deliver(photo);
    await vi.waitFor(() => expect(button('Alterar foto')).toBeDefined());
    C.partnerHome.render();
    expect(root.querySelector('input')).toBe(input);
    expect(input.value).toBe('(21) 98765-4321');
    expect(node('partner-home-avatar').attributes.src).toBe('blob:photo');
    C.partnerHome.reset();
    expect(context.URL.revokeObjectURL).toHaveBeenCalledWith('blob:photo');
    expect(node('partner-home-avatar').attributes.src).toBeUndefined();
    expect(root.textContent).toBe('');
  });

  it('descarta foto e perfil pendentes após a troca de operador', async () => {
    const { C, node, root, setSession, context } = setup();
    let deliver!: () => void;
    const pending = new Promise<void>(resolve => { deliver = resolve; });
    C.authenticatedFetch.mockReturnValueOnce(pending.then(() => photo))
      .mockReturnValueOnce(pending.then(() => ok(person)));
    C.partnerHome.start(person);
    await node('partner-home-profile').click();
    C.partnerHome.reset();
    setSession('segunda-sessao');
    C.partnerHome.start({ display_name: 'Maria' });
    deliver();
    await new Promise(resolve => setImmediate(resolve));
    expect(context.URL.createObjectURL).not.toHaveBeenCalled();
    expect(root.textContent).not.toContain('João');
    expect(node('partner-home-avatar').attributes.src).toBeUndefined();
    expect(C.authenticatedFetch.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it('mantém somente dados da sessão, loja e saída para um acesso compartilhado', async () => {
    const { C, node, root, button } = setup();
    C.authenticatedFetch.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: 'personal_session_required' }) });
    C.partnerHome.start({ display_name: 'Balcão compartilhado', username: 'balcao' });
    await node('partner-home-profile').click();
    await vi.waitFor(() => expect(root.textContent).toContain('Balcão compartilhado'));
    expect(button('Minha loja')).toBeDefined();
    expect(button('Sair da conta')).toBeDefined();
    for (const label of ['Editar celular', 'Adicionar foto', 'Alterar senha']) expect(button(label)).toBeUndefined();
  });
});
