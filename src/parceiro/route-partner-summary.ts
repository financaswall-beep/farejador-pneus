import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  getPartnerContext, requirePartnerAuth, requireScreen, type PartnerAuthedRequest,
} from './auth.js';
import { withPartnerContext } from './db.js';
import { getPartnerResumo } from './queries.js';

const querySchema = z.object({
  period: z.enum(['today', '7d', 'month']).default('month'),
});

export function registerPartnerSummaryRoute(fastify: FastifyInstance): void {
  // Permissão de faturamento nunca dá acesso a despesas, saldo ou resultado.
  fastify.get('/parceiro/:slug/api/faturamento', {
    preHandler: [requirePartnerAuth, requireScreen('faturamento')],
  }, async (request: PartnerAuthedRequest, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = getPartnerContext(request);
    const sales = await withPartnerContext(ctx.partnerUnitId, async client =>
      client.query<{ sales_month: string }>(
        'SELECT sales_month FROM network.partner_unit_summary WHERE environment=$1 AND unit_id=$2',
        [ctx.environment, ctx.unitId],
      ));
    if (!sales.rows[0]) return reply.code(404).send({ error: 'unit_not_found' });
    return { sales_month: Number(sales.rows[0].sales_month) };
  });
  fastify.get('/parceiro/:slug/api/resumo', {
    preHandler: [requirePartnerAuth, requireScreen('resumo')],
  }, async (request: PartnerAuthedRequest, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) return reply.status(400).send({ error: 'periodo_invalido' });
    const resumo = await getPartnerResumo(getPartnerContext(request), parsed.data.period);
    return reply.status(200).send({ rows: [resumo].filter(Boolean) });
  });
}
