import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { startPostgres, stopPostgres, buildRestrictedConnectionString, type IntegrationDb } from './helpers/postgres.js';

const app = Fastify();
let db: IntegrationDb, store: PartnerFixture, other: PartnerFixture;
let sales: typeof import('../../src/parceiro/queries.js');
let employee: string, colleague: string, myOrder: string, theirOrder: string, person: string;
const path = (route: string, unit = store) => '/parceiro/' + unit.slug + '/api/' + route;
const read = (route: string, token: string, unit = store) =>
  app.inject({ url: path(route, unit), headers: { authorization: 'Bearer ' + token } });
const session = async () => (await sales.mintPartnerSession('test', employee)).session_token;
const save = (permissions: Record<string, boolean>, token = store.tokenPlain) =>
  app.inject({ method: 'PUT', url: path('funcionarios/' + employee + '/permissoes'),
    headers: { 'x-partner-token': token }, payload: permissions });

async function profile(permissions: Record<string, boolean>) {
  const result = await save({ vendas: false, minhas_vendas: false, atribuir_vendas: false,
    faturamento: false, comissoes_equipe: false, ...permissions });
  expect(result.statusCode, result.body).toBe(200);
  return session();
}

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env, { NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: db.connectionString,
    PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString), DATABASE_SSL: 'false',
    CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'fixture-test' });
  sales = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  (await import('../../src/parceiro/route-operation-team.js')).registerPartnerOperationTeamRoutes(app);
  await app.ready();
  store = await createPartnerFixture(db.pool, { initialStockQty: 10 });
  other = await createPartnerFixture(db.pool);
  async function create(name: string) {
    const staff = await sales.createPartnerFuncionario(store.ctx, name, name, randomUUID(), undefined, db.pool, 'vendedor');
    await sales.upsertPartnerTokenPermissions(store.ctx, staff.id, { vendas: true, minhas_vendas: true }, db.pool);
    return staff.id;
  }
  employee = await create('vendedor.teste');
  colleague = await create('colega.teste');
  person = (await db.pool.query('SELECT person_id FROM network.partner_access_tokens WHERE id=$1', [employee])).rows[0].person_id;
  const { savePartnerOperationCommissionRule } = await import('../../src/parceiro/operation-team.js');
  const { emptyCommissionItemRules } = await import('../../src/shared/operation-team.js');
  await savePartnerOperationCommissionRule(store.ctx, colleague, {
    active: true, kind: 'percent', basis: 'revenue', value: 10, starts_on: '2025-01-01',
    itemized: false, item_rules: emptyCommissionItemRules(), settlement_frequency: 'monthly',
  }, db.pool);
  const sale = (shop: PartnerFixture, price: number, seller?: string) => sales.registerPartnerSale(shop.ctx, {
    items: [{ partner_stock_id: shop.stockId, quantity: 1, unit_price: price }],
    source_tag: 'walkin_balcao', payment_method: 'Pix', payment_status: 'received', fulfillment_mode: 'pickup',
    ...(seller ? { seller_token_id: seller } : {}), idempotency_key: randomUUID(),
  });
  myOrder = (await sale(store, 75, employee)).order_id;
  theirOrder = (await sale(store, 150, colleague)).order_id;
  await sale(store, 90);
  await sale(other, 900);
}, 180000);

afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

describe('Consultas do parceiro por funcionário e unidade', () => {
  it('mantém as datas de efetivação para faturamento sem conceder acesso aos clientes', async () => {
    const f = await createPartnerFixture(db.pool, { initialStockQty: 10 });
    const staff = await sales.createPartnerFuncionario(f.ctx, 'Equipe', randomUUID(), randomUUID(), undefined, db.pool, 'vendedor');
    await sales.upsertPartnerTokenPermissions(f.ctx, staff.id, { faturamento: true }, db.pool);
    const token = (await sales.mintPartnerSession('test', staff.id)).session_token;
    const delivery = await sales.registerPartnerSale(f.ctx, {
      customer_name: 'Privado', customer_phone: '+5521999990000', delivery_address: 'Rua Privada, 12',
      items: [{ partner_stock_id: f.stockId, quantity: 1, unit_price: 150 }],
      payment_method: 'A receber', payment_status: 'receivable', fulfillment_mode: 'delivery',
      source_tag: 'walkin_balcao', idempotency_key: randomUUID(),
    });
    const pickup = (await db.pool.query<{ id: string }>(
      `SELECT commerce.register_partner_local_order(
         'test',$1,'Privado',NULL,$2::jsonb,'A receber','pickup',NULL,'integration:vendas',$3,'2w',0,0,true
       ) AS id`,
      [f.unitId, JSON.stringify([{ partner_stock_id: f.stockId, quantity: 1, unit_price: 75 }]), randomUUID()],
    )).rows[0]!.id;
    await db.pool.query("UPDATE commerce.partner_orders SET created_at=now()-interval '40 days' WHERE unit_id=$1", [f.unitId]);
    await sales.updatePartnerDeliveryStatus(f.ctx, delivery.order_id, {
      delivery_status: 'delivered', payment_method: 'Pix', delivery_courier: 'Privado',
    });
    await sales.markPartnerPickupRetrieved(f.ctx, pickup, { payment_method: 'Pix' });
    const list = await read('vendas', token, f);
    expect(list.statusCode, list.body).toBe(200);
    expect(list.body).not.toMatch(/Privad|customer_|delivery_address|delivery_courier|21999990000/);
    expect(list.json().rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ order_id: delivery.order_id, delivered_at: expect.any(String), retrieved_at: null }),
      expect.objectContaining({ order_id: pickup, retrieved_at: expect.any(String), delivered_at: null }),
    ]));
    for (const row of list.json().rows) {
      expect(Date.parse(row.created_at)).toBeLessThan(Date.parse(row.delivered_at || row.retrieved_at));
    }
  });

  it('não grava a venda nem identifica o cliente quando o cadastro foi excluído ou é de outra loja', async () => {
    const own = await sales.createPartnerCustomer(store.ctx, { name: 'Cliente Excluído', phone: '21999990001' });
    const foreign = await sales.createPartnerCustomer(other.ctx, { name: 'Cliente Externo', phone: '21999990002' });
    expect(own.customer_id).toBeTruthy();
    expect(foreign.customer_id).toBeTruthy();
    await sales.deletePartnerCustomer(store.ctx, own.customer_id!);
    const before = (await read('vendas', store.tokenPlain)).json();
    for (const customer_id of [own.customer_id, foreign.customer_id]) {
      const result = await app.inject({
        method: 'POST', url: path('vendas'), headers: { authorization: 'Bearer ' + store.tokenPlain },
        payload: {
          customer_id, payment_method: 'Pix', payment_status: 'received', fulfillment_mode: 'pickup',
          source_tag: 'walkin_balcao', idempotency_key: randomUUID(),
          items: [{ partner_stock_id: store.stockId, quantity: 1, unit_price: 150 }],
        },
      });
      expect(result.statusCode, result.body).toBe(422);
      expect(result.json()).toEqual({ error: 'Cliente nao encontrado nesta unidade.' });
    }
    expect((await read('vendas', store.tokenPlain)).json()).toEqual(before);
  });

  it('restringe lista, detalhe, resumo e comissões mesmo com o antigo Resumo habilitado', async () => {
    const token = await profile({ vendas: true, minhas_vendas: true, resumo: true });
    const list = await read('vendas?arquivados=1', token);
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().rows.map((r: { order_id: string }) => r.order_id)).toEqual([myOrder]);
    expect((await read('minhas-vendas', token)).json().summary.sales_count).toBe(1);
    expect((await read('minhas-vendas/' + theirOrder, token)).statusCode).toBe(404);
    expect((await read('minhas-vendas/' + myOrder, token)).statusCode).toBe(200);
    for (const route of ['resumo', 'faturamento', 'comissao/equipe', 'financeiro-comissoes', 'equipe/desempenho']) {
      expect((await read(route, token)).statusCode, route).toBe(403);
    }
    expect((await read('me', token)).json().permissions.resumo).toBe(false);
  });

  it('permite registrar sem histórico e revoga sessões na troca de acesso', async () => {
    const old = await session();
    const token = await profile({ vendas: true, minhas_vendas: false });
    expect((await read('me', old)).statusCode).toBe(401);
    for (const route of ['meu-desempenho', 'minhas-vendas', 'vendas']) {
      expect((await read(route, token)).statusCode).toBe(403);
    }
    expect((await read('vendas/vendedores', token)).statusCode).toBe(200);
    expect((await read('me', token)).json().permissions).toMatchObject({ vendas: true, minhas_vendas: false });
  });

  it('habilita consulta pessoal sem abrir o Balcão ou a atribuição', async () => {
    const token = await profile({ vendas: false, minhas_vendas: true, atribuir_vendas: true });
    const { listOperationWorkplaces } = await import('../../src/admin/caixa/operation-auth.js');
    const places = await listOperationWorkplaces('test', person, db.pool);
    expect(places).toHaveLength(1);
    expect(places[0].modules).toMatchObject({ vendas: false, minhas_vendas: true });
    expect((await read('minhas-vendas', token)).json().summary.sales_count).toBe(1);
    expect((await read('vendas/vendedores', token)).statusCode).toBe(403);
    const post = await app.inject({ method: 'POST', url: path('vendas'), headers: { authorization: 'Bearer ' + token }, payload: {} });
    expect(post.statusCode).toBe(403);
    const config = await read('funcionarios/' + employee + '/config', store.tokenPlain);
    expect(config.json().permissions.atribuir_vendas).toBe(false);
  });

  it('faturamento não libera comissão, caixa ou outra loja', async () => {
    const token = await profile({ faturamento: true, comissoes_equipe: false });
    expect((await read('faturamento', token)).json()).toEqual({ sales_month: 315 });
    const rows = (await read('vendas', token)).json().rows;
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toHaveProperty('total_amount');
      for (const field of ['customer_cpf', 'customer_name', 'contact_phone', 'delivery_address', 'notes', 'photo_request_id']) {
        expect(row).not.toHaveProperty(field);
      }
    }
    expect((await read('comissao/equipe', token)).statusCode).toBe(403);
    expect((await read('resumo', token)).statusCode).toBe(403);
    expect((await read('faturamento', token, other)).statusCode).toBe(401);
  });

  it('comissão da equipe independe de resumo, não inclui faturamento e não libera pagamento', async () => {
    const token = await profile({ comissoes_equipe: true, faturamento: false });
    const report = await read('comissao/equipe', token);
    expect(report.statusCode).toBe(200);
    const row = report.json().rows.find((r: { token_id: string }) => r.token_id === colleague);
    expect(row.commission_amount).toBe(15);
    expect(row).not.toHaveProperty('gross_sales');
    expect(row).not.toHaveProperty('commission_value');
    expect((await read('financeiro-comissoes', token)).statusCode).toBe(403);
    expect((await read('faturamento', token)).statusCode).toBe(403);
    expect((await read('vendas', token)).statusCode).toBe(403);
  });

  it('não aceita promoção pelo próprio funcionário. O dono mantém a visão geral', async () => {
    const token = await profile({ vendas: true, minhas_vendas: true, comissoes_equipe: false });
    const promote = await app.inject({ method: 'PUT', url: path('funcionarios/' + employee + '/permissoes'),
      headers: { authorization: 'Bearer ' + token }, payload: { faturamento: true } });
    expect(promote.statusCode).toBe(403);
    expect((await read('vendas', store.tokenPlain)).json().rows).toHaveLength(3);
    expect((await read('comissao/equipe', store.tokenPlain)).json().total_commission).toBe(15);
    expect((await read('faturamento', token)).statusCode).toBe(403);
  });

  it('compartilha o perfil entre app e painel, preservando os novos acessos ao salvar pelo formulário antigo', async () => {
    const oldSession = await profile({ vendas: true });
    const config = 'funcionarios/' + employee + '/config';
    const route = 'equipe/' + employee + '/permissoes';
    const initial = (await read(config, store.tokenPlain)).json().permissions;
    const granted = { atribuir_vendas: true, minhas_vendas: true, comissoes_equipe: true, faturamento: true };
    const written = await app.inject({ method: 'PUT', url: path(route),
      headers: { authorization: 'Bearer ' + store.tokenPlain },
      payload: { ...initial, vendas: true, resumo: true, ...granted } });
    expect(written.statusCode, written.body).toBe(200);
    expect(written.json().permissions).toMatchObject(granted);
    expect((await read('me', oldSession)).statusCode).toBe(401);
    const renewed = await session();
    expect((await read('resumo', renewed)).statusCode).toBe(200);
    expect((await read('comissao/equipe', renewed)).statusCode).toBe(200);
    expect((await read(config, store.tokenPlain)).json().permissions).toMatchObject(granted);
    expect((await save({ vendas: true })).statusCode).toBe(200);
    expect((await read(route, store.tokenPlain)).json().permissions).toMatchObject(granted);
    expect((await read('me', renewed)).statusCode).toBe(401);
  });

  it('mostra Gerente apenas no vínculo genérico de gestão sem alterar cargo ou autorizações', async () => {
    const generic = await sales.createPartnerFuncionario(store.ctx, 'Bia', 'bia.teste', randomUUID(), undefined, db.pool);
    const management = { vendas: true, atribuir_vendas: true, faturamento: true, resumo: true };
    const inspect = async (access: Record<string, boolean>) => {
      await sales.upsertPartnerTokenPermissions(store.ctx, generic.id, access, db.pool);
      const token = (await sales.mintPartnerSession('test', generic.id)).session_token;
      const response = await read('me', token);
      expect(response.statusCode).toBe(200);
      return { token, me: response.json() };
    };
    const { me, token } = await inspect(management);
    expect(me).toMatchObject({ role: 'funcionario', operation_role: 'gerente',
      permissions: { comissoes_equipe: false, financeiro: false, colaboradores: false } });
    expect((await read('comissao/equipe', token)).statusCode).toBe(403);
    expect((await read('funcionarios', token)).statusCode).toBe(403);
    expect((await read('me', token, other)).statusCode).toBe(401);
    expect((await sales.getPartnerSelfIdentity({ ...store.ctx, tokenId: generic.id })).job_role).toBe('colaborador');
    for (const permission of Object.keys(management)) {
      expect((await inspect({ ...management, [permission]: false })).me.operation_role).toBe('colaborador');
    }
    const seller = await profile(management);
    expect((await read('me', seller)).json().operation_role).toBe('vendedor');
    expect((await read('me', store.tokenPlain)).json().operation_role).toBe('owner');
  });


  it('separa o cargo de gerente das permissões e da identidade em outra unidade', async () => {
    const employeeA = await sales.createPartnerFuncionario(
      store.ctx, 'Sandra', 'sandra.condicao', randomUUID(), undefined, db.pool, 'vendedor',
    );
    const id = employeeA.id;
    await sales.upsertPartnerTokenPermissions(store.ctx, id, { vendas: true, minhas_vendas: true }, db.pool);
    const otherId = (await db.pool.query(
      `INSERT INTO network.partner_access_tokens
         (environment,partner_unit_id,token_hash,label,created_by,role,person_id,job_role,
          login_username,login_password_hash,login_password_set_at)
       SELECT environment,$1,network.hash_partner_token($2),label,created_by,role,person_id,job_role,
              login_username,login_password_hash,login_password_set_at
         FROM network.partner_access_tokens WHERE environment='test' AND id=$3 RETURNING id`,
      [other.partnerUnitId, randomUUID(), id],
    )).rows[0].id;
    await sales.upsertPartnerTokenPermissions(other.ctx, otherId, { vendas: true, minhas_vendas: true }, db.pool);
    const token = async (staffId = id) => (await sales.mintPartnerSession('test', staffId))!.session_token;
    const first = await token(), second = await token(otherId);
    const change = (route: string, payload: object, bearer = store.tokenPlain) => app.inject({
      method: 'PUT', url: path(route), headers: { authorization: 'Bearer ' + bearer }, payload,
    });
    const mobile = 'funcionarios/' + id + '/permissoes';
    const modern = 'equipe/' + id + '/permissoes';
    const promotion = { job_role: 'gerente' };
    expect((await change(mobile, promotion, first)).statusCode).toBe(403);
    expect((await change(mobile, { job_role: 'owner' })).statusCode).toBe(400);
    expect((await change('funcionarios/' + otherId + '/permissoes', promotion)).statusCode).toBe(404);
    const before = (await read(modern, store.tokenPlain)).json().permissions;
    const promoted = await change(mobile, promotion);
    expect(promoted.statusCode, promoted.body).toBe(200);
    expect(promoted.json().permissions).toEqual(before);
    expect((await read('me', first)).statusCode).toBe(401);
    const next = await token();
    expect((await read('me', next)).json()).toMatchObject({
      role: 'funcionario', operation_role: 'gerente', can_compare_units: false,
      permissions: { vendas: true, minhas_vendas: true, faturamento: false, resumo: false, financeiro: false },
    });
    expect((await read('me', second, other)).json().operation_role).toBe('vendedor');
    expect((await read('faturamento', next)).statusCode).toBe(403);
    expect((await read('funcionarios', next)).statusCode).toBe(403);
    expect((await read('vendas', next)).json().rows).toHaveLength(0);
    const edited = await change(modern, {
      ...before, ...promotion, atribuir_vendas: true, resumo: true, faturamento: true,
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json().member).toMatchObject({ role: 'Gerente', job_role: 'gerente' });
    const authorized = await token();
    expect((await read('me', authorized)).json().can_compare_units).toBe(true);
    expect((await read('comissao/equipe', authorized)).statusCode).toBe(403);
    expect((await read('fluxo-caixa', authorized)).statusCode).toBe(403);
    expect((await read('equipe', store.tokenPlain)).json().members).toContainEqual(
      expect.objectContaining({ id, role: 'Gerente' }),
    );
    expect((await change(modern, { ...before, job_role: 'vendedor' })).statusCode).toBe(200);
    expect((await read('me', await token())).json()).toMatchObject({ operation_role: 'vendedor', can_compare_units: false });
    expect((await read('me', second, other)).statusCode).toBe(200);
  });

  it('foto do vínculo ativo só é lida pelo dono da própria unidade', async () => {
    const { ProfilePhotoStorage, profilePhotoPath } = await import('../../src/photos/profile-storage.js');
    const fake = vi.spyOn(ProfilePhotoStorage.prototype, 'read').mockResolvedValue(null);
    try {
      const route = 'funcionarios/' + employee + '/foto';
      expect((await read(route, await session())).statusCode).toBe(403);
      expect((await read(route, other.tokenPlain, other)).statusCode).toBe(404);
      expect(fake).not.toHaveBeenCalled();
      expect((await read(route, store.tokenPlain)).statusCode).toBe(204);
      expect(fake).toHaveBeenCalledWith(profilePhotoPath('test', person));
      fake.mockResolvedValue(Buffer.from('teste'));
      const photo = await read(route, store.tokenPlain);
      expect(photo.statusCode).toBe(200);
      expect(photo.headers['cache-control']).toContain('no-store');
      expect(photo.headers['content-type']).toContain('image/webp');
    } finally { fake.mockRestore(); }
  });
});
