import type { PoolClient } from 'pg';
import { lastUnit, registerUnitRoutes, unitAccess } from './workplace-switch.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { env } from '../shared/config/env.js';
import {
  rateLimitBlocked,
  rateLimitClear,
  rateLimitHit,
  rateLimitRetryAfterSeconds,
} from '../shared/rate-limit.js';
import { logger } from '../shared/logger.js';
import {
  extractAdminSessionCookie,
  getAdminContext,
  hasValidEmergencyAdminToken,
  requireAdminAuth,
  type AdminAuthedRequest,
} from './auth.js';
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_SECONDS,
  MatrizAdminUsernameTakenError,
  MatrizOwnerAlreadyConfiguredError,
  bootstrapMatrizOwner,
  hasMatrizOwner,
  mintMatrizAdminSessionForPerson,
  revokeMatrizAdminSession,
  type MatrizAdminLoginResult,
} from './session.js';
import { mintPartnerSession } from '../parceiro/queries.js';
import {
  authenticatePanelAccess,
  authenticateUnifiedAccess,
  listOperationWorkplaces,
  publicOperationWorkplace,
  resolveTicketWorkplace,
  type OperationWorkplace,
} from './caixa/operation-auth.js';
import { consumePanelLoginTicket, newPanelLoginTicket } from './panel-login-ticket.js';
import { issueOperationSession } from './caixa/route-operation-login.js';
import { matrixPanelModules } from './panel-modules.js';

const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_PER_USER = 10;
const LOGIN_MAX_PER_IP = 20;
const BOOTSTRAP_MAX_PER_IP = 5;

const usernameField = z.string().trim().min(3).max(60).regex(/^[a-zA-Z0-9._-]+$/);
const channelField = z.enum(['panel', 'operation']).optional();
const loginSchema = z.object({
  username: usernameField, password: z.string().min(1).max(200),
  entry: z.literal('unified').optional(),
  preferred_channel: channelField,
  matrix_return: z.literal(true).optional(),
});
const workplaceSchema = z.object({
  channel: channelField,
  ticket: z.string().regex(/^pt_[a-f0-9]{64}$/),
  workplace_id: z.string().min(1).max(100).regex(/^(matrix|partner:[a-z0-9-]+)$/),
});
const bootstrapSchema = z.object({
  display_name: z.string().trim().min(2).max(120),
  username: usernameField,
  password: z.string().min(12).max(200),
});

function cookieHeader(value: string, maxAge: number): string {
  const secure = env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

function setSessionCookie(reply: FastifyReply, sessionToken: string): void {
  reply.header('Set-Cookie', cookieHeader(sessionToken, ADMIN_SESSION_TTL_SECONDS));
}

function clearSessionCookie(reply: FastifyReply): void {
  reply.header('Set-Cookie', cookieHeader('', 0));
}

function publicUser(result: MatrizAdminLoginResult) {
  return {
    display_name: result.context.displayName,
    username: result.context.username,
    role: result.context.role,
    expires_at: result.expiresAt,
  };
}

function tooMany(reply: FastifyReply, key: string) {
  return reply.header('Retry-After', String(rateLimitRetryAfterSeconds(key)))
    .status(429).send({ error: 'too_many_attempts' });
}

// Só publica cookie e dados da nova sessão após a transação da troca confirmar.
async function prepareSession(
  personId: string, username: string, workplace: OperationWorkplace,
  client?: PoolClient, until?: number,
) {
  if (workplace.channel === 'operation') {
    if (!env.OPERACAO_LOJA_PORTAL) return null;
    const session = await issueOperationSession(env.FAREJADOR_ENV, personId, username, workplace, client, until);
    if (!session) return null;
    return { credential: session.session_token, body: { ...session, channel: workplace.channel } };
  }
  if (workplace.kind === 'matrix') {
    const result = await mintMatrizAdminSessionForPerson(
      env.FAREJADOR_ENV, personId, workplace.collaboratorId, client, until,
    );
    if (!result) return null;
    return { credential: result.sessionToken, body: {
      mode: 'direct' as const, scope: 'matrix' as const, channel: workplace.channel,
      workplace: publicOperationWorkplace(workplace),
      modules: result.context.modules ?? matrixPanelModules(result.context.role), user: publicUser(result),
    } };
  }
  const session = await mintPartnerSession(env.FAREJADOR_ENV, workplace.tokenId, client, until);
  return { credential: session.session_token, body: {
    mode: 'direct' as const, scope: 'partner' as const, channel: workplace.channel,
    workplace: publicOperationWorkplace(workplace), slug: workplace.slug,
    store_name: workplace.name, session_token: session.session_token,
    expires_at: session.expires_at, modules: workplace.modules,
    modern_panel_enabled: workplace.modernPanelEnabled,
    user: { display_name: workplace.displayName, username, role: workplace.role },
  } };
}

function publishSession(
  reply: FastifyReply, session: NonNullable<Awaited<ReturnType<typeof prepareSession>>>, access?: string,
) {
  if (session.credential.startsWith('ms_')) setSessionCookie(reply, session.credential);
  else clearSessionCookie(reply);
  return reply.status(200).send({ ...session.body, unit_access: access });
}

export async function registerAdminLoginRoute(fastify: FastifyInstance): Promise<void> {
  registerUnitRoutes(fastify, prepareSession, publishSession);
  fastify.get('/admin/api/auth/status', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return reply.status(200).send({ bootstrap_required: !(await hasMatrizOwner()) });
  });

  fastify.post('/admin/api/auth/bootstrap', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const rateKey = `admin-bootstrap:${request.ip}`;
    if (rateLimitBlocked(rateKey, BOOTSTRAP_MAX_PER_IP)) return tooMany(reply, rateKey);
    if (!hasValidEmergencyAdminToken(request)) {
      const exceeded = rateLimitHit(rateKey, BOOTSTRAP_MAX_PER_IP, LOGIN_WINDOW_MS);
      if (exceeded) return tooMany(reply, rateKey);
      return reply.status(401).send({ error: 'invalid_emergency_token' });
    }
    const parsed = bootstrapSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'invalid_body' });
    try {
      const result = await bootstrapMatrizOwner({
        displayName: parsed.data.display_name,
        username: parsed.data.username,
        password: parsed.data.password,
      });
      rateLimitClear(rateKey);
      rateLimitClear(`admin-auth:${request.ip}`);
      setSessionCookie(reply, result.sessionToken);
      return reply.status(201).send({ user: publicUser(result) });
    } catch (error) {
      if (error instanceof MatrizOwnerAlreadyConfiguredError) {
        return reply.status(409).send({ error: 'owner_already_configured' });
      }
      if (error instanceof MatrizAdminUsernameTakenError) {
        return reply.status(409).send({ error: 'username_taken' });
      }
      logger.error({ err: error }, 'admin owner bootstrap failed');
      return reply.status(500).send({ error: 'internal_server_error' });
    }
  });

  fastify.post('/admin/api/auth/login', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ipKey = `admin-login:ip:${request.ip}`;
    if (rateLimitBlocked(ipKey, LOGIN_MAX_PER_IP)) return tooMany(reply, ipKey);
    const parsed = loginSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      const exceeded = rateLimitHit(ipKey, LOGIN_MAX_PER_IP, LOGIN_WINDOW_MS);
      if (exceeded) return tooMany(reply, ipKey);
      return reply.status(401).send({ error: 'invalid_credentials' });
    }
    const userKey = `admin-login:user:${parsed.data.username.toLowerCase()}`;
    if (rateLimitBlocked(userKey, LOGIN_MAX_PER_USER)) return tooMany(reply, userKey);

    const { username, password, entry } = parsed.data;
    const result = entry === 'unified'
      ? await authenticateUnifiedAccess(
        env.FAREJADOR_ENV, username, password, env.OPERACAO_LOJA_PORTAL, parsed.data.preferred_channel,
      )
      : await authenticatePanelAccess(env.FAREJADOR_ENV, username, password);
    if (!result) {
      const ipExceeded = rateLimitHit(ipKey, LOGIN_MAX_PER_IP, LOGIN_WINDOW_MS);
      const userExceeded = rateLimitHit(userKey, LOGIN_MAX_PER_USER, LOGIN_WINDOW_MS);
      if (ipExceeded || userExceeded) return tooMany(reply, userExceeded ? userKey : ipKey);
      return reply.status(401).send({ error: 'invalid_credentials' });
    }

    rateLimitClear(ipKey);
    rateLimitClear(userKey);
    rateLimitClear(`admin-auth:${request.ip}`);
    if (entry === 'unified' || result.workplaces.length === 1) {
      const unit = await lastUnit(result, parsed.data.matrix_return === true);
      const session = await prepareSession(result.personId, result.username, unit);
      if (!session) return reply.status(401).send({ error: 'invalid_credentials' });
      const access = result.workplaces.length > 1
        ? unitAccess(session.credential, result.personId, unit, parsed.data.preferred_channel ?? 'panel')
        : undefined;
      return publishSession(reply, session, access);
    }
    clearSessionCookie(reply);
    return reply.status(200).send({
      mode: 'choose',
      ticket: newPanelLoginTicket(
        env.FAREJADOR_ENV, result.personId, result.username, result.workplaces,
      ),
      workplaces: result.workplaces.map(publicOperationWorkplace),
    });
  });

  fastify.post('/admin/api/auth/login/escolher', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ipKey = `admin-login:ip:${request.ip}`;
    if (rateLimitBlocked(ipKey, LOGIN_MAX_PER_IP)) return tooMany(reply, ipKey);
    const parsed = workplaceSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(401).send({ error: 'ticket_invalid' });
    const ticket = consumePanelLoginTicket(parsed.data.ticket);
    if (!ticket || ticket.environment !== env.FAREJADOR_ENV) {
      return reply.status(401).send({ error: 'ticket_invalid' });
    }
    // Um ticket da Central antiga (sem canal) jamais abre uma sessão do app.
    const { channel, workplace_id } = parsed.data;
    const workplaces = ticket.workplaces.filter(place => place.channel === channel);
    const workplace = await resolveTicketWorkplace(
      env.FAREJADOR_ENV, { personId: ticket.personId, workplaces }, workplace_id, channel ?? 'panel',
    );
    if (!workplace) return reply.status(401).send({ error: 'ticket_invalid' });
    const session = await prepareSession(ticket.personId, ticket.username, workplace);
    if (!session) return reply.status(401).send({ error: 'ticket_invalid' });
    rateLimitClear(ipKey);
    return publishSession(reply, session);
  });

  fastify.get('/admin/api/auth/me', { preHandler: requireAdminAuth }, async (request: AdminAuthedRequest, reply) => {
    reply.header('Cache-Control', 'no-store');
    const context = getAdminContext(request);
    const workplaces = context.personId
      ? await listOperationWorkplaces(env.FAREJADOR_ENV, context.personId, undefined, 'panel')
      : [];
    const workplace = workplaces.find((item) => item.kind === 'matrix'
      && item.collaboratorId === context.collaboratorId);
    return reply.status(200).send({
      user: {
        id: context.personId,
        display_name: context.displayName,
        username: context.username,
        role: context.role,
        auth_type: context.authType,
      },
      workplace: workplace ? publicOperationWorkplace(workplace) : {
        id: 'matrix', kind: 'matrix', name: 'Matriz', role: context.role,
      },
       modules: context.modules ?? matrixPanelModules(context.role),
    });
  });

  fastify.post('/admin/api/auth/logout', { preHandler: requireAdminAuth }, async (request, reply) => {
    const sessionToken = extractAdminSessionCookie(request);
    if (sessionToken) await revokeMatrizAdminSession(env.FAREJADOR_ENV, sessionToken);
    clearSessionCookie(reply);
    reply.header('Cache-Control', 'no-store');
    return reply.status(200).send({ ok: true });
  });
}
