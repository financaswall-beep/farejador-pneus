import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const setup = () => {
  const root: any = { window:{} };
  runInNewContext(readFileSync('parceiro/public/contas-loja.js','utf8'),root);
  const row = { id:'x',status:'open',amount:'150.00',open_amount:'150.00',due_date:'2026-12-05',description:'Peças' };
  const ok = () => vi.fn().mockResolvedValue(true);
  const app:any = Object.assign(root.window.partnerBills(), {
    panelPartnerToken:'a', currentPage:'financeiro', panelWorkplace:{name:'Local'}, isPartnerPanel:()=>true,
    hasPanelModule:()=>true,partnerFinanceiroOwner:()=>true,
    partnerFinanceiro:{payables:[row],receivables:[row],request:1},
    partnerFinanceiroCredit:ok(),partnerFinanceiroEdit:ok(),partnerFinanceiroDelete:ok(),partnerFinanceiroReceive:ok(),
    $refs:{billDialog:{showModal:vi.fn(),close:vi.fn()}},
  });
  return {app,row};
};
describe('ações financeiras na loja',()=>{
  it('não reabre o título desatualizado após perder a resposta de um recebimento parcial',async()=>{
    const {app,row}=setup();
    app.partnerFinanceiroReceive.mockResolvedValue(false);
    for(let i=0;i<2;i++){
      app.billOpen('receivable',row,'receber');app.bill.amount='40';app.bill.method='Pix';
      await app.billSubmit();app.billClose();
    }
    expect(app.partnerFinanceiroReceive).toHaveBeenCalledTimes(1);
    const refreshed={...row,open_amount:'110.00'};
    app.partnerFinanceiro.receivables=[refreshed];
    app.partnerFinanceiro.request++;
    app.billOpen('receivable',refreshed,'receber');
    expect(app.bill.balance).toBe(110);
  });
  it('recupera apenas a perda ainda não recuperada após encerramento',async()=>{
    const {app,row}=setup();
    const closed={...row,status:'written_off',open_amount:0,written_off_amount:100,recoverable_amount:'60.00'};
    expect(app.billAllowed('receivable',{...closed,status:'open'},'recuperar')).toBe(false);
    expect(app.billAllowed('receivable',{...closed,recoverable_amount:0},'recuperar')).toBe(false);
    app.partnerFinanceiro.receivables=[closed];
    app.billOpen('receivable',closed,'recuperar');
    expect(app.bill.balance).toBe(60);
    app.bill.amount='61';app.bill.reason='Pagamento';app.bill.method='Pix';await app.billSubmit();
    expect(app.partnerFinanceiroCredit).not.toHaveBeenCalled();
    app.bill.amount='60';await app.billSubmit();
    expect(app.partnerFinanceiroCredit).toHaveBeenCalledWith('recuperar',closed,expect.objectContaining({amount:60}));
  });
  it('envia à API o saldo que o operador viu antes de receber, baixar ou recuperar',async()=>{
    const {app,row}=setup();
    const ctx:any={window:{},crypto:{randomUUID:()=> 'chave'}};
    runInNewContext(readFileSync('painel/public/app.partner-financeiro.js','utf8'),ctx);
    const data=ctx.window.PAINEL_MODULES.partnerFinanceiro();
    const run=vi.fn().mockResolvedValue(true);
    Object.assign(app,data,{partnerFinanceiroRun:run,partnerFinanceiroOwner:()=>true});
    await app.partnerFinanceiroReceive(row,{amount:40,payment_method:'Pix'});
    await app.partnerFinanceiroCredit('perda',row,{amount:35,reason:'Motivo'});
    await app.partnerFinanceiroCredit('recuperar',{...row,written_off_amount:100,recoverable_amount:60},
      {amount:15,reason:'Motivo',payment_method:'Pix'});
    expect(run.mock.calls[0][3]).toMatchObject({amount:40,expected_open_amount:150});
    expect(run.mock.calls[1][3]).toMatchObject({amount:35,expected_open_amount:150});
    expect(run.mock.calls[2][3]).toMatchObject({amount:15,expected_written_off_amount:60});
  });
  it('fechar ou cancelar a revisão não lança recebimento, baixa ou perda',async()=>{
    for (const action of ['receber','perda','recuperar','renegociar','editar','cancelar']) {
      const {app,row}=setup();
      app.billOpen('receivable',{...row,status:action==='recuperar'?'written_off':'open',written_off_amount:action==='recuperar'?10:0},action);
      app.billClose();
      await app.billSubmit();
      for (const call of ['Credit','Receive','Edit','Delete']) expect(app['partnerFinanceiro'+call]).not.toHaveBeenCalled();
    }
  });
  it('protege folha, origem da venda, título com movimento e conta da Matriz',()=>{
    const {app,row}=setup();
    for (const patch of [{category:'employee'},{managed_by_matrix:true},{source_purchase_id:'id'},{paid_amount:10}]) {
      expect(app.billAllowed('payable',{...row,...patch},'editar')).toBe(false);
      expect(app.billAllowed('payable',{...row,...patch},'cancelar')).toBe(false);
    }
    for (const patch of [{managed_by_sale:true},{source_order_id:'id'},{received_amount:30},{installments:[{}]}]) {
      expect(app.billAllowed('receivable',{...row,...patch},'editar')).toBe(false);
    }
    app.partnerFinanceiroOwner=()=>false;
    expect(app.billAllowed('receivable',row,'receber')).toBe(true);
    for(const action of ['perda','renegociar','cancelar','editar']) expect(app.billAllowed('receivable',row,action)).toBe(false);
  });
  it('exige valor exato, método e confirmação e envia uma vez',async()=>{
    const {app,row}=setup();
    app.billOpen('receivable',row,'receber');
    app.bill.amount='150,01'; app.bill.method='Pix'; await app.billSubmit();
    expect(app.partnerFinanceiroReceive).not.toHaveBeenCalled();
    app.bill.amount='150,00'; app.bill.method=''; await app.billSubmit();
    expect(app.partnerFinanceiroReceive).not.toHaveBeenCalled();
    app.bill.method='Pix'; await Promise.all([app.billSubmit(),app.billSubmit()]);
    expect(app.partnerFinanceiroReceive).toHaveBeenCalledTimes(1);
    expect(app.partnerFinanceiroReceive).toHaveBeenCalledWith(row,{amount:150,payment_method:'Pix'});
  });
  it('exige motivo para renegociar e descarta a edição na troca de loja ou saldo',async()=>{
    const {app,row}=setup();
    app.billOpen('receivable',row,'renegociar');app.bill.date='2026-12-25';
    await app.billSubmit();expect(app.partnerFinanceiroCredit).not.toHaveBeenCalled();
    app.bill.reason='Acordo do cliente';await app.billSubmit();
    expect(app.partnerFinanceiroCredit).toHaveBeenCalledWith('renegociar',row,{due_date:'2026-12-25',reason:'Acordo do cliente'});
    app.billOpen('payable',row,'editar');app.panelPartnerToken='b';await app.billSubmit();
    expect(app.partnerFinanceiroEdit).not.toHaveBeenCalled();
    app.billOpen('payable',row,'cancelar');row.open_amount='100.00';await app.billSubmit();
    expect(app.partnerFinanceiroDelete).not.toHaveBeenCalled();
  });
});
