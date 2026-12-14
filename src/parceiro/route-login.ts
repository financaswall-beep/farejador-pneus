import type { FastifyReply, FastifyRequest } from 'fastify';

// A ativação por código continua separada da autenticação por senha.
export const LOGIN_MAX_ATTEMPTS = 10;
export const LOGIN_WINDOW_MS = 5 * 60 * 1000;

// Um cliente desatualizado precisa abrir /login. Nunca reencaminhar o corpo de um POST.
export async function retiredLogin(_request: FastifyRequest, reply: FastifyReply) {
  return reply.header('Cache-Control', 'no-store').status(410)
    .send({ error: 'login_retired', login: '/login' });
}
