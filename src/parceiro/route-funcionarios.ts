import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { revokePartnerSse } from './sse-ticket.js';
import { registerPartnerStaffInvitationRoutes } from './route-staff-invitations.js';
import { registerStaffContractRoutes } from './route-staff-contracts.js';
import { getPartnerContext, requireOwner, requirePartnerAuth, type PartnerAuthedRequest } from './auth.js';
import { PartnerUsernameConflictError, reactivatePartnerFuncionario, setStaffAccessSuspension } from './queries.js';

const paramsSchema = z.object({ slug: z.string(), tokenId: z.string().uuid() });

/** Fecha o ciclo de vida do funcionário sem apagar vendas, comissões ou auditoria. */
export function registerPartnerFuncionarioReactivationRoute(fastify: FastifyInstance): void {
  registerPartnerStaffInvitationRoutes(fastify);
  registerStaffContractRoutes(fastify);
  const accessSchema = z.object({ suspended: z.boolean() }).strict();
  fastify.put('/parceiro/:slug/api/funcionarios/:tokenId/acesso', {
    preHandler: [requirePartnerAuth, requireOwner],
  }, async (request: PartnerAuthedRequest, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = paramsSchema.safeParse(request.params);
    if (!parsed.success) return reply.status(404).send({ error: 'funcionario_not_found' });
    const body = accessSchema.safeParse(request.body);
    if (!body.success) return reply.status(400).send({ error: 'invalid_access' });
    const result = await setStaffAccessSuspension(getPartnerContext(request), parsed.data.tokenId, body.data.suspended);
    if (!result) return reply.status(404).send({ error: 'funcionario_not_found' });
    if (body.data.suspended) revokePartnerSse(parsed.data.tokenId);
    return reply.status(200).send({ ok: true, ...result });
  });

  fastify.post('/parceiro/:slug/api/funcionarios/:tokenId/reativar', {
    preHandler: [requirePartnerAuth, requireOwner],
  }, async (request: PartnerAuthedRequest, reply) => {
    const parsed = paramsSchema.safeParse(request.params);
    if (!parsed.success) return reply.status(404).send({ error: 'funcionario_not_found' });
    try {
      const result = await reactivatePartnerFuncionario(getPartnerContext(request), parsed.data.tokenId);
      if (!result.reactivated) return reply.status(404).send({ error: 'funcionario_not_found' });
      return reply.status(200).send(result);
    } catch (err) {
      if (err instanceof Error && err.message === 'payroll_payer_conflict') {
        return reply.status(409).send({ error: err.message });
      }
      if (err instanceof PartnerUsernameConflictError) return reply.status(409).send({ error: 'username_taken' });
      throw err;
    }
  });
}
