import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { PartnerContext } from './auth.js';
import { PARTNER_JOB_ROLES } from './job-role.js';
import { PARTNER_ACTIONS, PARTNER_SCREENS } from './permissions.js';
import { withTeamTransaction } from './team-transaction.js';

const choices = [...PARTNER_SCREENS, ...PARTNER_ACTIONS, 'atribuir_vendas'] as const;
const jobRole = z.enum(PARTNER_JOB_ROLES);
const grants = z.array(z.enum(choices)).min(1).max(choices.length).refine(keys =>
  new Set(keys).size === keys.length && !keys.includes('batepapo')
  && (!keys.includes('atribuir_vendas') || keys.includes('vendas'))
  && (!keys.includes('negociar_preco') || keys.includes('vendas'))
  && (!keys.includes('cancelar_vendas') || keys.includes('vendas'))
  && (!keys.includes('ver_margem') || keys.includes('resumo'))
  && (!keys.includes('resumo') || keys.includes('faturamento')));
export const invitationSchema = z.object({
  slug: z.string().min(1).max(100), job_role: jobRole, permissions: grants,
}).strict();
type Proposal = z.infer<typeof invitationSchema>;
type Session = { ctx: PartnerContext; sessionHash: string };
type Candidate = {
  slug: string; name: string; partner_id: string; owner_person_id: string;
  target_unit_id: string; target_owner_token_id: string; staff_person_id: string;
  label: string | null; username: string;
};
type Invitation = Proposal & { id: string; name: string; expires_at: Date };

// A única pessoa que pode convidar é proprietária nas duas lojas da mesma empresa.
// O convite só existe no escopo do funcionário da origem. Não há busca de pessoas
// por usuário, e-mail ou CPF. A mesma consulta revalida os vínculos no aceite.
const links = `
  FROM network.partner_access_tokens staff
  JOIN network.partner_people person
    ON person.environment=staff.environment AND person.id=staff.person_id
  JOIN network.partner_units src
    ON src.environment=staff.environment AND src.id=staff.partner_unit_id
  JOIN network.partners company
    ON company.environment=src.environment AND company.id=src.partner_id
  JOIN network.partner_access_tokens a
    ON a.environment=src.environment AND a.partner_unit_id=src.id AND a.role='owner'
  JOIN network.partner_people owner_person
    ON owner_person.environment=a.environment AND owner_person.id=a.person_id
  JOIN network.partner_access_tokens b
    ON b.environment=a.environment AND b.person_id=a.person_id AND b.role='owner'
  JOIN network.partner_units dst
    ON dst.environment=b.environment AND dst.id=b.partner_unit_id
   AND dst.partner_id=src.partner_id AND dst.id<>src.id
  JOIN network.partner_sessions session
    ON session.environment=staff.environment AND session.token_id=COALESCE($4::uuid,$3::uuid)
   AND session.session_hash=$5 AND session.revoked_at IS NULL AND session.expires_at>clock_timestamp()`;
const eligible = `
 WHERE staff.environment=$1 AND staff.partner_unit_id=$2 AND staff.id=$3
   AND ($4::uuid IS NULL OR a.id=$4) AND staff.role='funcionario' AND person.id<>owner_person.id
   AND person.revoked_at IS NULL AND person.password_hash IS NOT NULL
   AND owner_person.revoked_at IS NULL AND owner_person.password_hash IS NOT NULL
   AND staff.revoked_at IS NULL AND staff.access_suspended_at IS NULL
   AND a.revoked_at IS NULL AND a.access_suspended_at IS NULL
   AND b.revoked_at IS NULL AND b.access_suspended_at IS NULL
   AND company.status='active' AND company.deleted_at IS NULL
   AND src.status='active' AND src.deleted_at IS NULL
   AND dst.status='active' AND dst.deleted_at IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM network.partner_access_tokens prior
      WHERE prior.environment=staff.environment AND prior.partner_unit_id=dst.id
        AND prior.person_id=staff.person_id
   )`;
const pending = `
  JOIN network.partner_staff_invitations i
    ON i.environment=staff.environment AND i.partner_id=src.partner_id
   AND i.source_unit_id=src.id AND i.target_unit_id=dst.id
   AND i.staff_token_id=staff.id AND i.staff_person_id=person.id
   AND i.source_owner_token_id=a.id AND i.target_owner_token_id=b.id
   AND i.owner_person_id=owner_person.id AND i.decision IS NULL AND i.expires_at>clock_timestamp()`;
const targetFields = `dst.slug,dst.display_name AS name,src.partner_id,a.person_id AS owner_person_id,
  dst.id AS target_unit_id,b.id AS target_owner_token_id,staff.person_id AS staff_person_id,
  staff.label,person.username`;
const locks = 'FOR SHARE OF staff,a,b,person,owner_person,company,src,dst,session';

function args({ ctx, sessionHash }: Session, staffId: string) {
  return [ctx.environment,ctx.partnerUnitId,staffId,ctx.role === 'owner' ? ctx.tokenId : null,sessionHash];
}

async function grantLink(db: PoolClient, env: string, invite: Candidate & Invitation) {
  const proposal = invitationSchema.parse({
    slug: invite.slug, job_role: invite.job_role, permissions: invite.permissions,
  });
  // Consome a chave aleatória já na criação. A autenticação vem de partner_people,
  // sem copiar o hash da senha ou criar uma nova credencial local.
  const createdBy = 'invitation:' + invite.id;
  const linked = await db.query<{ id: string }>(
    `INSERT INTO network.partner_access_tokens
       (environment,partner_unit_id,token_hash,raw_access_consumed_at,label,created_by,
        role,login_username,person_id,job_role)
     VALUES ($1,$2,network.hash_partner_token($3),now(),$4,$5,'funcionario',$6,$7,$8)
     RETURNING id`,
    [env,invite.target_unit_id,randomBytes(32).toString('hex'),invite.label,createdBy,
     invite.username,invite.staff_person_id,proposal.job_role],
  );
  const token = linked.rows[0]!.id;
  // A 0100 tem defaults permissivos. Especificar TODAS as colunas, inclusive
  // minhas_vendas, para não herdar nenhuma tela que o dono deixou desmarcada.
  const columns = choices.map(key => 'allow_' + key).join(',');
  const values = choices.map(key => `'${key}'=ANY($5::text[])`).join(',');
  await db.query(
    `INSERT INTO network.partner_token_permissions
       (environment,partner_unit_id,token_id,updated_by,${columns})
     VALUES ($1,$2,$3,$4,${values})`,
    [env,invite.target_unit_id,token,createdBy,proposal.permissions],
  );
  await db.query(
    `INSERT INTO audit.events(environment,domain,entity_table,entity_id,event_type,actor_label,payload_after)
     VALUES ($1,'access','network.partner_access_tokens',$2,'staff.invitation_accepted','self',$3)`,
    [env,token,{ invitation_id: invite.id, unit_id: invite.target_unit_id }],
  );
}

export function createStaffInvitations(pool: Pool) {
  async function list(session: Session, staffId: string) {
    const { rows } = await pool.query<Invitation>(
      `SELECT i.id,dst.slug,dst.display_name AS name,i.job_role,i.permissions,i.expires_at
       ${links} ${pending} ${eligible} ORDER BY i.created_at DESC`, args(session,staffId),
    );
    return rows;
  }
  return {
    async options(session: Session, staffId: string) {
      if (session.ctx.role !== 'owner') return null;
      const { rows: units } = await pool.query<{ slug: string; name: string }>(
        `SELECT DISTINCT dst.slug,dst.display_name AS name ${links} ${eligible}
          AND NOT EXISTS (SELECT 1 FROM network.partner_staff_invitations i
             WHERE i.environment=staff.environment AND i.staff_person_id=staff.person_id
               AND i.target_unit_id=dst.id AND i.decision IS NULL AND i.expires_at>clock_timestamp())
          ORDER BY name,dst.slug`, args(session,staffId),
      );
      return { units, invitations: await list(session,staffId) };
    },

    async inbox(session: Session) {
      if (session.ctx.role !== 'funcionario') return null;
      return { invitations: await list(session,session.ctx.tokenId) };
    },

    async send(session: Session, staffId: string, proposal: Proposal) {
      const { ctx } = session;
      if (ctx.role !== 'owner') return null;
      return withTeamTransaction(pool, async db => {
        const { rows: [to] } = await db.query<Candidate>(
          `SELECT ${targetFields} ${links} ${eligible} AND dst.slug=$6 LIMIT 1 ${locks}`,
          [...args(session,staffId),proposal.slug],
        );
        if (!to) return null;
        await db.query(
          `UPDATE network.partner_staff_invitations SET decision='expired',decided_at=clock_timestamp()
            WHERE environment=$1 AND staff_person_id=$2 AND target_unit_id=$3
              AND decision IS NULL AND expires_at<=clock_timestamp()`,
          [ctx.environment,to.staff_person_id,to.target_unit_id],
        );
        const result = await db.query<{ id: string; expires_at: Date }>(
          `INSERT INTO network.partner_staff_invitations
             (environment,partner_id,source_unit_id,target_unit_id,staff_token_id,staff_person_id,
              owner_person_id,source_owner_token_id,target_owner_token_id,job_role,permissions)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (environment,staff_person_id,target_unit_id) WHERE decision IS NULL DO NOTHING
           RETURNING id,expires_at`,
          [ctx.environment,to.partner_id,ctx.partnerUnitId,to.target_unit_id,staffId,to.staff_person_id,
           to.owner_person_id,ctx.tokenId,to.target_owner_token_id,proposal.job_role,proposal.permissions],
        );
        return result.rows[0] ?? 'pending' as const;
      });
    },

    async decide(session: Session, staffId: string, id: string, decision: 'accepted'|'declined'|'cancelled') {
      const { ctx } = session;
      if (decision === 'cancelled' ? ctx.role !== 'owner'
        : ctx.role !== 'funcionario' || ctx.tokenId !== staffId) return false;
      return withTeamTransaction(pool, async db => {
        const { rows: [invite] } = await db.query<Candidate & Invitation>(
          `SELECT ${targetFields},i.id,i.job_role,i.permissions,i.expires_at
           ${links} ${pending} ${eligible} AND i.id=$6 ${locks}`,
          [...args(session,staffId),id],
        );
        if (!invite) return false;
        // Uma única decisão, inclusive se aceite, recusa e cancelamento chegarem juntos.
        const claimed = await db.query(
          `UPDATE network.partner_staff_invitations SET decision=$3,decided_at=clock_timestamp()
            WHERE environment=$1 AND id=$2 AND decision IS NULL AND expires_at>clock_timestamp()`,
          [ctx.environment,id,decision],
        );
        if (!claimed.rowCount) return false;
        if (decision === 'accepted') await grantLink(db,ctx.environment,invite);
        return true;
      });
    },
  };
}
