import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { PartnerContext } from './auth.js';
import { PARTNER_JOB_ROLES } from './job-role.js';
import { checkPayrollPayer } from './payroll-payer.js';
import { withTeamTransaction } from './team-transaction.js';

const slug = z.string().min(1).max(100);
export const contractProposal = z.object({
  starts_on:z.string().date().endsWith('-01'), job_role:z.enum(PARTNER_JOB_ROLES),
  payer_slug:slug, unit_slugs:z.array(slug).min(2).max(100), confirm:z.literal(true),
  expected:z.object({ base_salary:z.number().positive(),benefits:z.number().nonnegative(),
    payment_day:z.number().int().min(1).max(28) }).strict(),
}).strict().refine(v => new Set(v.unit_slugs).size===v.unit_slugs.length && v.unit_slugs.includes(v.payer_slug));
type Proposal = z.infer<typeof contractProposal>;
type Session = { ctx: PartnerContext; staffId: string; sessionHash: string };
type Action = { kind:'read' } | { kind:'add'; data:Proposal } |
  { kind:'end'; id:string; ends_on:string } | { kind:'cancel'; id:string };
type Unit = {
  token_id:string; person_id:string; partner_unit_id:string; unit_id:string;
  slug:string; name:string; job_role:string; active:boolean;
  base_salary:number; benefits:number; salary_frequency:string; payment_day:number;
  employment_type:string; payment_method:string;
};

function unavailable(): never { throw new Error('contract_unavailable'); }

// O CPF, o nome, o e-mail e o login não são chaves de associação.
// A mesma pessoa precisa ter vínculo local prévio e o titular precisa ter
// autorização em cada unidade. Na saída, preservamos a consulta do histórico.
async function unitsForOwner(db:PoolClient,{ctx,staffId,sessionHash}:Session,month:string) {
  const { rows } = await db.query<Unit>(`
    SELECT t.id AS token_id,t.person_id,u.id AS partner_unit_id,u.unit_id,
           u.slug,u.display_name AS name,t.job_role,
           (t.revoked_at IS NULL AND t.access_suspended_at IS NULL AND u.status='active'
            AND u.deleted_at IS NULL AND person.revoked_at IS NULL) AS active,
           coalesce(s.base_salary,0)::float8 AS base_salary,
           coalesce((SELECT sum((item->>'amount')::numeric) FROM jsonb_array_elements(s.benefits) item
                     WHERE coalesce((item->>'active')::boolean,true)),0)::numeric(14,2)::float8 AS benefits,
           coalesce(s.payment_day,5) AS payment_day,coalesce(s.salary_frequency,'monthly') AS salary_frequency,
           s.employment_type,s.payment_method
    FROM network.partner_access_tokens src
    JOIN network.partner_people person ON person.environment=src.environment AND person.id=src.person_id
    JOIN network.partner_access_tokens t ON t.environment=src.environment AND t.person_id=src.person_id
       AND t.role='funcionario'
    JOIN network.partner_units u ON u.id=t.partner_unit_id AND u.environment=t.environment AND u.partner_id=$3
    JOIN network.partner_access_tokens actor ON actor.id=$4 AND actor.environment=src.environment
       AND actor.partner_unit_id=$2 AND actor.role='owner' AND actor.revoked_at IS NULL AND actor.access_suspended_at IS NULL
    JOIN network.partner_people holder ON holder.id=actor.person_id AND holder.environment=actor.environment
       AND holder.revoked_at IS NULL
    JOIN network.partner_sessions session ON session.environment=actor.environment AND session.token_id=actor.id
       AND session.session_hash=$6 AND session.revoked_at IS NULL AND session.expires_at>clock_timestamp()
    JOIN LATERAL (
      SELECT 1 FROM network.partner_access_tokens own
       WHERE own.environment=u.environment AND own.partner_unit_id=u.id AND own.role='owner'
         AND own.person_id=actor.person_id AND own.revoked_at IS NULL AND own.access_suspended_at IS NULL
       LIMIT 1 FOR SHARE OF own
    ) allowed ON true
    LEFT JOIN LATERAL (
      SELECT * FROM network.partner_collaborator_compensation cfg
       WHERE cfg.environment=t.environment AND cfg.token_id=t.id AND cfg.partner_unit_id=u.id
         AND cfg.starts_on<($7::date+interval '1 month')::date
       ORDER BY cfg.starts_on DESC LIMIT 1
    ) s ON true
    WHERE src.environment=$1 AND src.partner_unit_id=$2 AND src.role='funcionario' AND src.id=$5
    ORDER BY u.display_name,u.slug,t.id
    FOR SHARE OF src,actor,t,u,session,holder`,
    [ctx.environment,ctx.partnerUnitId,ctx.partnerId,ctx.tokenId,staffId,sessionHash,month]);
  return rows;
}

async function history(db:PoolClient,{ctx,staffId}:Session,units:Unit[],month:string) {
  const { rows } = await db.query<{id:string; status:string}>(`
    SELECT c.id,c.job_role,c.starts_on::text,c.ends_on::text,
      c.base_salary::float8,c.benefits::float8,c.payment_day,
      CASE WHEN c.cancelled_at IS NOT NULL THEN 'cancelled' WHEN c.ends_on<$4::date THEN 'ended'
           WHEN c.starts_on>$4::date THEN 'scheduled' ELSE 'active' END AS status,
      (SELECT u.slug FROM network.partner_staff_contract_members m
         JOIN network.partner_units u ON u.environment=m.environment AND u.id=m.partner_unit_id
        WHERE m.environment=c.environment AND m.contract_id=c.id AND m.token_id=c.payer_token_id) AS payer_slug,
      ARRAY(SELECT u.slug FROM network.partner_staff_contract_members m
         JOIN network.partner_units u ON u.environment=m.environment AND u.id=m.partner_unit_id
        WHERE m.environment=c.environment AND m.contract_id=c.id ORDER BY u.display_name,u.slug) AS unit_slugs,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('month',p.competence_month,
         'base_salary',i.base_salary,'benefits',i.benefits,'commission_amount',i.commission_amount,
         'total_due',i.total_due,'due_date',bill.due_date,'open_amount',bill.open_amount,
         'status',CASE WHEN bill.open_amount=0 THEN 'paid' WHEN bill.paid_amount>0 THEN 'partial' ELSE 'open' END,
         'origins',(SELECT jsonb_agg(jsonb_build_object('slug',u.slug,'name',u.display_name,
             'commission_amount',o.earned_amount+o.adjustment_amount,
             'earned_amount',o.earned_amount,'adjustment_amount',o.adjustment_amount) ORDER BY u.display_name,u.slug)
           FROM finance.partner_staff_commission_periods o
           JOIN network.partner_units u ON u.environment=o.environment AND u.id=o.partner_unit_id
          WHERE o.environment=c.environment AND o.contract_id=c.id AND o.competence_month=p.competence_month)
       ) ORDER BY p.competence_month DESC),'[]'::jsonb)
       FROM finance.partner_staff_commission_periods p
       JOIN finance.partner_payroll_items i ON i.environment=p.environment AND i.commission_period_id=p.id
       JOIN finance.partner_payables_effective bill ON bill.environment=p.environment AND bill.id=p.payable_id
        AND bill.unit_id=p.unit_id
       WHERE p.environment=c.environment AND p.contract_id=c.id AND p.token_id=c.payer_token_id) AS statements
    FROM network.partner_staff_contracts c
    JOIN network.partner_staff_contract_members src ON src.environment=c.environment AND src.contract_id=c.id
    WHERE c.environment=$1 AND c.partner_id=$2 AND src.token_id=$3
      AND NOT EXISTS (SELECT FROM network.partner_staff_contract_members m
        WHERE m.environment=c.environment AND m.contract_id=c.id AND NOT (m.token_id=ANY($5::uuid[])))
    ORDER BY c.starts_on DESC,c.created_at DESC`,[ctx.environment,ctx.partnerId,staffId,month,units.map(u=>u.token_id)]);
  return rows;
}

async function add(db:PoolClient,{ctx,staffId}:Session,data:Proposal,units:Unit[],month:string) {
  const selected = units.filter(u=>u.active && data.unit_slugs.includes(u.slug));
  const payer = selected.find(u=>u.slug===data.payer_slug);
  if (!payer || !selected.some(u=>u.token_id===staffId) || selected.length!==data.unit_slugs.length
    || new Set(selected.map(u=>u.slug)).size!==selected.length) unavailable();
  if (data.starts_on<month) throw new Error('payroll_period_closed');
  if (selected.some(u=>u.base_salary>0 && u.salary_frequency!=='monthly')) throw new Error('contract_weekly');
  if (!payer.base_salary || selected.some(u=>u!==payer && (u.base_salary || u.benefits))) {
    throw new Error('payroll_payer_conflict');
  }
  if (payer.base_salary!==data.expected.base_salary || payer.benefits!==data.expected.benefits
    || payer.payment_day!==data.expected.payment_day) throw new Error('payroll_changed');
  const { rows:[checks] } = await db.query<{closed:boolean; incompatible:boolean}>(`
    SELECT EXISTS (SELECT FROM finance.partner_staff_commission_periods p
        WHERE p.environment=$1 AND p.token_id=ANY($5::uuid[]) AND p.settlement_frequency='monthly'
          AND p.competence_month>=$4::date) AS closed,
      EXISTS (
        SELECT FROM network.partner_access_tokens t
        JOIN network.partner_units u ON u.environment=t.environment AND u.id=t.partner_unit_id
        JOIN network.partner_collaborator_compensation cfg ON cfg.environment=t.environment AND cfg.token_id=t.id
        WHERE t.environment=$1 AND u.partner_id=$2 AND t.person_id=$3 AND t.role='funcionario'
          AND t.revoked_at IS NULL AND (
            (cfg.starts_on>=($4::date+interval '1 month')::date AND t.id=$6)
            OR ((cfg.base_salary>0 OR EXISTS (SELECT FROM jsonb_array_elements(cfg.benefits) b
                  WHERE coalesce((b->>'active')::boolean,true) AND (b->>'amount')::numeric>0))
              AND (t.id<>$6 OR cfg.salary_frequency='weekly')
              AND NOT EXISTS (SELECT FROM network.partner_collaborator_compensation later
                WHERE later.environment=cfg.environment AND later.token_id=t.id
                  AND later.starts_on>cfg.starts_on AND later.starts_on<=$4::date))
          )
      ) AS incompatible`,
    [ctx.environment,ctx.partnerId,payer.person_id,data.starts_on,selected.map(u=>u.token_id),payer.token_id]);
  if (checks!.closed) throw new Error('payroll_period_closed');
  if (checks!.incompatible) throw new Error('payroll_payer_conflict');
  // Mantém a reserva do salário integral do desligado no próprio mês (0312).
  await checkPayrollPayer(db,{...ctx,partnerUnitId:payer.partner_unit_id},payer.token_id);
  const {rows:[record]} = await db.query<{id:string}>(`
    INSERT INTO network.partner_staff_contracts
      (environment,partner_id,person_id,payer_token_id,job_role,starts_on,base_salary,benefits,payment_day,
       employment_type,payment_method,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [ctx.environment,ctx.partnerId,payer.person_id,payer.token_id,data.job_role,data.starts_on,
     payer.base_salary,payer.benefits,payer.payment_day,payer.employment_type,payer.payment_method,ctx.tokenId]);
  await db.query(`INSERT INTO network.partner_staff_contract_members
    (environment,contract_id,token_id,partner_unit_id,unit_id)
    SELECT $1::env_t,$2::uuid,t.token_id,t.partner_unit_id,t.unit_id
    FROM unnest($3::uuid[],$4::uuid[],$5::uuid[]) AS t(token_id,partner_unit_id,unit_id)`,
    [ctx.environment,record!.id,selected.map(u=>u.token_id),selected.map(u=>u.partner_unit_id),selected.map(u=>u.unit_id)]);
  return {ok:true,id:record!.id};
}

export function createStaffContracts(pool:Pool) {
  return (session:Session, action:Action) => withTeamTransaction(pool,async db=>{
    const { ctx,staffId } = session;
    if (ctx.role!=='owner') unavailable();
    if (action.kind!=='read') {
      // Ordem do ciclo automático. A adesão não atravessa um fechamento.
      for (const cycle of ['commission','payroll']) {
        await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['partner-staff-'+cycle+':'+ctx.environment]);
      }
    }
    const {rows:[today]} = await db.query<{month:string}>(
      "SELECT date_trunc('month',now() AT TIME ZONE 'America/Sao_Paulo')::date::text AS month");
    const month = today!.month;
    const date = action.kind==='add'?action.data.starts_on:month;
    const units = await unitsForOwner(db,session,date);
    const source = units.find(u=>u.token_id===staffId);
    if (!source) unavailable();
    if (action.kind==='add') {
      // Relê a remuneração após bloquear os vínculos. Uma edição concorrente
      // deve ser apresentada de novo, sem congelar valores da tela antiga.
      await db.query('SELECT id FROM network.partner_people WHERE environment=$1 AND id=$2 FOR NO KEY UPDATE',
        [ctx.environment,source.person_id]);
      return add(db,session,action.data,await unitsForOwner(db,session,date),month);
    }
    const contracts = await history(db,session,units,month);
    if (action.kind==='read') return {employer:ctx.partnerName,month,contracts,
      units:units.map(({slug,name,job_role,active,base_salary,benefits,payment_day,salary_frequency}) =>
        ({slug,name,job_role,active,base_salary,benefits,payment_day,salary_frequency}))};
    if (!contracts.some(c=>c.id===action.id)) unavailable();
    const ends = action.kind==='end'?action.ends_on:null;
    const changed = await db.query(`UPDATE network.partner_staff_contracts SET ends_on=$4,
      cancelled_at=CASE WHEN $4::date IS NULL THEN now() ELSE NULL END,changed_by=$5,changed_at=now()
      WHERE environment=$1 AND partner_id=$2 AND id=$3 AND cancelled_at IS NULL AND ends_on IS NULL
        AND (($4::date IS NULL AND starts_on>=$6::date) OR
             ($4::date>=greatest(starts_on,$6::date) AND extract(day FROM $4::date+1)=1))`,
      [ctx.environment,ctx.partnerId,action.id,ends,ctx.tokenId,month]);
    if (!changed.rowCount) throw new Error('contract_conflict');
    return {ok:true};
  });
}
