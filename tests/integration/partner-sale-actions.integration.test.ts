import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll,beforeAll,expect,it } from 'vitest';
import { createPartnerFixture,getStockQty,type PartnerFixture } from './helpers/partner-fixtures.js';
import { applyMigrationFile,buildRestrictedConnectionString,startPostgres,stopPostgres,type IntegrationDb } from './helpers/postgres.js';

const app=Fastify();
let db:IntegrationDb, store:PartnerFixture, other:PartnerFixture, legacy:string,disabled:string;
let q:typeof import('../../src/parceiro/queries.js');
const session=async(id:string)=>(await q.mintPartnerSession('test',id))!.session_token;
const call=(token:string,path:string,method:'GET'|'DELETE'|'PUT'|'POST'='GET',payload?:object,unit=store)=>
  app.inject({method,url:'/parceiro/'+unit.slug+'/api/'+path,payload,headers:{authorization:'Bearer '+token}});
const access={vendas:true,estoque:false,pedidos:false,clientes:false,entregas:false,retiradas:false,
  resumo:false,financeiro:false,compras:false,colaboradores:false,catalogo:false};
const noActions={negociar_preco:false,cancelar_vendas:false,ver_margem:false};
const create=async (permissions:Record<string,boolean>={vendas:true})=>{
  const {id}=await q.createPartnerFuncionario(store.ctx,'Equipe',randomUUID(),randomUUID(),undefined,db.pool,'gerente');
  await q.upsertPartnerTokenPermissions(store.ctx,id,permissions,db.pool);
  return {id,token:await session(id)};
};
const sale=(price=150,key=randomUUID(),discount=0,orderDiscount=0)=>({
  items:[{partner_stock_id:store.stockId,quantity:1,unit_price:price,discount_amount:discount}],
  payment_method:'Pix',fulfillment_mode:'pickup',idempotency_key:key,discount_amount:orderDiscount,
});
const me=async(token:string)=>(await call(token,'me')).json().permissions;

beforeAll(async()=>{
  db=await startPostgres({throughMigration:'0317_partner_branch_requests.sql'});
  Object.assign(process.env,{NODE_ENV:'test',FAREJADOR_ENV:'test',OPERACAO_LOJA_PORTAL:'true',DATABASE_SSL:'false',
    DATABASE_URL:db.connectionString,PARTNER_DATABASE_URL:buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET:'test-secret',ADMIN_AUTH_TOKEN:'test-token'});
  q=await import('../../src/parceiro/queries.js');
  store=await createPartnerFixture(db.pool,{initialStockQty:50});
  other=await createPartnerFixture(db.pool);
  const old=async (vendas:boolean)=>{
    const {id}=await q.createPartnerFuncionario(store.ctx,'Antigo',randomUUID(),randomUUID(),undefined,db.pool);
    await db.pool.query('UPDATE network.partner_token_permissions SET allow_vendas=$2 WHERE token_id=$1',[id,vendas]);
    return id;
  };
  legacy=await old(true); disabled=await old(false);
  await applyMigrationFile(db.pool,'0318_partner_sale_actions.sql');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  (await import('../../src/parceiro/route-operation-team.js')).registerPartnerOperationTeamRoutes(app);
  (await import('../../src/parceiro/route-operation-buy-catalog.js')).registerPartnerBuyCatalogRoutes(app);
},240000);

afterAll(async()=>{
  await app.close();
  if(!db)return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

it('preserva vendas legadas sem dar margem nem autorizar ativação futura pelo cargo',async()=>{
  expect(await me(store.tokenPlain)).toMatchObject({negociar_preco:true,cancelar_vendas:true,ver_margem:true});
  const old=await session(legacy);
  expect(await me(old)).toMatchObject({...noActions,negociar_preco:true,cancelar_vendas:true});
  const response=await call(old,'vendas','POST',sale(123));
  expect(response.statusCode,response.body).toBe(200);
  expect((await call(old,'vendas/'+response.json().order_id,'DELETE')).statusCode).toBe(200);
  await q.upsertPartnerTokenPermissions(store.ctx,disabled,{vendas:true},db.pool);
  expect(await me(await session(disabled))).toMatchObject(noActions);
  const path='funcionarios/'+legacy+'/permissoes';
  const changed=await call(store.tokenPlain,path,'PUT',{vendas:true,negociar_preco:false});
  expect(changed.json().permissions).toMatchObject({...noActions,cancelar_vendas:true});
  expect((await call(old,'me')).statusCode).toBe(401);
  await call(store.tokenPlain,path,'PUT',{vendas:false,cancelar_vendas:true,negociar_preco:true});
  await call(store.tokenPlain,path,'PUT',{vendas:true});
  expect(await me(await session(legacy))).toMatchObject(noActions);
});

it('nega preço divergente, descontos e cancelamento sem permissão, sem alterar estoque',async()=>{
  const {id,token}=await create();
  expect(await me(token)).toMatchObject(noActions);
  const before=await getStockQty(db.pool,store.stockId);
  for(const input of [sale(100),sale(160),sale(150,randomUUID(),5),sale(150,randomUUID(),0,2)]){
    const res=await call(token,'vendas','POST',input);
    expect(res.statusCode,res.body).toBe(403);
    expect(res.json().error).toBe('partner_sale_price_forbidden');
  }
  const stale=sale(140);
  const staleReply=await call(token,'vendas','POST',{...stale,items:[{...stale.items[0],reference_unit_price:140}]});
  expect(staleReply.statusCode).toBe(409);
  expect(await getStockQty(db.pool,store.stockId)).toEqual(before);
  const done=await call(token,'vendas','POST',sale());
  expect(done.statusCode,done.body).toBe(200);
  const path='vendas/'+done.json().order_id;
  expect((await call(token,path,'DELETE')).json().error).toBe('partner_sale_cancel_forbidden');
  const edit='equipe/'+id+'/permissoes';
  const changed=await call(store.tokenPlain,edit,'PUT',{...access,negociar_preco:true});
  expect(changed.statusCode,changed.body).toBe(200);
  expect(changed.json().permissions).toMatchObject({...noActions,negociar_preco:true});
  const enabled=await session(id),request=sale(112,randomUUID(),2,10);
  expect((await call(enabled,'vendas','POST',request)).statusCode).toBe(200);
  expect((await call(enabled,path,'DELETE')).statusCode).toBe(403);
  await call(store.tokenPlain,edit,'PUT',{...access,negociar_preco:false,cancelar_vendas:true});
  const cancellation=await session(id);
  expect((await call(cancellation,'vendas','POST',request)).statusCode).toBe(200);
  expect((await call(cancellation,'vendas','POST',sale(122))).statusCode).toBe(403);
  expect((await call(cancellation,path,'DELETE')).statusCode).toBe(200);
  expect((await call(cancellation,path,'DELETE',undefined,other)).statusCode).toBe(401);
});

it('não aceita negociar sem preço de referência no estoque e preserva serviços com preço oficial',async()=>{
  const {token}=await create();
  const item=await db.pool.query(`INSERT INTO commerce.partner_stock_levels
    (environment,unit_id,item_name,item_type,is_tracked,quantity_on_hand,sale_price,stock_status,updated_by)
    VALUES ('test',$1,'Serviço','servico',false,0,NULL,'in_stock','test') RETURNING id`,[store.unitId]);
  const stock=item.rows[0].id;
  const request=()=>({...sale(),items:[{partner_stock_id:stock,unit_price:35,quantity:1}]});
  expect((await call(token,'vendas','POST',request())).json().error).toBe('partner_sale_price_missing');
  await db.pool.query('UPDATE commerce.partner_stock_levels SET sale_price=35 WHERE id=$1',[stock]);
  const answer=await call(token,'vendas','POST',request());
  expect(answer.statusCode,answer.body).toBe(200);
});

it('limita a margem ao resumo autorizado e protege custos, feed, equipe e compras',async()=>{
  const base={faturamento:true,resumo:true,estoque:true};
  const {id,token}=await create(base);
  const summary=async()=>{
    const res=await call(token,'resumo');
    expect(res.statusCode,res.body).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    return res.json().rows[0];
  };
  const safe=await summary();
  expect(safe).toMatchObject({sales_month:expect.anything(),orders_month:expect.anything()});
  expect(JSON.stringify(safe)).not.toMatch(/cogs|pending_cost|gross_result_month|result_|cash_|expenses_month|purchases_month/);
  for(const path of ['operacao/comprar','operacao/comprar/pedidos','equipe/desempenho','relatorios/pneus','relatorios/vendas','estoque']){
    expect((await call(token,path)).statusCode,path).toBe(403);
  }
  await q.upsertPartnerTokenPermissions(store.ctx,id,{...base,ver_margem:true},db.pool);
  const costs=await summary();
  expect(costs.known_cogs_month).toBeDefined();
  expect(costs.confirmed_result_month).toBeUndefined();
  await q.upsertPartnerTokenPermissions(store.ctx,id,{...base,financeiro:true,compras:true},db.pool);
  expect((await summary()).confirmed_result_month).toBeDefined();
  expect((await call(token,'operacao/comprar')).statusCode).toBe(200);
  await q.upsertPartnerTokenPermissions(store.ctx,id,{...base,faturamento:false},db.pool);
  expect((await call(token,'resumo')).statusCode).toBe(403);
  await q.upsertPartnerTokenPermissions(store.ctx,id,base,db.pool);
  expect(await me(token)).toMatchObject(noActions);
});

it('preserva compras autorizadas e oculta custos por item de quem tem apenas financeiro ou estoque',async()=>{
  const {purchase_id}=await q.registerPartnerPurchase(store.ctx,{
    supplier_name:'Fornecedor fictício',purchased_at:null,payment_method:'pix',payment_status:'paid_now',
    payable_due_date:null,notes:null,idempotency_key:randomUUID(),
    items:[{product_id:null,item_name:store.stockItemName,tire_size:'90/90-18',brand:'Michelin',
      tire_condition:'meia_vida',quantity:10,unit_cost:120,sale_price:150}],
  });
  const base={faturamento:true,resumo:true,estoque:true};
  const {id,token}=await create(base);
  expect((await call(token,'compras')).statusCode).toBe(403);
  expect((await call(token,'resumo')).body).not.toContain('Fornecedor fictício');
  await q.upsertPartnerTokenPermissions(store.ctx,id,{...base,financeiro:true},db.pool);
  const limited=await call(token,'compras');
  expect(limited.statusCode,limited.body).toBe(200);
  expect(limited.json().rows[0]).toMatchObject({id:purchase_id,items:[]});
  expect(Number(limited.json().rows[0].total_amount)).toBe(1200);
  expect(limited.body).not.toContain('unit_cost');
  await q.upsertPartnerTokenPermissions(store.ctx,id,{...base,compras:true,financeiro:false},db.pool);
  expect((await call(token,'compras')).json().rows[0].items[0]).toMatchObject({quantity:10,unit_cost:120});
  expect((await call(token,'resumo')).body).toContain('Fornecedor fictício');
});

it('calcula resultado bruto com venda realizada e só quando há custos conhecidos para todos os itens',async()=>{
  const {id}=await q.createPartnerFuncionario(other.ctx,'Gerente',randomUUID(),randomUUID(),undefined,db.pool,'gerente');
  const allowed={faturamento:true,resumo:true,ver_margem:true};
  await q.upsertPartnerTokenPermissions(other.ctx,id,allowed,db.pool);
  const token=await session(id);
  const summary=async()=>(await call(token,'resumo','GET',undefined,other)).json().rows[0];
  const register=()=>q.registerPartnerSale(other.ctx,{
    items:[{partner_stock_id:other.stockId,unit_price:150,quantity:2,discount_amount:10}],
    discount_amount:20,freight_amount:5,fulfillment_mode:'pickup',payment_method:'Pix',
    idempotency_key:randomUUID(),
  });
  await register();
  const row=await summary();
  expect(Number(row.sales_month)).toBe(275);
  expect(Number(row.known_cogs_month)).toBe(160);
  expect(Number(row.gross_result_month)).toBe(115);
  expect(row.confirmed_result_month).toBeUndefined();
  const {rows:[empty]}=await db.pool.query(`INSERT INTO commerce.partner_orders(environment,unit_id,total_amount,
    status,fulfillment_mode,awaiting_pickup) VALUES ('test',$1,200,'paid','pickup',false) RETURNING id`,[other.unitId]);
  expect((await summary()).gross_result_month).toBeNull();
  await db.pool.query("UPDATE commerce.partner_orders SET status='cancelled' WHERE id=$1",[empty.id]);
  await db.pool.query('UPDATE commerce.partner_stock_levels SET average_cost=NULL WHERE id=$1',[other.stockId]);
  await register();
  expect(await summary()).toMatchObject({has_pending_cost_month:true,gross_result_month:null});
});
