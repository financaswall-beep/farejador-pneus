import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePartnerAuth, requireScreen, getPartnerContext, type PartnerAuthedRequest } from './auth.js';
import { withPartnerContext } from './db.js';

const feedQuery = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(100),
}).strict();

export function registerPartnerOrders(fastify: FastifyInstance) {
  fastify.get('/parceiro/:slug/api/pedidos', {
    preHandler: [requirePartnerAuth, requireScreen('pedidos')],
  }, async (request: PartnerAuthedRequest, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = feedQuery.safeParse(request.query ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'invalid_query' });
    const { page, limit } = parsed.data;
    const ctx = getPartnerContext(request);
    // Pedidos é somente acompanhamento. A projeção exclui contatos, preços, fotos e referências internas.
    // Usar as mesmas janelas das listas operacionais de entrega e retirada do app.
    const rows = await withPartnerContext(ctx.partnerUnitId, async client => {
      const result = await client.query(
        `SELECT upper(left(po.id::text,8)) AS code, po.created_at, po.fulfillment_mode,
                CASE WHEN po.fulfillment_mode='delivery' THEN po.delivery_status END AS delivery_status,
                CASE WHEN po.fulfillment_mode='delivery' THEN COALESCE(po.delivery_status,'pending')
                     WHEN po.retrieved_at IS NOT NULL THEN 'retrieved'
                     WHEN po.pickup_installation_started_at IS NOT NULL THEN 'installing'
                     WHEN po.pickup_arrived_at IS NOT NULL THEN 'arrived'
                     WHEN po.pickup_ready_at IS NOT NULL THEN 'ready'
                     ELSE 'waiting' END AS status,
                COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'item_name', item.item_name, 'tire_size', item.tire_size,
                    'brand', item.brand, 'quantity', item.quantity
                  ) ORDER BY item.created_at, item.id)
                  FROM commerce.partner_order_items item
                  WHERE item.environment=po.environment AND item.order_id=po.id
                    AND item.pickup_service_code IS NULL
                ),'[]'::jsonb) AS items
           FROM commerce.partner_orders po
          WHERE po.environment=$1 AND po.unit_id=$2 AND po.deleted_at IS NULL AND po.status<>'cancelled'
            AND ((po.fulfillment_mode='delivery' AND (
                    po.delivery_status IS DISTINCT FROM 'delivered'
                    OR po.delivered_at>=date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo')
                                          AT TIME ZONE 'America/Sao_Paulo'))
              OR (po.fulfillment_mode='pickup' AND (po.awaiting_pickup OR po.retrieved_at>=now()-interval '7 days')))
          ORDER BY CASE WHEN po.delivery_status='delivered' OR po.retrieved_at IS NOT NULL THEN 1 ELSE 0 END,
                   po.created_at DESC, po.id DESC
          LIMIT $3 OFFSET $4`,
        [ctx.environment, ctx.unitId, limit + 1, (page - 1) * limit],
      );
      return result.rows;
    });
    return reply.send({ rows: rows.slice(0, limit), has_more: rows.length > limit });
  });
}
