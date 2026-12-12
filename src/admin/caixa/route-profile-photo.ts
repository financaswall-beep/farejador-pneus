import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../../shared/config/env.js';
import { registerProfilePhotoRoutes } from '../../photos/profile-routes.js';
import type { CaixaAuth } from './queries.js';

type Guard = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
type Request = FastifyRequest & { caixa?: CaixaAuth };

export function registerCaixaProfilePhotoRoutes(app: FastifyInstance, flagGate: Guard, requireCaixaAuth: Guard): void {
  registerProfilePhotoRoutes(app, '/api/caixa/profile/photo', [flagGate, requireCaixaAuth], request => ({
    environment: env.FAREJADOR_ENV,
    personId: (request as Request).caixa!.personId,
  }));
}
