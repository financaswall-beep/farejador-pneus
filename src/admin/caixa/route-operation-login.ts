import type { PoolClient } from 'pg';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../../shared/config/env.js';
import { retiredLogin } from '../../parceiro/route-login.js';
import { mintPartnerSession } from '../../parceiro/queries.js';
import { mintCaixaSessionForPerson } from './queries.js';
import type { OperationWorkplace } from './operation-auth.js';

export async function issueOperationSession(
  environment: 'prod' | 'test',
  personId: string,
  username: string,
  workplace: OperationWorkplace,
  client?: PoolClient,
  until?: number,
) {
  if (workplace.kind === 'matrix') {
    const session = await mintCaixaSessionForPerson(
      environment,
      personId,
      workplace.collaboratorId, client, until,
    );
    if (!session) return null;
    return {
      mode: 'direct' as const,
      scope: 'matrix' as const,
      workplace_id: workplace.id,
      store_name: workplace.name,
      role: workplace.role,
      modules: {...workplace.modules,conversas:workplace.modules.vendas && (!env.MATRIZ_CUSTOMER_IDENTITY || workplace.role==='owner')},
      ...session,
    };
  }
  const session = await mintPartnerSession(environment, workplace.tokenId, client, until);
  if (!session) return null;
  return {
    mode: 'direct' as const,
    scope: 'partner' as const,
    workplace_id: workplace.id,
    slug: workplace.slug,
    store_name: workplace.name,
    role: workplace.role,
    display_name: workplace.displayName,
    username,
    modules: workplace.modules,
    ...session,
  };
}

export function registerCaixaOperationLoginRoutes(
  fastify: FastifyInstance,
  flagGate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>,
): void {
  // Favoritos antigos abrem /operacao. Nunca redirecionar um POST com credenciais.
  for (const route of ['/api/caixa/login', '/api/caixa/login/escolher']) {
    fastify.post(route, { preHandler: flagGate }, retiredLogin);
  }
}
