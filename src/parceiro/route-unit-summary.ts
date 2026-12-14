import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { getPartnerContext, requirePartnerAuth, requireScreen, type PartnerAuthedRequest, type PartnerContext } from './auth.js';
import { summarizeUnits, type ManagedUnit } from './unit-summary.js';

type ResolveScope = (request: PartnerAuthedRequest, context: PartnerContext) => Promise<ManagedUnit[]>;

export function registerPartnerUnitSummaryRoute(app: FastifyInstance, scope: ResolveScope): void {
  app.get('/parceiro/:slug/api/resumo-unidades', {
    preHandler: [requirePartnerAuth, requireScreen('resumo')],
  }, async (request: PartnerAuthedRequest, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    if (Object.keys(request.query ?? {}).length) return reply.code(400).send({ error: 'invalid_query' });
    const ctx = getPartnerContext(request);
    const units = await scope(request, ctx);
    if (!units.length) return reply.code(403).send({ error: 'unit_denied' });
    const summary = await summarizeUnits(ctx.environment, units);
    // Troca de sessão ou perda de permissão durante uma consulta lenta invalida o resultado.
    if (!isDeepStrictEqual(units, await scope(request, ctx))) return reply.code(403).send({ error: 'unit_denied' });
    return summary;
  });
}
