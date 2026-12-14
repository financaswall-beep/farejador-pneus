import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { pool } from '../persistence/db.js';
import { env } from '../shared/config/env.js';
import { hashSessionToken } from '../parceiro/password.js';
import type { PartnerContext } from '../parceiro/auth.js';
import { registerPartnerUnitSummaryRoute } from '../parceiro/route-unit-summary.js';
import { managedUnits } from '../parceiro/unit-summary.js';
import { extractAdminSessionCookie } from './auth.js';
import {
  listOperationWorkplaces, publicOperationWorkplace, selectUnitChannels,
  type OperationAuthResult, type OperationWorkplace,
} from './caixa/operation-auth.js';

type Channel = 'panel' | 'operation';
type Prepare<S> = (person: string, user: string, place: OperationWorkplace, db: PoolClient,
  until: number) => Promise<S | null>;
type Publish<S> = (reply: FastifyReply, session: S, proof: string) => FastifyReply;

const id = z.string().max(100).regex(/^(matrix|partner:[a-z0-9-]+)$/);
const source = z.object({ current_id: id, unit_access: z.string().max(150) });
const change = source.extend({ workplace_id: id, choice: z.string().max(120) }).strict();
const unitPath = '/admin/api/auth/unidades';
const windowMs = 12 * 60 * 60 * 1000;

// Uma chave derivada por finalidade e ambiente. A prova não autentica ninguém
// sozinha e não transforma credencial de ativação ou sessão antiga em login pessoal.
const signingKey = hkdfSync('sha256', env.ADMIN_AUTH_TOKEN, env.FAREJADOR_ENV, 'farejador/workplace/v1', 32);
function sign(...fields: unknown[]): string {
  return createHmac('sha256', Buffer.from(signingKey)).update(JSON.stringify(fields)).digest('base64url');
}

function matches(value: string, expected: string) {
  return Buffer.byteLength(value) === expected.length && timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}

function binding(place: OperationWorkplace) {
  return [place.id, place.channel, place.role, place.kind === 'matrix' ? place.collaboratorId : place.tokenId];
}

export function unitAccess(
  token: string, person: string, place: OperationWorkplace, preferred: Channel, until = Date.now() + windowMs,
) {
  const mac = sign('access', hashSessionToken(token), person, binding(place), preferred, until);
  return [until, preferred, mac].join('.');
}

function option(access: string, place: OperationWorkplace, expires = Date.now() + 120_000) {
  return expires + '.' + sign('choice', access, binding(place), expires);
}

export async function lastUnit(result: OperationAuthResult, matrixReturn: boolean, db: Pick<Pool, 'query'> = pool) {
  const { workplaces, personId } = result;
  const matrix = workplaces.find(place => place.kind === 'matrix');
  if (workplaces.length === 1 || (matrixReturn && matrix)) return matrix ?? workplaces[0]!;
  // A auditoria serve só de preferência. Os vínculos ativos vêm da autenticação.
  const last = await db.query<{ id: string }>(
    `SELECT payload_after->>'id' AS id FROM audit.events
      WHERE environment=$1 AND entity_table='network.partner_people' AND entity_id=$2
        AND domain='access' AND event_type='workplace.switched'
      ORDER BY created_at DESC, audit.events.id DESC LIMIT 1`, [env.FAREJADOR_ENV, personId],
  );
  return workplaces.find(place => place.id === last.rows[0]?.id)
    ?? matrix ?? workplaces.find(place => place.role === 'owner') ?? workplaces[0]!;
}

function credential(request: FastifyRequest, current: string) {
  const auth = request.headers.authorization;
  if (auth !== undefined) {
    const token = /^Bearer ((?:cs|ps)_[a-f0-9]{64})$/.exec(auth)?.[1];
    return token && token.startsWith('cs_') === (current === 'matrix') ? token : null;
  }
  const cookie = extractAdminSessionCookie(request);
  return current === 'matrix' && cookie && /^ms_[a-f0-9]{64}$/.test(cookie) ? cookie : null;
}

type Origin = { person_id: string; username: string; token_id: string | null; expires_at: Date };

async function resolveOrigin(db: PoolClient, token: string, data: z.infer<typeof source>, lock: boolean) {
  const [expires, preferred] = data.unit_access.split('.');
  const until = Number(expires);
  if (!(until > Date.now()) || (preferred !== 'panel' && preferred !== 'operation')) return;
  const partner = token.startsWith('ps_');
  const table = partner ? 'network.partner_sessions' : 'network.matriz_staff_sessions';
  const hash = hashSessionToken(token);
  const result = await db.query<Origin>(
    `SELECT p.id AS person_id, p.username, s.expires_at, ${partner ? 'a.id' : 'NULL'} AS token_id
       FROM ${table} s
       ${partner ? 'JOIN network.partner_access_tokens a ON a.id=s.token_id AND a.environment=s.environment AND a.revoked_at IS NULL AND a.access_suspended_at IS NULL' : ''}
       JOIN network.partner_people p ON p.id=${partner ? 'a' : 's'}.person_id AND p.environment=s.environment
      WHERE s.environment=$1 AND s.session_hash=$2 AND s.revoked_at IS NULL AND s.expires_at>now()
        AND p.revoked_at IS NULL AND p.password_hash IS NOT NULL
        AND (p.password_set_at IS NULL OR p.password_set_at <= s.created_at)
      ${lock ? 'FOR UPDATE OF s' : ''}`, [env.FAREJADOR_ENV, hash],
  );
  const row = result.rows[0];
  if (!row) return;
  const all = await listOperationWorkplaces(env.FAREJADOR_ENV, row.person_id, db, 'unified');
  const account = selectUnitChannels({
    personId: row.person_id, username: row.username, workplaces: all,
  }, env.OPERACAO_LOJA_PORTAL, preferred, env.MATRIZ_CAIXA_PORTAL);
  const current = account?.workplaces.find(place => place.id === data.current_id);
  if (!account || !current || (current.kind === 'partner' && current.tokenId !== row.token_id)) return;
  if (!matches(data.unit_access, unitAccess(token, row.person_id, current, preferred, until))) return;
  return { account, current, table, hash, preferred: preferred as Channel, until: Math.min(until, row.expires_at.getTime()) };
}

/** Valida a prova da entrada comum e limita as lojas pelo mesmo cliente do seletor. */
async function readManagedUnits(request: FastifyRequest, ctx: PartnerContext) {
  const parsed = source.safeParse({
    current_id: 'partner:' + ctx.slug, unit_access: request.headers['x-unit-access'],
  });
  const token = parsed.success && credential(request, parsed.data.current_id);
  if (!parsed.success || !token) return [];
  const db = await pool.connect();
  try {
    const origin = await resolveOrigin(db, token, parsed.data, false);
    if (origin?.current.kind !== 'partner') return [];
    return await managedUnits(db, ctx, {
      personId: origin.account.personId,
      tokenIds: origin.account.workplaces.flatMap(place => place.kind === 'partner' ? [place.tokenId] : []),
    });
  } finally { db.release(); }
}

function reject(reply: FastifyReply, status: 401 | 403) {
  return reply.status(status).send({ error: status === 401 ? 'session_invalid' : 'unit_denied' });
}

function sameOrigin(req: FastifyRequest) {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin';
  return !!req.headers.host && req.headers.origin === req.protocol + '://' + req.headers.host;
}

export function registerUnitRoutes<S extends { credential: string }>(
  app: FastifyInstance, prepare: Prepare<S>, publish: Publish<S>,
) {
  registerPartnerUnitSummaryRoute(app, readManagedUnits);
  app.post(unitPath, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!sameOrigin(req)) return reject(reply, 403);
    const parsed = source.strict().safeParse(req.body);
    const token = parsed.success && credential(req, parsed.data.current_id);
    if (!parsed.success || !token) return reject(reply, 401);
    const db = await pool.connect();
    try {
      const origin = await resolveOrigin(db, token, parsed.data, false);
      if (!origin) return reject(reply, 401);
      return reply.send({ workplaces: origin.account.workplaces.map(place => ({
        ...publicOperationWorkplace(place), choice: option(parsed.data.unit_access, place),
      })) });
    } finally { db.release(); }
  });

  app.post(unitPath + '/trocar', (req, reply) => switchUnit(req, reply, true));

  async function switchUnit(req: FastifyRequest, reply: FastifyReply, retry: boolean): Promise<FastifyReply> {
    reply.header('Cache-Control', 'no-store');
    if (!sameOrigin(req)) return reject(reply, 403);
    const parsed = change.safeParse(req.body);
    if (!parsed.success) return reject(reply, source.safeParse(req.body).success ? 403 : 401);
    const data = parsed.data;
    const token = credential(req, data.current_id);
    if (!token) return reject(reply, 401);
    const db = await pool.connect();
    const cancel = async (status: 401 | 403) => {
      await db.query('ROLLBACK');
      return reject(reply, status);
    };
    try {
      await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      const origin = await resolveOrigin(db, token, data, true);
      if (!origin) return await cancel(401);
      const { account, current, preferred, until } = origin;
      const next = account.workplaces.find(item => item.id === data.workplace_id);
      const expiry = Number(data.choice.split('.')[0]);
      if (!next || next.id === current.id || !(expiry > Date.now()) ||
          !matches(data.choice, option(data.unit_access, next, expiry))) return await cancel(403);

      const session = await prepare(account.personId, account.username, next, db, until);
      if (!session) return await cancel(403);
      const revoked = await db.query(
        `UPDATE ${origin.table} SET revoked_at=now()
          WHERE environment=$1 AND session_hash=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp()`,
        [env.FAREJADOR_ENV, origin.hash],
      );
      if (revoked.rowCount !== 1 || until <= Date.now()) return await cancel(401);
      await db.query(
        `INSERT INTO audit.events(environment,domain,entity_table,entity_id,event_type,actor_label,payload_before,payload_after)
         VALUES ($1,'access','network.partner_people',$2,'workplace.switched','self',$3,$4)`,
        [env.FAREJADOR_ENV, account.personId, { id: current.id, channel: current.channel },
          { id: next.id, channel: next.channel }],
      );
      const access = unitAccess(session.credential, account.personId, next, preferred, until);
      await db.query('COMMIT');
      return publish(reply, session, access);
    } catch (err) {
      await db.query('ROLLBACK');
      // O /me pode ter atualizado last_used_at enquanto a troca pegava o bloqueio.
      // Revalidar tudo uma vez distingue esse caso de uma sessão já encerrada.
      if ((err as { code?: string }).code === '40001' && retry) return switchUnit(req, reply, false);
      throw err;
    } finally { db.release(); }
  }
}
