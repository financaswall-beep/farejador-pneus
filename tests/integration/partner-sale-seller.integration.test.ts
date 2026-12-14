import { createHash, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPartnerFixture, getStockQty, type PartnerFixture } from './helpers/partner-fixtures.js';
import {
  buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb,
} from './helpers/postgres.js';

let db: IntegrationDb;
let sales: typeof import('../../src/parceiro/queries.js');
const app = Fastify();

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env, {
    NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: db.connectionString,
    PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'emergency-token',
  });
  sales = await import('../../src/parceiro/queries.js');
  const { registerParceiroRoute } = await import('../../src/parceiro/route.js');
  await registerParceiroRoute(app);
  await app.ready();
}, 180_000);

afterAll(async () => {
  await app.close();
  if (db) {
    await (await import('../../src/parceiro/db.js')).partnerPool.end();
    await (await import('../../src/persistence/db.js')).pool.end();
    await stopPostgres(db);
  }
});

async function staff(store: PartnerFixture, label: string, assign = false) {
  const token = randomUUID();
  const result = await db.pool.query<{ id: string }>(
    `WITH person AS (
       INSERT INTO network.partner_people (environment,username)
       VALUES ('test',$1) RETURNING id
     )
     INSERT INTO network.partner_access_tokens
       (environment,partner_unit_id,role,token_hash,label,person_id)
     SELECT 'test',$2,'funcionario',$3,$4,id FROM person RETURNING id`,
    ['p' + randomUUID().replaceAll('-', '').slice(0, 15), store.partnerUnitId,
      createHash('sha256').update(token).digest('hex'), label],
  );
  const tokenId = result.rows[0]!.id;
  await sales.upsertPartnerTokenPermissions(store.ctx, tokenId,
    { vendas: true, atribuir_vendas: assign }, db.pool);
  return { token, ctx: { ...store.ctx, tokenId, role: 'funcionario' as const } };
}

function sale(store: PartnerFixture, sellerId: string) {
  return {
    items: [{ partner_stock_id: store.stockId, quantity: 2, unit_price: 150 }],
    source_tag: 'walkin_balcao' as const, payment_method: 'Pix', payment_status: 'received' as const,
    fulfillment_mode: 'pickup' as const, seller_token_id: sellerId, idempotency_key: randomUUID(),
  };
}

async function directory(store: PartnerFixture, actorId: string) {
  const { withPartnerContext } = await import('../../src/parceiro/db.js');
  return withPartnerContext(store.partnerUnitId, async client => {
    const role = await client.query('SELECT current_user');
    expect(role.rows[0].current_user).toBe('farejador_partner_app');
    return (await client.query('SELECT * FROM network.partner_sale_sellers($1,$2)', ['test', actorId])).rows;
  });
}

async function recover(store: PartnerFixture, key: string, token: string) {
  const res = await app.inject({
    method: 'GET', url: '/parceiro/' + store.slug + '/api/vendas/por-chave/' + key,
    headers: { authorization: 'Bearer ' + token },
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe('Venda local atribuída ao vendedor pelo operador autorizado', () => {
  it('separa o marcador de /me por loja, ambiente e operador, sem expor o identificador do login', async () => {
    const store = await createPartnerFixture(db.pool);
    const employee = await staff(store, 'Vendas');
    const { partnerSaleRecoveryScope } = await import('../../src/parceiro/route-sale-recovery.js');
    async function scope(token: string) {
      const result = await app.inject({
        method: 'GET', url: '/parceiro/' + store.slug + '/api/me',
        headers: { authorization: 'Bearer ' + token },
      });
      expect(result.statusCode).toBe(200);
      return result.json().sale_recovery_scope;
    }
    const owner = await scope(store.tokenPlain);
    expect(owner).toMatch(/^[a-f0-9]{64}$/);
    expect(owner).toBe(partnerSaleRecoveryScope(store.ctx));
    expect(owner).not.toBe(partnerSaleRecoveryScope({ ...store.ctx, environment: 'prod' }));
    expect(owner).not.toBe(partnerSaleRecoveryScope({ ...store.ctx, unitId: randomUUID() }));
    expect(await scope(employee.token)).not.toBe(owner);
    await sales.upsertPartnerTokenPermissions(store.ctx, employee.ctx.tokenId, { vendas: false }, db.pool);
    expect(await scope(employee.token)).toBeUndefined();
  });

  it('a consulta por chave espera a transação concorrente e encontra a venda depois do commit', async () => {
    const store = await createPartnerFixture(db.pool);
    const { lockPartnerSaleIdempotency } = await import('../../src/parceiro/partner-finance-input.js');
    const key = randomUUID();
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const pid = (await client.query('SELECT pg_backend_pid() pid')).rows[0].pid;
      await lockPartnerSaleIdempotency(client, store.ctx, key);
      const pending = recover(store, key, store.tokenPlain);
      await expect.poll(async () => (await db.pool.query(
        'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) waiting', [pid],
      )).rows[0].waiting, { timeout: 3000 }).toBe(true);
      const items = [{ partner_stock_id: store.stockId, quantity: 1, unit_price: 150 }];
      const order = (await client.query(
        `SELECT commerce.register_partner_local_order(
          'test',$1,'Teste',NULL,$2::jsonb,'Pix','pickup',NULL,
          'teste',$3,'porta',0,0,true) order_id`,
        [store.unitId, JSON.stringify(items), key])).rows[0];
      await client.query('UPDATE commerce.partner_orders SET operator_token_id=$1 WHERE id=$2',
        [store.tokenId, order.order_id]);
      await client.query('COMMIT');
      expect(await pending).toMatchObject({ found: true, order_id: order.order_id });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('exibe somente nomes e IDs autorizados e exige permissão explícita da loja', async () => {
    const store = await createPartnerFixture(db.pool);
    const manager = await staff(store, 'Gerente');
    const seller = await staff(store, 'Vendedor');
    const url = '/parceiro/' + store.slug + '/api/';
    const headers = { 'x-partner-token': manager.token };
    const list = () => app.inject({ method: 'GET', url: url + 'vendas/vendedores', headers });
    const set = (actor: string, permissions: object) => app.inject({
      method: 'PUT', url: url + 'funcionarios/' + manager.ctx.tokenId + '/permissoes',
      headers: { 'x-partner-token': actor }, payload: permissions,
    });
    expect((await list()).json()).toEqual({ can_assign: false, sellers: [] });
    const permission = { vendas: true, atribuir_vendas: true };
    expect((await set(manager.token, permission)).statusCode).toBe(403);
    expect((await set(store.tokenPlain, permission)).statusCode).toBe(200);
    expect((await set(store.tokenPlain, { vendas: true })).statusCode).toBe(200);
    expect((await list()).json()).toEqual({
      can_assign: true, sellers: [{ id: seller.ctx.tokenId, name: 'Vendedor' }],
    });
    const payload = sale(store, seller.ctx.tokenId);
    const send = () => app.inject({ method: 'POST', url: url + 'vendas', headers, payload });
    const result = await send();
    expect(result.statusCode).toBe(200);
    const audit = await db.pool.query(
      "SELECT payload_after FROM audit.events WHERE entity_id=$1 AND event_type='partner_sale_seller_assigned'",
      [result.json().order_id]);
    expect(audit.rows).toMatchObject([{ payload_after: {
      operator_token_id: manager.ctx.tokenId, seller_token_id: seller.ctx.tokenId,
    } }]);
    await set(store.tokenPlain, { vendas: false });
    await set(store.tokenPlain, { vendas: true });
    expect((await list()).json()).toEqual({ can_assign: false, sellers: [] });
    payload.idempotency_key = randomUUID();
    expect((await send()).statusCode).toBe(403);
  });

  it('reserva o lançamento manual de indicação da Rede ao dono com justificativa auditável', async () => {
    const store = await createPartnerFixture(db.pool);
    const manager = await staff(store, 'Gerente', true);
    const payload = {
      items: [{ partner_stock_id: store.stockId, quantity: 1, unit_price: 100 }],
      payment_method: 'A receber', payment_status: 'receivable', fulfillment_mode: 'delivery',
      delivery_address: 'Endereço fictício', source_tag: '2w', idempotency_key: randomUUID(),
    };
    const send = (token: string, reason?: string) => app.inject({
      method: 'POST', url: '/parceiro/' + store.slug + '/api/vendas',
      headers: { 'x-partner-token': token }, payload: { ...payload, source_reason: reason },
    });
    const reason = 'Indicação manual autorizada';
    expect((await send(manager.token, reason)).statusCode).toBe(403);
    expect((await send(store.tokenPlain)).statusCode).toBe(400);
    const created = await send(store.tokenPlain, reason);
    expect(created.statusCode).toBe(200);
    expect((await send(store.tokenPlain, reason)).json()).toEqual(created.json());
    expect((await send(store.tokenPlain, 'Outro motivo')).statusCode).toBe(409);
    const audit = await db.pool.query(
      "SELECT payload_after FROM audit.events WHERE entity_id=$1 AND event_type='partner_sale_manual_network'",
      [created.json().order_id]);
    expect(audit.rows).toMatchObject([{ payload_after: { source_reason: reason, source_tag: '2w' } }]);
  });

  it('distingue entregas e retiradas pendentes das efetivadas no histórico e no detalhe', async () => {
    const { getPartnerMySales, getPartnerMySaleDetail } = await import('../../src/parceiro/my-sales.js');
    const { withPartnerContext } = await import('../../src/parceiro/db.js');
    const store = await createPartnerFixture(db.pool, { initialStockQty: 5 });
    const items = [{ partner_stock_id: store.stockId, quantity: 1, unit_price: 150 }];
    const delivery = await sales.registerPartnerSale(store.ctx, {
      items, payment_method: 'A receber', payment_status: 'receivable', fulfillment_mode: 'delivery',
      delivery_address: 'Endereço fictício', source_tag: 'porta', idempotency_key: randomUUID(),
    });
    const pickup = (await db.pool.query(
      `SELECT commerce.register_partner_local_order(
        'test',$1,'Teste',NULL,$2::jsonb,'A receber','pickup',NULL,
        'teste',$3,'porta',0,0,true) order_id`,
      [store.unitId, JSON.stringify(items), randomUUID()])).rows[0];
    const detail = (id: string) => getPartnerMySaleDetail(store.ctx, id, db.pool);
    expect(await detail(pickup.order_id)).toBeNull();
    // Uma reserva só aparece em Minhas vendas se já tiver um operador.
    await db.pool.query('UPDATE commerce.partner_orders SET operator_token_id=$1 WHERE id=$2',
      [store.tokenId, pickup.order_id]);
    const check = async (delivered: boolean, retrieved: boolean) => {
      const { sales: history, summary } = await getPartnerMySales(store.ctx, 0, db.pool);
      const count = Number(delivered) + Number(retrieved);
      expect(summary).toMatchObject({ sales_count: count, revenue: 150 * count });
      expect(history).toHaveLength(2);
      for (const [order_id, is_realized] of [[delivery.order_id, delivered], [pickup.order_id, retrieved]] as const) {
        const expected = { order_id, is_realized, status: is_realized ? 'paid' : 'confirmed',
          payment_method: is_realized ? 'Pix' : 'A receber' };
        expect(history.find(row => row.order_id === order_id)).toMatchObject(expected);
        expect(await detail(order_id)).toMatchObject(expected);
      }
    };
    await check(false, false);
    await sales.updatePartnerDeliveryStatus(store.ctx, delivery.order_id, { delivery_status: 'dispatched' });
    await check(false, false);
    await sales.updatePartnerDeliveryStatus(store.ctx, delivery.order_id,
      { delivery_status: 'delivered', payment_method: 'Pix' });
    await check(true, false);
    await sales.markPartnerPickupRetrieved(store.ctx, pickup.order_id, { payment_method: 'Pix' });
    await check(true, true);
    const original = await db.pool.query(
      `SELECT po.payment_method AS pedido, r.payment_method AS recebido
         FROM commerce.partner_orders po JOIN finance.partner_receivables r
           ON r.source_order_id=po.id AND r.environment=po.environment AND r.unit_id=po.unit_id
        WHERE po.id=$1 AND r.status='received' AND r.deleted_at IS NULL`, [delivery.order_id]);
    expect(original.rows).toEqual([{ pedido: 'A receber', recebido: 'Pix' }]);
    const restricted = await withPartnerContext(store.partnerUnitId, client => getPartnerMySales(store.ctx, 0, client));
    expect(restricted.sales).toHaveLength(2);
    expect(restricted.sales.find(row => row.order_id === delivery.order_id)?.payment_method).toBe('Pix');
  });

  it('não atribui à entrega inteira o último meio de um pagamento misto', async () => {
    const { getPartnerMySales, getPartnerMySaleDetail } = await import('../../src/parceiro/my-sales.js');
    const { settlePartnerReceivable } = await import('../../src/parceiro/partner-receivable-events.js');
    const store = await createPartnerFixture(db.pool);
    const { order_id } = await sales.registerPartnerSale(store.ctx, {
      items: [{ partner_stock_id: store.stockId, quantity: 1, unit_price: 150 }],
      payment_method: 'A receber', payment_status: 'receivable', fulfillment_mode: 'delivery',
      delivery_address: 'Endereço fictício', source_tag: 'porta', idempotency_key: randomUUID(),
    });
    const title = await db.pool.query(
      `INSERT INTO finance.partner_receivables
       (environment,unit_id,description,amount,status,source_tag,idempotency_key,source_order_id)
       VALUES ('test',$1,'Entrega',150,'open','porta',$2,$3) RETURNING id`,
      [store.unitId, 'order:' + order_id + ':receivable', order_id]);
    const id = title.rows[0].id;
    await settlePartnerReceivable(store.ctx, id, { amount: 50, payment_method: 'Dinheiro' });
    expect((await getPartnerMySaleDetail(store.ctx, order_id, db.pool))?.payment_method).toBe('A receber');
    await settlePartnerReceivable(store.ctx, id, { amount: 100, payment_method: 'Pix' });
    await sales.updatePartnerDeliveryStatus(store.ctx, order_id, { delivery_status: 'delivered', payment_method: 'Pix' });
    const history = await getPartnerMySales(store.ctx, 0, db.pool);
    expect(history.sales).toMatchObject([{ order_id, payment_method: 'Recebido' }]);
    expect((await getPartnerMySaleDetail(store.ctx, order_id, db.pool))?.payment_method).toBe('Recebido');
  });

  it.each(['porta','walkin_balcao','walkin_telefone','outro','2w'] as const)(
    'preserva a origem %s em entrega e retirada e concilia a comissão da Rede', async source => {
      const store = await createPartnerFixture(db.pool, { initialStockQty: 8 });
      await db.pool.query("UPDATE network.partners SET commercial_model='commission',commission_percent=7 WHERE id=$1",
        [store.partnerId]);
      const items = [{ partner_stock_id: store.stockId, quantity: 1, unit_price: 150 }];
      const delivery = await sales.registerPartnerSale(store.ctx, {
        items, payment_method: 'A receber', payment_status: 'receivable', fulfillment_mode: 'delivery',
        delivery_address: 'Endereço fictício', source_tag: source, idempotency_key: randomUUID(),
        source_reason: source === '2w' ? 'Indicação manual' : undefined,
      });
      const pickup = (await db.pool.query(
        `SELECT commerce.register_partner_local_order(
          'test',$1,'Teste',NULL,$2::jsonb,'A receber','pickup',NULL,
          'teste',$3,$4,0,0,true) order_id`,
        [store.unitId, JSON.stringify(items), randomUUID(), source])).rows[0];
      await sales.updatePartnerDeliveryStatus(store.ctx, delivery.order_id,
        { delivery_status: 'delivered', payment_method: 'Pix' });
      await sales.markPartnerPickupRetrieved(store.ctx, pickup.order_id, { payment_method: 'Pix' });
      const rows = (await db.pool.query(
        `SELECT po.source_tag AS origin,pr.source_tag AS receipt,pr.status,pr.amount::text,
                c.commission_amount::text AS commission
           FROM commerce.partner_orders po
           JOIN finance.partner_receivables pr ON pr.source_order_id=po.id AND pr.unit_id=po.unit_id
           LEFT JOIN network.commission_entries c ON c.partner_order_id=po.id
          WHERE po.unit_id=$1 AND po.environment='test'`, [store.unitId])).rows;
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(row).toEqual({
        origin: source, receipt: source, status: 'received', amount: '150.00',
        commission: source === '2w' ? '10.50' : null,
      });
    });

  it.each(['porta', '2w'])('concilia ou recusa título antigo de origem %s sem duplicar caixa', async origin => {
    const store = await createPartnerFixture(db.pool, { initialStockQty: 5 });
    const { order_id } = await sales.registerPartnerSale(store.ctx, {
      items: [{ partner_stock_id: store.stockId, quantity: 1, unit_price: 150 }],
      payment_method: 'A receber', payment_status: 'receivable', fulfillment_mode: 'delivery',
      delivery_address: 'Endereço fictício', source_tag: 'porta', idempotency_key: randomUUID(),
    });
    await db.pool.query(
      `INSERT INTO finance.partner_receivables
       (environment,unit_id,description,amount,status,source_tag,idempotency_key,source_order_id)
       VALUES ('test',$1,'Entrega',150,'open',$2,$3,$4)`,
      [store.unitId, origin, 'order:' + order_id + ':receivable', order_id]);
    const confirm = () => app.inject({
      method: 'POST', url: '/parceiro/' + store.slug + '/api/entregas/' + order_id,
      headers: { 'x-partner-token': store.tokenPlain },
      payload: { delivery_status: 'delivered', payment_method: 'Pix', delivery_courier: 'Teste' },
    });
    const compatible = origin === 'porta';
    const res = await confirm();
    expect(res.statusCode).toBe(compatible ? 200 : 409);
    if (compatible) expect((await confirm()).statusCode).toBe(200);
    else expect(res.json().error).toBe('partner_receipt_conflict');
    const state = await db.pool.query(
      `SELECT o.delivery_status,r.source_tag,r.status,
              (SELECT count(*)::int FROM finance.partner_receivable_events e WHERE e.receivable_id=r.id) receipts
         FROM commerce.partner_orders o JOIN finance.partner_receivables r ON r.source_order_id=o.id
        WHERE o.id=$1`, [order_id]);
    expect(state.rows).toEqual([{
      delivery_status: compatible ? 'delivered' : 'pending', source_tag: origin,
      status: compatible ? 'received' : 'open', receipts: compatible ? 1 : 0,
    }]);
    expect(await getStockQty(db.pool, store.stockId)).toBe(compatible ? 4 : 5);
  });

  it('dono atribui uma única vez e só o operador recupera o pedido', async () => {
    const store = await createPartnerFixture(db.pool, { initialStockQty: 6 });
    const seller = await staff(store, 'Ana');
    const other = await staff(store, 'Bia');
    const input = sale(store, seller.ctx.tokenId);
    const [first, repeated] = await Promise.all([
      sales.registerPartnerSale(store.ctx, input), sales.registerPartnerSale(store.ctx, input),
    ]);
    expect(repeated.order_id).toBe(first.order_id);
    await expect(sales.registerPartnerSale(store.ctx, { ...input, seller_token_id: other.ctx.tokenId }))
      .rejects.toThrow('partner_sale_conflict');
    await expect(sales.registerPartnerSale(store.ctx, { ...input, notes: 'Tentativa alterada' }))
      .rejects.toThrow('partner_sale_conflict');
    await expect(sales.registerPartnerSale(other.ctx, input)).rejects.toThrow('partner_sale_conflict');
    expect(await getStockQty(db.pool, store.stockId)).toBe(4);
    const saved = await db.pool.query(
      'SELECT operator_token_id,seller_token_id,source_tag FROM commerce.partner_orders WHERE id=$1',
      [first.order_id],
    );
    expect(saved.rows).toEqual([{
      operator_token_id: store.tokenId, seller_token_id: seller.ctx.tokenId, source_tag: 'walkin_balcao',
    }]);
    await expect(db.pool.query('UPDATE commerce.partner_orders SET seller_token_id=$1 WHERE id=$2',
      [other.ctx.tokenId, first.order_id])).rejects.toThrow('partner_sale_seller_immutable');
    expect(await recover(store, input.idempotency_key, store.tokenPlain))
      .toMatchObject({ found: true, order_id: first.order_id });
    expect(await recover(store, input.idempotency_key, seller.token)).toEqual({ found: false });
  });

  it('vendedor com login antigo e sem perfil de pessoa também acessa o detalhe', async () => {
    const { getPartnerMySaleDetail } = await import('../../src/parceiro/my-sales.js');
    const store = await createPartnerFixture(db.pool);
    const seller = await staff(store, 'Maria');
    await db.pool.query('UPDATE network.partner_access_tokens SET person_id=NULL WHERE id=$1', [seller.ctx.tokenId]);
    const { order_id } = await sales.registerPartnerSale(store.ctx, sale(store, seller.ctx.tokenId));
    expect(await getPartnerMySaleDetail(seller.ctx, order_id, db.pool))
      .toMatchObject({ order_id, seller_name: 'Maria' });
  });

  it('gerente autorizado opera o caixa e o vendedor recebe o crédito por item, inclusive no estorno', async () => {
    const { getPartnerMySales, getPartnerMySaleDetail } = await import('../../src/parceiro/my-sales.js');
    const { getPartnerTeamPerformance } = await import('../../src/parceiro/operation-team-performance.js');
    const store = await createPartnerFixture(db.pool, { initialStockQty: 6 });
    const manager = await staff(store, 'Gerente', true);
    const seller = await staff(store, 'Joana');
    const id = seller.ctx.tokenId;
    expect(await directory(store, manager.ctx.tokenId)).toEqual([{ id, name: 'Joana' }]);
    const rules = {
      tire: { kind: 'fixed', value: 10 }, service: { kind: 'percent', value: 5 },
      other: { kind: 'none', value: 0 },
    };
    await db.pool.query(
      `INSERT INTO network.partner_token_commission
        (environment,partner_unit_id,token_id,kind,value,active,updated_by,itemized,item_rules)
       VALUES ('test',$1,$2,'fixed',10,true,'fixture',true,$3::jsonb)`,
      [store.partnerUnitId, id, JSON.stringify(rules)],
    );
    const { order_id } = await sales.registerPartnerSale(manager.ctx, sale(store, id));
    const credit = async () => (await db.pool.query(
      `SELECT token_id,status,commission_itemized,commission_amount::text
         FROM finance.partner_staff_commission_entries WHERE partner_order_id=$1`, [order_id],
    )).rows;
    const earned = { token_id: id, commission_itemized: true, commission_amount: '20.00' };
    expect(await credit()).toEqual([{ ...earned, status: 'earned' }]);
    expect((await getPartnerMySales(seller.ctx, 0, db.pool)).summary)
      .toMatchObject({ sales_count: 1, revenue: 300, commission_amount: 20 });
    expect((await getPartnerMySales(manager.ctx, 0, db.pool)).sales).toHaveLength(0);
    expect(await getPartnerMySaleDetail(seller.ctx, order_id, db.pool))
      .toMatchObject({ order_id, seller_name: 'Joana', commission_amount: 20, status: 'confirmed', is_realized: true });
    expect(await getPartnerMySaleDetail(manager.ctx, order_id, db.pool)).toBeNull();
    const performance = await getPartnerTeamPerformance(store.ctx, 'month');
    expect(performance.collaborators.find(row => row.id === id))
      .toMatchObject({ sales_count: 1, revenue: 300, commission_amount: 20 });
    expect(performance.collaborators.find(row => row.id === manager.ctx.tokenId))
      .toMatchObject({ sales_count: 0, revenue: 0, commission_amount: 0 });
    await sales.cancelPartnerSale(store.ctx, order_id, 'Estorno do teste');
    expect(await credit()).toEqual([{ ...earned, status: 'reversed' }]);
    expect(await getStockQty(db.pool, store.stockId)).toBe(6);
  });

  it('nega vendedor de outra loja, revogado ou sem vendas e revalida o gerente depois da consulta', async () => {
    const store = await createPartnerFixture(db.pool, { initialStockQty: 10 });
    const another = await createPartnerFixture(db.pool);
    const manager = await staff(store, 'Gerente', true);
    const local = await staff(store, 'Local');
    const outside = await staff(another, 'Outra loja');
    const inactive = await staff(store, 'Inativo');
    const blocked = await staff(store, 'Sem vendas');
    await db.pool.query('UPDATE network.partner_access_tokens SET revoked_at=now() WHERE id=$1',
      [inactive.ctx.tokenId]);
    await sales.upsertPartnerTokenPermissions(store.ctx, blocked.ctx.tokenId, { vendas: false }, db.pool);
    expect(await directory(store, manager.ctx.tokenId)).toEqual([{ id: local.ctx.tokenId, name: 'Local' }]);
    expect(await directory(store, local.ctx.tokenId)).toEqual([]);
    for (const target of [inactive, outside, blocked]) {
      await expect(sales.registerPartnerSale(manager.ctx, sale(store, target.ctx.tokenId)))
        .rejects.toThrow('partner_sale_seller_forbidden');
    }
    await sales.upsertPartnerTokenPermissions(store.ctx, manager.ctx.tokenId,
      { vendas: true, atribuir_vendas: false }, db.pool);
    expect(await directory(store, manager.ctx.tokenId)).toEqual([]);
    await expect(sales.registerPartnerSale(manager.ctx, sale(store, local.ctx.tokenId)))
      .rejects.toThrow('partner_sale_seller_forbidden');
    expect(await getStockQty(db.pool, store.stockId)).toBe(10);
    expect((await db.pool.query('SELECT id FROM commerce.partner_orders WHERE unit_id=$1',
      [store.unitId])).rows).toHaveLength(0);
  });

  it('protege entregas contra atribuição de vendedor mesmo pelo dono', async () => {
    const store = await createPartnerFixture(db.pool);
    const seller = await staff(store, 'Vendedor');
    await expect(sales.registerPartnerSale(store.ctx, {
      ...sale(store, seller.ctx.tokenId), fulfillment_mode: 'delivery',
      delivery_address: 'Rua de teste, 10', payment_status: 'receivable',
    })).rejects.toThrow('partner_sale_seller_ineligible');
  });
});
