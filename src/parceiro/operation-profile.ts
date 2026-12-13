import type { Pool } from 'pg';
import type { PartnerContext } from './auth.js';
import type { PartnerTokenRow } from './partner-staff-account.js';
import { changePersonPassword } from './person-password.js';

export interface OperationProfile {
  person_id: string;
  display_name: string;
  username: string;
  job_role: PartnerTokenRow['job_role'];
  phone: string | null;
}

/** O vínculo vem da sessão da unidade. O celular e a senha pertencem à pessoa. */
export function createOperationProfile(db: Pool) {
  return {
    async staffPhotoPerson(ctx: PartnerContext, tokenId: string): Promise<string | null> {
      if (ctx.role !== 'owner') return null;
      const result = await db.query<{ person_id: string }>(
        `SELECT p.id AS person_id FROM network.partner_access_tokens t
           JOIN network.partner_people p ON p.environment=t.environment AND p.id=t.person_id
          WHERE t.environment=$1 AND t.partner_unit_id=$2 AND t.id=$3
            AND t.role='funcionario' AND t.revoked_at IS NULL AND p.revoked_at IS NULL`,
        [ctx.environment, ctx.partnerUnitId, tokenId],
      );
      return result.rows[0]?.person_id ?? null;
    },
    async read(ctx: PartnerContext): Promise<OperationProfile | null> {
      const result = await db.query<OperationProfile>(
        `SELECT p.id AS person_id, COALESCE(NULLIF(t.label,''), p.username) AS display_name,
                p.username, t.job_role, p.profile_phone AS phone
           FROM network.partner_access_tokens t
           JOIN network.partner_people p ON p.environment=t.environment AND p.id=t.person_id
          WHERE t.environment=$1 AND t.id=$2 AND t.partner_unit_id=$3
            AND t.revoked_at IS NULL AND p.revoked_at IS NULL`,
        [ctx.environment, ctx.tokenId, ctx.partnerUnitId],
      );
      return result.rows[0] ?? null;
    },

    async savePhone(ctx: PartnerContext, personId: string, phone: string | null) {
      const result = await db.query(
        `UPDATE network.partner_people p SET profile_phone=$5
           FROM network.partner_access_tokens t
          WHERE t.environment=$1 AND t.id=$2 AND t.partner_unit_id=$3
            AND t.revoked_at IS NULL AND t.person_id=$4
            AND p.environment=t.environment AND p.id=t.person_id AND p.revoked_at IS NULL`,
        [ctx.environment, ctx.tokenId, ctx.partnerUnitId, personId, phone],
      );
      return result.rowCount === 1;
    },

    changePassword(ctx: PartnerContext, personId: string, currentPassword: string, newPassword: string) {
      return changePersonPassword(ctx.environment, personId, currentPassword, newPassword, db);
    },
  };
}
