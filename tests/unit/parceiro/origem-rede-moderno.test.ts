import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const seller = { id: 'v1', name: 'Vendedor' };
function setup(role = 'owner', rows: object[] = []) {
  const storage = new Map<string,string>();
  const ctx: Record<string, any> = {
    window: {}, crypto: { randomUUID: () => '0123456789' },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  };
  for (const file of ['parceiro/public/origem-venda.js','parceiro/public/venda-pendente.js','painel/public/app.partner-vendas.js']) {
    runInNewContext(readFileSync(file,'utf8'),ctx,{filename:file});
  }
  const get = vi.fn(async (path:string):Promise<unknown> => {
    if (path === 'filiais') return {rows};
    if (path === 'vendas/vendedores') return {can_assign:true,sellers:[seller]};
    return {found:false};
  });
  const post = vi.fn().mockResolvedValue({order_id:'ok'});
  const app = {
    ...ctx.window.PAINEL_MODULES.partnerVendas(),
    panelPartnerSlug:'loja', panelPartnerToken:'sessao', panelWorkplace:{role},
    isPartnerPanel:()=>true, hasPanelModule:()=>true,
    partnerApiGet:get, partnerApiWrite:post, loadPartnerVendas:vi.fn(),
  };
  app.partnerVendas.recovery=ctx.window.FarejadorSaleRecovery.bind('c'.repeat(64));
  const origin = ctx.window.FarejadorOrigemVenda;
  const toggle = (checked=true) => origin.toggle(app,checked);
  const start = async () => {
    await app.partnerVendasNew();
    app.partnerVendasAdd({stock_id:'pneu',quantity_on_hand:4,sale_price:150});
    return app.partnerVendas.form;
  };
  return {app,post,get,start,toggle,origin,storage};
}

describe('indicação manual da Rede no painel moderno', () => {
  it('inicia no balcão sem consultar a Rede nem incluir o motivo no envio local', async () => {
    const {app,start,post,get}=setup();
    const form=await start();
    expect(form).toMatchObject({source_tag:'walkin_balcao',source_reason:''});
    form.seller_token_id=seller.id;
    await app.partnerVendasSubmit();
    expect(get).not.toHaveBeenCalledWith('filiais');
    expect(post.mock.calls[0][2]).toMatchObject({source_tag:'walkin_balcao',seller_token_id:seller.id});
    expect(post.mock.calls[0][2]).not.toHaveProperty('source_reason');
    const html=readFileSync('painel/public/index.html','utf8');
    expect(html.includes('window.FarejadorOrigemVenda?.owner($data)')).toBe(true);
    expect(html.includes('x-model="partnerVendas.form.source_reason"')).toBe(true);
  });

  it.each(['funcionario','gerente','vendedor'])('bloqueia %s mesmo com permissão para atribuir vendedor',async role=>{
    const {app,start,post,get,toggle,origin}=setup(role);
    const form=await start();
    expect(form.canChooseSeller).toBe(true);
    expect(origin.owner(app)).toBe(false);
    await toggle();
    expect(form.source_tag).toBe('walkin_balcao');
    expect(get).not.toHaveBeenCalledWith('filiais');
    Object.assign(form,{source_tag:'2w',source_reason:'Indicação da Rede'});
    await app.partnerVendasSubmit();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([{status:'pending',accepts_network_orders:true},{status:'rejected',accepts_network_orders:true},
    {status:'approved',accepts_network_orders:false}])('não envia venda da filial %j nem a converte em venda local',async branch=>{
    const {app,start,toggle,post}=setup('owner',[{slug:'loja',...branch}]);
    const form=await start();
    await toggle();
    form.source_reason='Indicação da Rede';
    await app.partnerVendasSubmit();
    expect(form.error).toContain('Matriz');
    expect(post).not.toHaveBeenCalled();
    await toggle(false);
    expect(form.source_reason).toBe('');
    await app.partnerVendasSubmit();
    expect(post.mock.calls[0][2].source_tag).toBe('walkin_balcao');
  });

  it('valida o motivo, remove a delegação e limpa a origem depois do envio',async()=>{
    const {app,start,toggle,post}=setup('owner',[{slug:'outra',status:'pending'},
      {slug:'loja',status:'approved',accepts_network_orders:true}]);
    const form=await start();
    form.seller_token_id=seller.id;
    await toggle();
    expect(form.seller_token_id).toBe('');
    expect(form.canChooseSeller).toBe(false);
    for(const reason of ['', '    a123 ', 'x'.repeat(241)]){
      form.source_reason=reason;
      await app.partnerVendasSubmit();
      expect(form.error).toContain('5 a 240');
    }
    form.source_reason='  Pedido da Rede  ';
    form.seller_token_id=seller.id;
    await app.partnerVendasSubmit();
    expect(post).not.toHaveBeenCalled();
    form.seller_token_id='';
    await app.partnerVendasSubmit();
    expect(post.mock.calls[0][2]).toMatchObject({source_tag:'2w',source_reason:'Pedido da Rede'});
    expect(post.mock.calls[0][2]).not.toHaveProperty('seller_token_id');
    expect(app.partnerVendas.form).toMatchObject({open:false,source_tag:'walkin_balcao',source_reason:''});
  });

  it('mantém o envio bloqueado durante a consulta e descarta a resposta após trocar a loja ou fechar',async()=>{
    const {app,start,toggle,get,post}=setup();
    const form=await start();
    let release!:()=>void;
    get.mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve({rows:[]});}));
    const pending=toggle();
    form.source_reason='Indicação da Rede';
    await app.partnerVendasSubmit();
    expect(post).not.toHaveBeenCalled();
    app.panelPartnerSlug='outra';
    release(); await pending;
    await app.partnerVendasSubmit();
    expect(post).not.toHaveBeenCalled();
    app.partnerVendasClose(true);
    expect(app.partnerVendas.form).toMatchObject({source_tag:'walkin_balcao',source_reason:''});
  });

  it('não confirma origem com resultado incompleto e deixa o dono desmarcar e retentar',async()=>{
    const {app,start,toggle,get,post}=setup();
    const form=await start();
    get.mockRejectedValueOnce(new Error('offline'));
    await toggle();
    form.source_reason='Indicação da Rede';
    await app.partnerVendasSubmit();
    expect(post).not.toHaveBeenCalled();
    await toggle(false);
    await toggle();
    expect(form.source_reason).toBe('');
    form.source_reason='Indicação da Rede';
    post.mockRejectedValueOnce({status:403,code:'partner_sale_source_forbidden'});
    await app.partnerVendasSubmit();
    expect(form.open).toBe(true);
    expect(form.error).toContain('Rede');
    expect(form.source_tag).toBe('2w');
    expect(app.partnerVendas.recovery.key).toBeNull();
  });

  it('reenvia só o corpo original, sem guardar o motivo no navegador nem autorizar outro perfil',async()=>{
    const {app,start,toggle,post,storage}=setup();
    const form=await start();
    await toggle();
    form.source_reason='Pedido original da Rede';
    post.mockRejectedValueOnce(new Error('offline'));
    await app.partnerVendasSubmit();
    expect(JSON.stringify([...storage])).not.toContain('Pedido original da Rede');
    form.source_reason='Dado alterado';
    form.source_tag='walkin_balcao';
    app.panelWorkplace.role='funcionario';
    await app.partnerVendasSubmit();
    expect(post).toHaveBeenCalledTimes(1);
    app.panelWorkplace.role='owner';
    await app.partnerVendasSubmit();
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][2]).toMatchObject({source_tag:'2w',source_reason:'Pedido original da Rede',
      idempotency_key:post.mock.calls[0][2].idempotency_key});
    expect(storage.size).toBe(0);
  });
});
