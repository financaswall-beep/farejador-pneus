import type { FastifyReply, FastifyRequest } from 'fastify';
import { partnerPool } from './db.js';
// Pool admin (role 'postgres'): network.partner_token_permissions NÃO tem GRANT pro
// pool restrito do portal (é tabela de AUTORIZAÇÃO, fora do alcance da role do app).
// A leitura do perfil do funcionário é sempre escopada por partner_unit_id na query.
import { pool } from '../persistence/db.js';
import { env } from '../shared/config/env.js';
import { isSessionToken } from './password.js';
import { logger } from '../shared/logger.js';
import {
  permissionsForRole, PERMISSION_COLUMNS, type PermissionRow, type PartnerPermissions, type PartnerScreen,
} from './permissions.js';

export { PARTNER_SCREENS, type PartnerScreen, type PartnerPermissions } from './permissions.js';

export type PartnerRole = 'owner' | 'funcionario';

export interface PartnerContext {
  environment: 'prod' | 'test';
  partnerId: string;
  partnerUnitId: string;
  unitId: string;
  slug: string;
  partnerName: string;
  unitName: string;
  role: PartnerRole;
  // ID do login (linha em network.partner_access_tokens) deste contexto.
  // Usado pra amarrar credenciais (set-credentials no 1º acesso) ao login certo.
  tokenId: string;
}

export interface PartnerAuthedRequest extends FastifyRequest {
  partnerContext?: PartnerContext;
}

interface PartnerAuthRow {
  partner_unit_id: string;
  unit_id: string;
  partner_id: string;
  slug: string;
  partner_name: string;
  unit_name: string;
  token_id: string;
  role: string;
}

function extractBearerToken(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

/**
 * Valida token de parceiro via function SECURITY DEFINER no banco.
 *
 * V2 da Etapa 5 (pos-Codex): a comparacao de hash e feita inteiramente
 * no banco via network.validate_partner_token. A role 'farejador_partner_app'
 * NAO tem SELECT direto em partner_access_tokens — so EXECUTE na function.
 *
 * Isso fecha o buraco "qualquer endpoint que leia partner_access_tokens vaza
 * o mapa da rede inteira", porque a tabela nao e mais lida em SELECT pelo
 * portal — so pela function controlada.
 */
/**
 * Valida slug+token e devolve o contexto do parceiro (ou null se invalido).
 * Reutilizável pelo preHandler e por fluxos internos que validam credenciais.
 */
function rowToContext(row: PartnerAuthRow): PartnerContext {
  // Fail-safe: qualquer valor inesperado de role é tratado como 'funcionario'
  // (o menos privilegiado). Só 'owner' explícito libera tudo.
  const role: PartnerRole = row.role === 'owner' ? 'owner' : 'funcionario';
  return {
    environment: env.FAREJADOR_ENV,
    partnerId: row.partner_id,
    partnerUnitId: row.partner_unit_id,
    unitId: row.unit_id,
    slug: row.slug,
    partnerName: row.partner_name,
    unitName: row.unit_name,
    role,
    tokenId: row.token_id,
  };
}

export async function authenticatePartnerToken(
  slug: string,
  token: string,
): Promise<PartnerContext | null> {
  // A function e SECURITY DEFINER, entao roda com privilegios do owner e nao
  // depende da policy aplicada a role 'farejador_partner_app'.
  const result = await partnerPool.query<PartnerAuthRow>(
    'SELECT * FROM network.validate_partner_token($1, $2, $3)',
    [env.FAREJADOR_ENV, slug, token],
  );

  if (result.rowCount !== 1) return null;
  return rowToContext(result.rows[0]!);
}

/**
 * Valida um TOKEN DE SESSÃO (emitido no login por usuário+senha). Mesma forma de
 * retorno de validate_partner_token, também SECURITY DEFINER (o pool restrito não
 * lê partner_sessions diretamente). Sessão expirada/revogada, ou login revogado,
 * devolve null.
 */
export async function authenticatePartnerSession(
  slug: string,
  sessionToken: string,
): Promise<PartnerContext | null> {
  const result = await partnerPool.query<PartnerAuthRow>(
    'SELECT * FROM network.validate_partner_session($1, $2, $3)',
    [env.FAREJADOR_ENV, slug, sessionToken],
  );

  if (result.rowCount !== 1) return null;
  return rowToContext(result.rows[0]!);
}

/**
 * Entrada única de autenticação: roteia pelo prefixo do bearer.
 *   - `ps_…`  → token de sessão (caminho novo, login por usuário+senha)
 *   - resto   → token de acesso legado (bootstrap do dono / fallback)
 * Um roundtrip só no banco em cada caso.
 */
export async function authenticatePartner(
  slug: string,
  bearer: string,
): Promise<PartnerContext | null> {
  return isSessionToken(bearer)
    ? authenticatePartnerSession(slug, bearer)
    : authenticatePartnerToken(slug, bearer);
}

export async function requirePartnerAuth(request: PartnerAuthedRequest, reply: FastifyReply): Promise<void> {
  const params = request.params as { slug?: string };
  const slug = params.slug?.trim();
  const token = extractBearerToken(request.headers.authorization) ?? (
    typeof request.headers['x-partner-token'] === 'string' ? request.headers['x-partner-token'] : null
  );

  if (!slug || !token) {
    void reply.status(401).send({ error: 'partner_unauthorized' });
    return;
  }

  const context = await authenticatePartner(slug, token);
  if (!context) {
    void reply.status(401).send({ error: 'partner_unauthorized' });
    return;
  }

  request.partnerContext = context;
}

export function getPartnerContext(request: PartnerAuthedRequest): PartnerContext {
  if (!request.partnerContext) {
    throw new Error('partner_context_missing');
  }
  return request.partnerContext;
}

/**
 * Guarda de autorização: só DONO (role='owner') passa. Funcionário leva 403.
 *
 * Etapa 4 (níveis dono/funcionário). Usar SEMPRE depois de requirePartnerAuth,
 * encadeado: { preHandler: [requirePartnerAuth, requireOwner] }. A trava real
 * é aqui no servidor — esconder a aba no front sem barrar o endpoint seria
 * teatro (funcionário poderia chamar a API direto).
 */
export async function requireOwner(request: PartnerAuthedRequest, reply: FastifyReply): Promise<void> {
  const context = request.partnerContext;
  if (!context) {
    void reply.status(401).send({ error: 'partner_unauthorized' });
    return;
  }
  if (context.role !== 'owner') {
    void reply.status(403).send({ error: 'partner_forbidden_owner_only' });
    return;
  }
}

/** O perfil do funcionário vale apenas para o seu vínculo naquela unidade. */
export async function resolvePartnerPermissions(context: PartnerContext): Promise<PartnerPermissions> {
  if (context.role === 'owner') return permissionsForRole(context.role);
  try {
    const perToken = await pool.query<PermissionRow>(
      `SELECT ${PERMISSION_COLUMNS}
         FROM network.partner_token_permissions ptp
        WHERE token_id = $1 AND environment = $2 AND partner_unit_id = $3`,
      [context.tokenId, context.environment, context.partnerUnitId],
    );
    return permissionsForRole(context.role, perToken.rows[0]);
  } catch (err) {
    logger.error({ err, tokenId: context.tokenId, partnerUnitId: context.partnerUnitId }, 'resolvePartnerPermissions_failed_denying_money');
    return permissionsForRole('funcionario');
  }
}

// O servidor revalida o vínculo a cada consulta, inclusive após troca de perfil.
export function requireScreen(screen: PartnerScreen) {
  return async function requireScreenGuard(request: PartnerAuthedRequest, reply: FastifyReply): Promise<void> {
    const context = request.partnerContext;
    if (!context) {
      void reply.status(401).send({ error: 'partner_unauthorized' });
      return;
    }
    // Dono não lê tabela — passa direto (gate §5.3: nunca depende de I/O pra liberar).
    if (context.role === 'owner') return;

    const permissions = await resolvePartnerPermissions(context);
    if (!permissions[screen]) {
      void reply.status(403).send({ error: 'partner_forbidden_screen', screen });
      return;
    }
  };
}

export function requireAnyScreen(...screens: PartnerScreen[]) {
  return async function requireAnyScreenGuard(request: PartnerAuthedRequest, reply: FastifyReply): Promise<void> {
    const context = request.partnerContext;
    if (!context) {
      void reply.status(401).send({ error: 'partner_unauthorized' });
      return;
    }
    if (context.role === 'owner') return;
    const permissions = await resolvePartnerPermissions(context);
    if (!screens.some((screen) => permissions[screen])) {
      void reply.status(403).send({ error: 'partner_forbidden_screen', screens });
    }
  };
}
