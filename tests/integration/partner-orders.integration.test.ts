import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { startPostgres, stopPostgres, buildRestrictedConnectionString, type IntegrationDb } from './helpers/postgres.js';

const app = Fastify();
let db: IntegrationDb, store: PartnerFixture, other: PartnerFixture;
let q: typeof import('../../src/parceiro/queries.js');
let reader: string, denied: string, pickupId: string, deliveryId: string, otherId: string;
const read = (token: string, unit = store, route = 'pedidos') =>
  app.inject({ url: '/parceiro/' + unit.slug + '/api/' + route, headers: { authorization: 'Bearer ' + token } });
const code = (id: string) => id.slice(0, 8).toUpperCase();

async function session(pedidos: boolean) {
  const staff = await q.createPartnerFuncionario(store.ctx, 'Equipe', randomUUID(), randomUUID(), undefined, db.pool, 'vendedor');
  await q.upsertPartnerTokenPermissions(store.ctx, staff.id, { pedidos, vendas: !pedidos }, db.pool);
  return (await q.mintPartnerSession('test', staff.id)).session_token;
}

async function pickup(f: PartnerFixture) {
  const result = await db.pool.query<{ id: string }>(
    `SELECT commerce.register_partner_local_order(
       'test',$1,'Pessoa Sigilosa',NULL,$2::jsonb,'A receber','pickup',NULL,
       'integration:pedidos',$3,'2w',0,0,true
     ) AS id`,
    [f.unitId, JSON.stringify([{ partner_stock_id: f.stockId, quantity: 2, unit_price: 150 }]), randomUUID()],
  );
  return result.rows[0]!.id;
}

async function delivery(f: PartnerFixture) {
  const sale = await q.registerPartnerSale(f.ctx, {
    customer_name: 'Pessoa Sigilosa', customer_phone: '+5521999991111',
    items: [{ partner_stock_id: f.stockId, quantity: 1, unit_price: 150 }],
    payment_method: 'A receber', payment_status: 'receivable', source_tag: 'walkin_balcao',
    fulfillment_mode: 'delivery', delivery_address: 'Rua Sigilosa, 10', idempotency_key: randomUUID(),
  });
  return sale.order_id;
}

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env, { NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: db.connectionString,
    PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString), DATABASE_SSL: 'false',
    CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'fixture-test' });
  q = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  await app.ready();
  store = await createPartnerFixture(db.pool, { initialStockQty: 30 });
  other = await createPartnerFixture(db.pool, { initialStockQty: 10 });
  reader = await session(true);
  denied = await session(false);
  otherId = await delivery(other);
  pickupId = await pickup(store);
  deliveryId = await delivery(store);
  await db.pool.query("UPDATE commerce.partner_orders SET created_at=now()-interval '30 days' WHERE id=$1", [pickupId]);
  await q.cancelPartnerSale(store.ctx, await pickup(store), 'Reserva cancelada');
  await q.registerPartnerSale(store.ctx, {
    customer_name: 'Pessoa do balcão', customer_phone: null, fulfillment_mode: 'pickup',
    items: [{ partner_stock_id: store.stockId, quantity: 1, unit_price: 150 }],
    payment_method: 'Pix', source_tag: 'walkin_balcao', idempotency_key: randomUUID(),
  });
}, 240000);

afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

describe('Pedidos operacionais do parceiro', () => {
  it('mostra apenas os itens e o andamento da operação, sem balcão, cancelados ou dados pessoais', async () => {
    const response = await read(reader);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const item = { item_name: expect.stringMatching(/^Pneu Teste /), tire_size: '90/90-18', brand: 'Michelin' };
    expect(response.json()).toEqual({
      rows: [
        { code: code(deliveryId), created_at: expect.any(String), status: 'pending',
          fulfillment_mode: 'delivery', delivery_status: 'pending', items: [{ ...item, quantity: 1 }] },
        { code: code(pickupId), created_at: expect.any(String), status: 'waiting',
          fulfillment_mode: 'pickup', delivery_status: null, items: [{ ...item, quantity: 2 }] },
      ],
      has_more: false,
    });
    expect(response.body).not.toMatch(/Sigilosa|21999991111/);
    expect((await read(store.tokenPlain)).json()).toEqual(response.json());
  });

  it('restringe por permissão, sessão, unidade e RLS, inclusive no acesso direto à tabela', async () => {
    expect((await read(denied)).statusCode).toBe(403);
    expect((await read(reader, other)).statusCode).toBe(401);
    const result = (await read(other.tokenPlain, other)).json();
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].code).toBe(code(otherId));
    for (const route of ['vendas', 'clientes', 'retiradas', 'despesas']) {
      expect((await read(reader, store, route)).statusCode, route).toBe(403);
    }
    const { withPartnerContext } = await import('../../src/parceiro/db.js');
    const visible = await withPartnerContext(other.partnerUnitId, async client =>
      client.query('SELECT id FROM commerce.partner_orders WHERE unit_id=$1', [store.unitId]));
    expect(visible.rows).toEqual([]);
  });

  it('pagina, recusa filtros externos de loja e não registra ações', async () => {
    const first = (await read(reader, store, 'pedidos?limit=1')).json();
    const second = (await read(reader, store, 'pedidos?page=2&limit=1')).json();
    expect(first).toMatchObject({ rows: [{ code: code(deliveryId) }], has_more: true });
    expect(second).toMatchObject({ rows: [{ code: code(pickupId) }], has_more: false });
    for (const query of ['limit=101', 'page=0', 'unit_id=' + other.unitId]) {
      expect((await read(reader, store, 'pedidos?' + query)).statusCode).toBe(400);
    }
    expect((await app.inject({ method: 'POST', url: '/parceiro/' + store.slug + '/api/pedidos',
      headers: { authorization: 'Bearer ' + reader } })).statusCode).toBe(404);
  });

  it('preserva as janelas de retirada e entrega do aplicativo e prioriza pendências', async () => {
    const f = await createPartnerFixture(db.pool, { initialStockQty: 10 });
    const id = await pickup(f);
    const delivered = await delivery(f);
    const pending = await pickup(f);
    await db.pool.query("UPDATE commerce.partner_orders SET pickup_ready_at=now(),created_at=now()-interval '10 days' WHERE id=$1", [pending]);
    await q.updatePartnerDeliveryStatus(f.ctx, delivered, {
      delivery_status: 'delivered', payment_method: 'Pix', delivery_courier: 'Teste',
    });
    await q.markPartnerPickupRetrieved(f.ctx, id, { payment_method: 'Pix' });
    const list = (await read(f.tokenPlain, f)).json();
    expect(list.rows).toMatchObject([
      { code: code(pending), status: 'ready' },
      { code: code(delivered), status: 'delivered' },
      { code: code(id), status: 'retrieved' },
    ]);
    await db.pool.query("UPDATE commerce.partner_orders SET delivered_at=now()-interval '2 days' WHERE id=$1", [delivered]);
    await db.pool.query("UPDATE commerce.partner_orders SET retrieved_at=now()-interval '8 days' WHERE id=$1", [id]);
    expect((await read(f.tokenPlain, f)).json().rows).toMatchObject([{ code: code(pending), status: 'ready' }]);
  });
});
