import type { Pool } from 'pg';
import type { PartnerContext } from './auth.js';
import { revokeLocalSessions } from './local-credentials.js';
import { withTeamTransaction } from './team-transaction.js';

/**
 * A suspensão é local. Mantém os períodos de trabalho, as permissões e a senha
 * pessoal. Só um desligamento altera revoked_at no vínculo de emprego.
 */
export async function changeStaffAccess(
  pool: Pool, ctx: PartnerContext, tokenId: string, suspended: boolean,
) {
  if (ctx.role !== 'owner') return null;
  return withTeamTransaction(pool, async db => {
    const key = [ctx.environment, ctx.partnerUnitId, tokenId];
    const target = await db.query<{ access_suspended_at: Date | null }>(
      `SELECT access_suspended_at FROM network.partner_access_tokens
        WHERE environment=$1 AND partner_unit_id=$2 AND id=$3
          AND role='funcionario' AND revoked_at IS NULL FOR UPDATE`, key,
    );
    const current = target.rows[0];
    if (!current) return null;
    if (Boolean(current.access_suspended_at) === suspended) return current;

    const updated = await db.query<{ access_suspended_at: Date | null }>(
      `UPDATE network.partner_access_tokens
          SET access_suspended_at=CASE WHEN $4 THEN clock_timestamp() ELSE NULL END
        WHERE environment=$1 AND partner_unit_id=$2 AND id=$3
          AND role='funcionario' AND revoked_at IS NULL RETURNING access_suspended_at`,
      [...key, suspended],
    );
    // Nova leitura após o bloqueio inclui sessões emitidas enquanto se aguardava.
    // Ao liberar, exigir novo login mesmo se houver sessões de um servidor antigo.
    await revokeLocalSessions(db, ctx.environment, tokenId);
    await db.query(
      `INSERT INTO audit.events
        (environment,domain,entity_table,entity_id,event_type,actor_label,payload_before,payload_after)
       VALUES ($1,'access','network.partner_access_tokens',$2,$3,$4,$5,$6)`,
      [ctx.environment, tokenId, suspended ? 'staff.access_suspended' : 'staff.access_restored',
       'owner:' + ctx.tokenId, current, { ...updated.rows[0], partner_unit_id: ctx.partnerUnitId }],
    );
    return updated.rows[0];
  });
}
