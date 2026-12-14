import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { getPartnerContext, requireOwner, requirePartnerAuth, type PartnerAuthedRequest } from './auth.js';
import { hashSessionToken } from './password.js';
import { staffContracts } from './queries.js';
import { bearerFrom } from './request-token.js';
import { requirePersonalSession } from './route-operation-profile.js';
import { contractProposal } from './staff-contracts.js';

const route = '/parceiro/:slug/api/funcionarios/:tokenId/contratos';
const preHandler = [requirePartnerAuth,requireOwner,requirePersonalSession];
const params = z.object({tokenId:z.string().uuid(),id:z.string().uuid().optional()});
const confirmation = z.object({confirm:z.literal(true)}).strict();
const ending = confirmation.extend({ends_on:z.string().date()});
const conflicts = ['contract_conflict','contract_weekly','payroll_payer_conflict','payroll_changed','payroll_period_closed'];
const invalid = (reply:FastifyReply) => reply.code(400).send({error:'invalid_contract'});

async function execute(request:PartnerAuthedRequest,reply:FastifyReply,action:Parameters<typeof staffContracts>[1]) {
  const target = params.safeParse(request.params);
  if (!target.success) return invalid(reply);
  try {
    const result = await staffContracts({ctx:getPartnerContext(request),staffId:target.data.tokenId,
      sessionHash:hashSessionToken(bearerFrom(request))},action);
    return reply.code(action.kind==='add'?201:200).send(result);
  } catch (e) {
    if (e instanceof Error && e.message==='contract_unavailable') return reply.code(404).send({error:e.message});
    if (e instanceof Error && conflicts.includes(e.message)) return reply.code(409).send({error:e.message});
    throw e;
  }
}

export function registerStaffContractRoutes(app:FastifyInstance) {
  app.get(route,{preHandler},(req:PartnerAuthedRequest,reply)=>execute(req,reply,{kind:'read'}));
  app.post(route,{preHandler},async (req:PartnerAuthedRequest,reply)=>{
    const body = contractProposal.safeParse(req.body);
    return body.success ? execute(req,reply,{kind:'add',data:body.data}) : invalid(reply);
  });
  app.post(route+'/:id/encerrar',{preHandler},async (req:PartnerAuthedRequest,reply)=>{
    const body = ending.safeParse(req.body), target = params.safeParse(req.params);
    return body.success && target.success && target.data.id ?
      execute(req,reply,{kind:'end',id:target.data.id,ends_on:body.data.ends_on}) : invalid(reply);
  });
  app.post(route+'/:id/cancelar',{preHandler},async (req:PartnerAuthedRequest,reply)=>{
    const target = params.safeParse(req.params);
    return confirmation.safeParse(req.body).success && target.success && target.data.id ?
      execute(req,reply,{kind:'cancel',id:target.data.id}) : invalid(reply);
  });
}
