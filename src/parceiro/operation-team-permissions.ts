import { partnerJobLabel as roleName, type PartnerJobRole as JobRole } from './job-role.js';
import type { Pool } from 'pg';
import { pool as defaultPool } from '../persistence/db.js';
import { withTeamTransaction } from './team-transaction.js';
import type { OperationPermissionsPayload } from '../shared/operation-team.js';
import type { PartnerContext } from './auth.js';
import {
  getPartnerTokenPermissions,
  upsertPartnerTokenPermissions,
  type PartnerPermissionsInput,
} from './queries.js';

const available = [
  'vendas', 'estoque', 'pedidos', 'clientes', 'entregas',
  'retiradas', 'batepapo', 'resumo', 'financeiro',
  'compras', 'colaboradores', 'catalogo', 'atribuir_vendas', 'minhas_vendas', 'faturamento', 'comissoes_equipe',
  'negociar_preco', 'cancelar_vendas', 'ver_margem',
] as const;

type Queryable = Pick<Pool, 'query'>;

async function member(ctx: PartnerContext, tokenId: string, db: Pick<Pool, 'query'>) {
  const result = await db.query<{
    id: string; name: string; username: string | null; active: boolean; job_role: JobRole;
  }>(
    `SELECT pat.id,COALESCE(NULLIF(btrim(pat.label),''),pat.login_username,'Colaborador') name,
            pat.login_username username,pat.revoked_at IS NULL active,pat.job_role
       FROM network.partner_access_tokens pat
      WHERE pat.environment=$1 AND pat.partner_unit_id=$2 AND pat.id=$3
        AND pat.role='funcionario' LIMIT 1`,
    [ctx.environment, ctx.partnerUnitId, tokenId],
  );
  return result.rows[0] ?? null;
}

export async function getPartnerOperationPermissions(
  ctx: PartnerContext,
  tokenId: string,
  db: Pick<Pool, 'query'> = defaultPool,
): Promise<OperationPermissionsPayload | null> {
  const person = await member(ctx, tokenId, db);
  if (!person?.active) return null;
  const permissions = await getPartnerTokenPermissions(ctx, tokenId, db);
  return {
    unit_name: ctx.unitName,
    member: { ...person, role: roleName(person.job_role) },
    permissions,
    available_permissions: [...available],
    locked: !person.active,
  };
}

export async function savePartnerOperationPermissions(
  ctx: PartnerContext,
  tokenId: string,
  input: PartnerPermissionsInput & { job_role?: JobRole },
  db: Pool = defaultPool,
): Promise<OperationPermissionsPayload> {
  return withTeamTransaction(db, client =>
    writePartnerOperationPermissions(ctx, tokenId, input, input.job_role, client));
}

export async function writePartnerOperationPermissions(
  ctx: PartnerContext, tokenId: string, input: PartnerPermissionsInput,
  jobRole: JobRole | undefined, db: Queryable,
): Promise<OperationPermissionsPayload> {
  if (ctx.role !== 'owner') throw new Error('partner_forbidden_owner_only');
  let previous: OperationPermissionsPayload | null = null;
  let samePermissions = false;
  if (jobRole) {
    // A gravação completa já está em transação. Inclusive nos clientes antigos,
    // poupar as sessões quando cargo e permissões efetivas não mudaram.
    const existing = await db.query<{ job_role: JobRole }>(
      `SELECT job_role FROM network.partner_access_tokens
        WHERE environment=$1 AND partner_unit_id=$2 AND id=$3
          AND role='funcionario' AND revoked_at IS NULL FOR UPDATE`,
      [ctx.environment, ctx.partnerUnitId, tokenId],
    );
    if (!existing.rows.length) throw new Error('collaborator_not_found');
    previous = await getPartnerOperationPermissions(ctx, tokenId, db);
    if (!previous) throw new Error('collaborator_not_found');
    const prior = previous.permissions;
    samePermissions = available.every(key => input[key] === undefined || input[key] === prior[key]);
    if (existing.rows[0]?.job_role === jobRole && samePermissions) return previous;
    const updated = await db.query(
      `UPDATE network.partner_access_tokens SET job_role=$4
        WHERE environment=$1 AND partner_unit_id=$2 AND id=$3
          AND role='funcionario' AND revoked_at IS NULL`,
      [ctx.environment, ctx.partnerUnitId, tokenId, jobRole],
    );
    if ((updated.rowCount ?? 0) !== 1) throw new Error('collaborator_not_found');
  }
  // Uma troca de cargo isolada preserva os acessos, inclusive os da versão anterior do cliente.
  const permissions = previous && samePermissions ? previous.permissions
    : await upsertPartnerTokenPermissions(ctx, tokenId, { ...previous?.permissions, ...input }, db);
  await db.query(
    `UPDATE network.partner_sessions SET revoked_at=now()
      WHERE environment=$1 AND token_id=$2 AND revoked_at IS NULL`,
    [ctx.environment, tokenId],
  );
  const person = await member(ctx, tokenId, db);
  if (!person) throw new Error('collaborator_not_found');
  return {
    unit_name: ctx.unitName,
    member: { ...person, role: roleName(person.job_role) },
    permissions,
    available_permissions: [...available],
    locked: !person.active,
  };
}
