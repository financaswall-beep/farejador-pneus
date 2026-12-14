import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { rateLimitHit, rateLimitRetryAfterSeconds } from '../shared/rate-limit.js';
import { getPartnerContext, requireOwner, requirePartnerAuth, type PartnerAuthedRequest } from './auth.js';
import { hashSessionToken } from './password.js';
import { staffInvitations } from './queries.js';
import { bearerFrom } from './request-token.js';
import { requirePersonalSession } from './route-operation-profile.js';
import { invitationSchema } from './staff-invitations.js';

const managePath = '/parceiro/:slug/api/funcionarios/:tokenId/convites';
const inboxPath = '/parceiro/:slug/api/operacao/perfil/convites';
const target = z.object({ tokenId: z.string().uuid() });
const invitation = z.object({ id: z.string().uuid() });
const answer = z.object({ accept: z.boolean() }).strict();
const owner = [requirePartnerAuth, requireOwner, requirePersonalSession];
const personal = [requirePartnerAuth, requirePersonalSession];

function session(request: PartnerAuthedRequest) {
  return { ctx: getPartnerContext(request), sessionHash: hashSessionToken(bearerFrom(request)) };
}

function unavailable(reply: FastifyReply, code = 404) {
  return reply.code(code).send({ error: 'invitation_unavailable' });
}

export function registerPartnerStaffInvitationRoutes(app: FastifyInstance) {
  app.get(managePath, { preHandler: owner }, async (req: PartnerAuthedRequest, reply) => {
    const params = target.safeParse(req.params);
    if (!params.success) return unavailable(reply);
    return await staffInvitations.options(session(req),params.data.tokenId) ?? unavailable(reply);
  });

  app.post(managePath, { preHandler: owner }, async (req: PartnerAuthedRequest, reply) => {
    const params = target.safeParse(req.params);
    if (!params.success) return unavailable(reply);
    const parsed = invitationSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_invitation' });
    const actor = session(req);
    const key = 'staff-invitation:' + actor.ctx.environment + ':' + actor.ctx.tokenId;
    if (rateLimitHit(key,30,60_000)) {
      return reply.code(429).header('Retry-After', rateLimitRetryAfterSeconds(key)).send({ error:'too_many_attempts' });
    }
    const result = await staffInvitations.send(actor,params.data.tokenId,parsed.data);
    if (!result) return unavailable(reply);
    if (result === 'pending') return unavailable(reply,409);
    return reply.code(201).send({ ok:true, ...result });
  });

  app.delete(managePath + '/:id', { preHandler: owner }, async (req: PartnerAuthedRequest, reply) => {
    const parsed = target.merge(invitation).safeParse(req.params);
    if (!parsed.success) return unavailable(reply);
    const { tokenId,id } = parsed.data;
    const cancelled = await staffInvitations.decide(session(req),tokenId,id,'cancelled');
    return cancelled ? { ok:true } : unavailable(reply);
  });

  app.get(inboxPath, { preHandler: personal }, async (req: PartnerAuthedRequest, reply) => {
    return await staffInvitations.inbox(session(req)) ?? reply.code(403).send({ error:'partner_forbidden_employee_only' });
  });

  app.post(inboxPath + '/:id/responder', { preHandler: personal }, async (req: PartnerAuthedRequest, reply) => {
    const actor = session(req);
    if (actor.ctx.role !== 'funcionario') return reply.code(403).send({ error:'partner_forbidden_employee_only' });
    const params = invitation.safeParse(req.params);
    if (!params.success) return unavailable(reply);
    const body = answer.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error:'invalid_invitation' });
    const decision = body.data.accept ? 'accepted' : 'declined';
    try {
      const ok = await staffInvitations.decide(actor,actor.ctx.tokenId,params.data.id,decision);
      return ok ? { ok:true, accepted:body.data.accept } : unavailable(reply);
    } catch (error) {
      if ((error as {code?: string}).code === '23505') return unavailable(reply,409);
      throw error;
    }
  });
}
