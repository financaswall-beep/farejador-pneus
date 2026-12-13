// AUDITORIA 02/10/2026 - F2.3 balconista cancela venda paga (API real).
// Mover para tests/integration/ JUNTO com o conserto do item (ver docs/PLANO_CORRECOES_AUDITORIA_2026-10-02.md).
// rotas e autenticacao reais (token real, pool restrito com RLS).
import { createHash, randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

describe('auditoria: permissoes do parceiro pela API', () => {
  let db: IntegrationDb;
  let app: FastifyInstance;
  let a: PartnerFixture;
  let b: PartnerFixture;
  let employeeToken: string;
  let partner: typeof import('../../src/parceiro/queries.js');

  beforeAll(async () => {
    Object.assign(process.env, { NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: 'postgres://test',
      CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'emergency-token' });
    db = await startPostgres();
    process.env.DATABASE_URL = db.connectionString;
    process.env.PARTNER_DATABASE_URL = buildRestrictedConnectionString(db.connectionString);
    vi.resetModules();
    a = await createPartnerFixture(db.pool, { slugSuffix: 'loja-a', initialStockQty: 10 });
    b = await createPartnerFixture(db.pool, { slugSuffix: 'loja-b', initialStockQty: 10 });
    employeeToken = `token-func-${randomUUID()}`;
    const emp = (await db.pool.query(`INSERT INTO network.partner_access_tokens
        (environment,partner_unit_id,token_hash,label,created_by,role)
      VALUES ('test',$1,$2,'balconista','fixture','funcionario') RETURNING id`,
      [a.partnerUnitId, createHash('sha256').update(employeeToken, 'utf8').digest('hex')])).rows[0].id;
    // Balconista: SO a tela de Retiradas (sem Vendas, sem Financeiro).
    await db.pool.query(`INSERT INTO network.partner_token_permissions
        (token_id,environment,partner_unit_id,allow_vendas,allow_estoque,allow_pedidos,allow_clientes,
         allow_entregas,allow_retiradas,allow_batepapo,allow_resumo,allow_financeiro)
      VALUES ($1,'test',$2,false,false,false,false,false,true,false,false,false)`, [emp, a.partnerUnitId]);
    partner = await import('../../src/parceiro/queries.js');
    const { registerParceiroRoute } = await import('../../src/parceiro/route.js');
    app = Fastify();
    await registerParceiroRoute(app);
    await app.ready();
  }, 240_000);
  afterAll(async () => {
    if (app) await app.close();
    const { partnerPool } = await import('../../src/parceiro/db.js');
    await partnerPool.end().catch(() => undefined);
    if (db) await stopPostgres(db);
  });

  const call = (method: 'GET' | 'POST' | 'DELETE', slug: string, path: string, token: string, payload?: object) =>
    app.inject({ method, url: `/parceiro/${slug}/api${path}`, headers: { 'x-partner-token': token }, payload });

  async function counterSale(fx: PartnerFixture, key = randomUUID()) {
    return partner.registerPartnerSale(fx.ctx, {
      customer_name: 'Cliente balcao', customer_phone: null,
      items: [{ partner_stock_id: fx.stockId, quantity: 1, unit_price: 150 }],
      payment_method: 'Pix', payment_status: 'received', fulfillment_mode: 'pickup',
      delivery_address: null, source_tag: 'porta', idempotency_key: key,
    } as never, db.pool);
  }

  async function delivery() {
    const shop = await createPartnerFixture(db.pool, { initialStockQty: 5 });
    const { order_id: id } = await partner.registerPartnerSale(shop.ctx, {
      customer_name: 'Entrega de teste', customer_phone: null,
      items: [{ partner_stock_id: shop.stockId, quantity: 2, unit_price: 150 }],
      fulfillment_mode: 'delivery', delivery_address: 'Endereço de teste',
      payment_method: 'A receber', payment_status: 'receivable',
      source_reason: 'Indicação da Rede no teste', source_tag: '2w', idempotency_key: randomUUID(),
    });
    return {
      cancel: () => call('DELETE', shop.slug, '/vendas/' + id, shop.tokenPlain, { reason: 'Desistência' }),
      set: (delivery_status: string) => call('POST', shop.slug, '/entregas/' + id, shop.tokenPlain,
        { delivery_status, delivery_courier: 'Teste' }),
      confirm: () => call('POST', shop.slug, '/entregas/' + id + '/confirmar-retorno', shop.tokenPlain),
      read: async () => (await db.pool.query(
        `SELECT o.status, o.delivery_status, s.quantity_on_hand, s.quantity_reserved,
                (SELECT count(*)::int FROM audit.events e WHERE e.entity_id=o.id
                  AND e.event_type='partner_delivery_return_confirmed') AS returns,
                (SELECT count(*)::int FROM audit.events e WHERE e.entity_id=o.id
                  AND e.event_type='partner_order_cancelled') AS cancellations
           FROM commerce.partner_orders o JOIN commerce.partner_stock_levels s ON s.id=$2
          WHERE o.id=$1`, [id, shop.stockId])).rows[0],
    };
  }

  it('antes da saída, permite atribuir entregador e cancelar a entrega sem retorno físico', async () => {
    const order = await delivery();
    expect((await order.set('pending')).statusCode).toBe(200);
    expect((await order.cancel()).statusCode).toBe(200);
    expect(await order.read()).toMatchObject({
      status: 'cancelled', quantity_on_hand: 5, quantity_reserved: 0, returns: 0, cancellations: 1,
    });
  });

  it('em rota, não permite desfazer a saída nem liberar os pneus por cancelamento comum', async () => {
    const order = await delivery();
    expect((await order.set('dispatched')).statusCode).toBe(200);
    for (const action of [order.cancel, () => order.set('pending')]) {
      const response = await action();
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe('delivery_return_required');
    }
    expect((await order.confirm()).statusCode).toBe(409);
    expect(await order.read()).toMatchObject({
      status: 'confirmed', delivery_status: 'dispatched', quantity_on_hand: 5,
      quantity_reserved: 2, returns: 0, cancellations: 0,
    });
  });

  it('em uma corrida entre despacho e cancelamento, apenas a primeira transição é aceita', async () => {
    const order = await delivery();
    const [dispatch, cancel] = await Promise.all([order.set('dispatched'), order.cancel()]);
    const state = await order.read();
    if (dispatch.statusCode === 200) {
      expect(cancel.statusCode).toBe(409);
      expect(cancel.json().error).toBe('delivery_return_required');
      expect(state).toMatchObject({
        status: 'confirmed', delivery_status: 'dispatched', quantity_reserved: 2, cancellations: 0,
      });
    } else {
      expect(cancel.statusCode).toBe(200);
      expect(dispatch.statusCode).toBe(409);
      expect(dispatch.json().error).toBe('delivery_already_finalized');
      expect(state).toMatchObject({ status: 'cancelled', quantity_reserved: 0, cancellations: 1 });
    }
    expect(state).toMatchObject({ quantity_on_hand: 5, returns: 0 });
  });

  it('após falha só o retorno físico libera a reserva, uma vez mesmo com confirmações simultâneas', async () => {
    const order = await delivery();
    expect((await order.set('dispatched')).statusCode).toBe(200);
    expect((await order.set('failed')).statusCode).toBe(200);
    const response = await order.cancel();
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('delivery_return_required');
    expect(await order.read()).toMatchObject({
      status: 'confirmed', delivery_status: 'failed', quantity_on_hand: 5,
      quantity_reserved: 2, returns: 0, cancellations: 0,
    });
    const results = await Promise.all([order.confirm(), order.confirm()]);
    for (const result of results) {
      expect(result.statusCode).toBe(200);
      expect(result.json().return_confirmed).toBe(true);
    }
    expect((await order.cancel()).statusCode).toBe(404);
    expect(await order.read()).toMatchObject({
      status: 'cancelled', delivery_status: 'failed', quantity_on_hand: 5,
      quantity_reserved: 0, returns: 1, cancellations: 1,
    });
  });

  it('dono da loja A nao alcanca a loja B; token de A nao abre B', async () => {
    const saleB = await counterSale(b);
    const r1 = await call('DELETE', a.slug, `/vendas/${saleB.order_id}`, a.tokenPlain, { reason: 'ataque cruzado' });
    const r2 = await call('POST', a.slug, `/entregas/${saleB.order_id}`, a.tokenPlain, { delivery_status: 'delivered', payment_method: 'pix' });
    const r3 = await call('GET', b.slug, '/vendas', a.tokenPlain);
    const still = (await db.pool.query(`SELECT status FROM commerce.partner_orders WHERE id=$1`, [saleB.order_id])).rows[0].status;
    console.log('CRUZADO A->B:', JSON.stringify({ cancelar: r1.statusCode, entregar: r2.statusCode, token_A_no_slug_B: r3.statusCode, pedido_B: still }));
    expect.soft([r1.statusCode, r2.statusCode]).toEqual([404, 404]);
    expect.soft(r3.statusCode).toBe(401);
    expect.soft(still).not.toBe('cancelled');
  });

  it('balconista so com Retiradas: o que a API deixa fazer', async () => {
    const sale = await counterSale(a);
    const vendas = await call('DELETE', a.slug, `/vendas/${sale.order_id}`, employeeToken, { reason: 'teste' });
    const caixa = await call('GET', a.slug, '/fluxo-caixa', employeeToken);
    const viaRetiradas = await call('DELETE', a.slug, `/retiradas/${sale.order_id}`, employeeToken, { reason: 'cancelei pela tela de retiradas' });
    const order = (await db.pool.query(`SELECT status,fulfillment_mode,payment_method FROM commerce.partner_orders WHERE id=$1`, [sale.order_id])).rows[0];
    const stock = (await db.pool.query(`SELECT quantity_on_hand FROM commerce.partner_stock_levels WHERE id=$1`, [a.stockId])).rows[0].quantity_on_hand;
    const audit = (await db.pool.query(`SELECT event_type,actor_label FROM audit.events WHERE entity_id=$1 ORDER BY created_at`, [sale.order_id])).rows;
    console.log('BALCONISTA:', JSON.stringify({ cancelar_via_vendas: vendas.statusCode, ver_caixa: caixa.statusCode,
      cancelar_venda_paga_via_retiradas: viaRetiradas.statusCode, pedido: order, estoque_loja: stock, auditoria: audit }));
    expect.soft(vendas.statusCode).toBe(403);
    expect.soft(caixa.statusCode).toBe(403);
    // Uma venda de balcao ja paga nao e "retirada pendente": a tela de Retiradas nao deveria cancela-la.
    expect.soft(viaRetiradas.statusCode).not.toBe(200);
    expect(order.status).not.toBe('cancelled');
  });

  it('recuperação por chave não vaza venda de outra loja ou de outro operador', async () => {
    const key = randomUUID();
    const sale = await counterSale(a, key);
    const path = '/vendas/por-chave/' + key;
    const own = await call('GET', a.slug, path, a.tokenPlain);
    expect(own.statusCode).toBe(200);
    expect(own.json()).toMatchObject({found:true,order_id:sale.order_id});
    expect((await call('GET', b.slug, path, b.tokenPlain)).json()).toEqual({found:false});
    expect((await call('GET', a.slug, path, employeeToken)).statusCode).toBe(403);
    await db.pool.query(`UPDATE commerce.partner_orders SET operator_token_id=NULL WHERE id=$1`, [sale.order_id]);
    expect((await call('GET', a.slug, path, a.tokenPlain)).json()).toEqual({found:false});
  });
});
