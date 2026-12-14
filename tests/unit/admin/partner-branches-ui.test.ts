import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, it, expect, vi } from 'vitest';

function setup(matrix = false) {
  const context: any = { window: {}, crypto: { randomUUID: vi.fn(() => 'ficticia') } };
  runInNewContext(readFileSync('parceiro/public/filiais.js', 'utf8'),context);
  const app = context.window.partnerBranches(matrix);
  const row = {id:'filial',status:'pending',name:'Filial 1',blockers:[]};
  const get = vi.fn().mockResolvedValue({rows:[row]});
  const post = vi.fn().mockResolvedValue({row});
  const dialog = { open:false, showModal: vi.fn(), close: vi.fn() };
  Object.assign(app, {
    isPartnerPanel:()=>!matrix, isMatrixPanel:()=>matrix, panelWorkplace:{role:'owner'},
    adminUser:{role:'owner'}, $refs:{branchDialog:dialog},
    partnerApiGet:matrix ? undefined : get, partnerApiWrite:matrix ? undefined : post,
    apiGet:matrix ? get : undefined, apiPost:matrix ? post : undefined,
  });
  return {app,row,post,get};
}

describe('solicitação de filial e decisão da Rede', () => {
  it('exibe o DDD após receber os celulares e fixos internacionais da API',()=>{
    const {app}=setup(true);
    expect(app.branchContact({address:'Rua 1',city:'Niterói',phone:'+5521987654321'}))
      .toBe('Rua 1 · Niterói · (21) 98765-4321');
    expect(app.branchContact({phone:'+552134567890'})).toBe('(21) 3456-7890');
  });
  it('somente o dono cria e uma repetição sem confirmação mantém a chave', async () => {
    const {app,post,get} = setup();
    app.panelWorkplace.role='funcionario';
    await app.branchesShow();
    expect(get).not.toHaveBeenCalled();
    app.panelWorkplace.role='owner';
    await app.branchesShow();
    Object.assign(app.branchForm, {name:'  Loja nova ',city:'Rio de Janeiro',address:'Av. Brasil, 101'});
    app.branchPhone({target:{value:'21 telefone 987654321'}});
    expect(app.branchForm.phone).toBe('(21) 98765-4321');
    post.mockRejectedValueOnce(new Error('timeout'));
    await app.submitBranch();
    expect(app.branchAlert).toContain('sem confirmação');
    await app.submitBranch();
    expect(post).toHaveBeenCalledWith('filiais','POST',{ name:'Loja nova',city:'Rio de Janeiro',
      address:'Av. Brasil, 101',phone:'21987654321',idempotency_key:'ficticia' });
    expect(post.mock.calls[0]).toEqual(post.mock.calls[1]);
    expect(app.branchForm.phone).toBe('');
    app.branchChoose(app.branchRows[0],'approved');
    expect(app.branchReview).toBeNull();
  });
  it('bloqueios impedem aprovação e revisão precisa de um motivo',async()=>{
    const {app,post,row}=setup(true);
    await app.branchesShow();
    const blocked={...row,blockers:['Sem cobertura']};
    app.branchChoose(blocked,'approved');
    expect(app.branchReview).toBeNull();
    app.branchChoose(blocked,'rejected');
    await app.confirmReview(blocked);
    expect(post).not.toHaveBeenCalled();
    app.branchReason='Cadastrar cobertura';
    await app.confirmReview(blocked);
    expect(post).toHaveBeenCalledWith('/admin/api/partners/branches/filial/review',
      {decision:'rejected',reason:'Cadastrar cobertura'});
    app.branchChoose(row,'approved');
    app.adminUser.role='admin';
    await app.confirmReview(row);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('uma consulta encerrada não exibe dados após troca de unidade', async()=>{
    const {app}=setup();
    const request=app.branchesShow();
    app.dismissBranches();
    await request;
    expect(app.branchRows).toEqual([]);
    expect(app.branchesOpen).toBe(false);
  });
});
