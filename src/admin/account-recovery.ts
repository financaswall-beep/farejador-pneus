import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { issuePersonRecoveryCode, recoverPersonPassword } from '../parceiro/person-password.js';
import { pool } from '../persistence/db.js';
import { env } from '../shared/config/env.js';
import { rateLimitClear, rateLimitHit, rateLimitRetryAfterSeconds } from '../shared/rate-limit.js';

const route = '/admin/api/auth/recuperacao';
const windowMs = 5 * 60 * 1000;
const username = z.string().trim().min(3).max(60).regex(/^[a-zA-Z0-9._-]+$/);
const issue = z.object({ username, password: z.string().min(1).max(200) }).strict();
const redeem = z.object({
  username,
  code: z.string().max(80).refine(value => /^[a-f0-9]{32}$/i.test(value.replace(/[\s-]/g, ''))),
  new_password: z.string().min(12).max(200),
}).strict();

function deny(reply: FastifyReply) {
  return reply.status(401).send({ error: 'invalid_credentials' });
}

function limit(reply: FastifyReply, key: string) {
  return reply.header('Retry-After', String(rateLimitRetryAfterSeconds(key)))
    .status(429).send({ error: 'too_many_attempts' });
}

// A emissão confere a senha e compartilha os limites do login. Já o resgate
// precisa continuar disponível quando houve muitos erros de senha.
function guard(prefix: 'admin-login' | 'admin-recovery') {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
    const ipKey = prefix + ':ip:' + request.ip;
    if (rateLimitHit(ipKey, 20, windowMs)) return limit(reply, ipKey);
    const user = z.object({ username }).safeParse(request.body);
    if (!user.success) return deny(reply);
    const userKey = prefix + ':user:' + user.data.username.toLowerCase();
    if (rateLimitHit(userKey, 10, windowMs)) return limit(reply, userKey);
  };
}

export function registerAccountRecoveryRoutes(fastify: FastifyInstance): void {
  fastify.post(route + '/gerar', { preHandler: guard('admin-login') }, async (request, reply) => {
    const parsed = issue.safeParse(request.body);
    if (!parsed.success) return deny(reply);
    const { username, password } = parsed.data;
    const issued = await issuePersonRecoveryCode(env.FAREJADOR_ENV, username, password, pool);
    if (!issued) return deny(reply);
    rateLimitClear('admin-login:user:' + username.toLowerCase());
    return reply.send(issued);
  });

  fastify.post(route, { preHandler: guard('admin-recovery') }, async (request, reply) => {
    const parsed = redeem.safeParse(request.body);
    if (!parsed.success) {
      if (parsed.error.issues.some(issue => issue.path[0] === 'new_password')) {
        return reply.status(400).send({ error: 'invalid_password' });
      }
      return deny(reply);
    }
    const { username, code, new_password } = parsed.data;
    const result = await recoverPersonPassword(env.FAREJADOR_ENV, username, code, new_password, pool);
    if (result === 'same_password') return reply.status(400).send({ error: 'same_password' });
    if (result !== 'changed') return deny(reply);
    rateLimitClear('admin-recovery:user:' + username.toLowerCase());
    rateLimitClear('admin-login:user:' + username.toLowerCase());
    return reply.send({ ok: true });
  });
}
