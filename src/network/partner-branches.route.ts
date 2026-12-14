import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { requireAdminOwner } from '../admin/auth.js';
import { operatorLabel } from '../admin/painel/route-helpers.js';
import { getPartnerContext, requireOwner, requirePartnerAuth, type PartnerAuthedRequest } from '../parceiro/auth.js';
import { hashSessionToken } from '../parceiro/password.js';
import { bearerFrom } from '../parceiro/request-token.js';
import { requirePersonalSession } from '../parceiro/route-operation-profile.js';
import { pool } from '../persistence/db.js';
import { env } from '../shared/config/env.js';
import { logger } from '../shared/logger.js';
import { normalizeCheckoutPhone } from '../shared/phone.js';
import { rateLimitHit, rateLimitRetryAfterSeconds } from '../shared/rate-limit.js';
import { resolveNetworkMunicipality } from './municipality-catalog.js';
import { BranchError, listBranches, requestBranch, resubmitBranch, reviewBranch } from './partner-branches.js';

const partner = '/parceiro/:slug/api/filiais';
const matrix = '/admin/api/partners/branches';
const owner = [requirePartnerAuth,requireOwner,requirePersonalSession];
const target = z.object({id:z.string().uuid()});
const form = z.object({
  idempotency_key:z.string().uuid(),
  name:z.string().trim().min(2).max(120),
  address:z.string().trim().min(5).max(250),
  city:z.string().trim().max(100).transform(value => resolveNetworkMunicipality(value)?.name)
    .pipe(z.string()),
  phone:z.string().trim().max(24).transform(normalizeCheckoutPhone).pipe(z.string().startsWith('+55')),
}).strict();
const decision = z.discriminatedUnion('decision',[
  z.object({decision:z.literal('approved'),reason:z.string().max(300).optional()}).strict(),
  z.object({decision:z.literal('rejected'),reason:z.string().trim().min(3).max(300)}).strict(),
]);

function session(req: PartnerAuthedRequest) {
  return {ctx:getPartnerContext(req),sessionHash:hashSessionToken(bearerFrom(req))};
}
async function send(reply: FastifyReply, read: () => Promise<object>) {
  reply.header('Cache-Control','private, no-store');
  try {
    const result = await read();
    return reply.send(result);
  } catch (error) {
    if (error instanceof BranchError) return reply.code(error.status).send({error:error.message,blockers:error.blockers});
    const code = (error as { code?: string })?.code;
    logger.error({ code:code?.match?.(/^[A-Z0-9]{5}$/)?.[0] },'partner_branch_unavailable');
    return reply.code(503).send({error:'branch_unavailable'});
  }
}

export function registerPartnerBranchRoutes(app: FastifyInstance) {
  app.get(partner,{preHandler:owner},async (req: PartnerAuthedRequest,reply) =>
    send(reply,async () => ({rows:await listBranches(pool,env.FAREJADOR_ENV,session(req))})));

  app.post(partner,{preHandler:owner},async (req: PartnerAuthedRequest,reply) => {
    const data = form.safeParse(req.body);
    if (!data.success) return reply.code(400).send({error:'invalid_branch'});
    const actor = session(req);
    const key = 'branch:'+actor.ctx.environment+':'+actor.ctx.partnerId;
    if (rateLimitHit(key,20,60_000)) {
      return reply.code(429).header('Retry-After',rateLimitRetryAfterSeconds(key)).send({error:'too_many_attempts'});
    }
    return send(reply,async () => {
      const result = await requestBranch(pool,actor,data.data);
      reply.code(result.replayed ? 200 : 201);
      return {row:result.row};
    });
  });

  app.post(partner+'/:id/reapresentar',{preHandler:owner},async (req: PartnerAuthedRequest,reply) => {
    const params = target.safeParse(req.params);
    if (!params.success || !z.object({}).strict().safeParse(req.body ?? {}).success) {
      return reply.code(400).send({error:'invalid_branch'});
    }
    return send(reply,async () => ({row:await resubmitBranch(pool,session(req),params.data.id)}));
  });

  app.get(matrix,{preHandler:requireAdminOwner},async (_req,reply) =>
    send(reply,async () => ({rows:await listBranches(pool,env.FAREJADOR_ENV)})));

  app.post(matrix+'/:id/review',{preHandler:requireAdminOwner},async (req,reply) => {
    const params = target.safeParse(req.params);
    const data = decision.safeParse(req.body);
    if (!params.success || !data.success) return reply.code(400).send({error:'invalid_review'});
    return send(reply,async () => ({
      row:await reviewBranch(pool,env.FAREJADOR_ENV,params.data.id,data.data,operatorLabel(req)),
    }));
  });
}
