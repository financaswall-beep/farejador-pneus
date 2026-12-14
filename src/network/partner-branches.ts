import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { PartnerContext } from '../parceiro/auth.js';
import { partnerActor } from '../parceiro/actor.js';
import { withTeamTransaction } from '../parceiro/team-transaction.js';
import { readBranches, type BranchScope } from './partner-branch-read.js';

type Environment = PartnerContext['environment'];
type Owner = { ctx: PartnerContext; sessionHash: string };
type Profile = BranchScope & { username: string; label: string | null };
type Form = { name: string; address: string; city: string; phone: string; idempotency_key: string };
type Review = { decision: 'approved' | 'rejected'; reason?: string };

export class BranchError extends Error {
  constructor(readonly status: number, code: string, readonly blockers?: string[]) { super(code); }
}

async function owner(db: PoolClient, { ctx, sessionHash }: Owner) {
  if (ctx.role !== 'owner') throw new BranchError(403,'branch_forbidden');
  const { rows } = await db.query<Profile>(
    `SELECT pu.partner_id AS company,p.id AS person,p.username,t.label
       FROM network.partner_sessions s
       JOIN network.partner_access_tokens t ON t.id=s.token_id AND t.environment=s.environment
       JOIN network.partner_people p ON p.id=t.person_id AND p.environment=t.environment
       JOIN network.partner_units pu ON pu.id=t.partner_unit_id AND pu.environment=t.environment
       JOIN network.partners c ON c.id=pu.partner_id AND c.environment=pu.environment
      WHERE s.environment=$1 AND s.session_hash=$2 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
        AND t.id=$3 AND pu.id=$4 AND pu.partner_id=$5 AND t.role='owner'
        AND t.revoked_at IS NULL AND t.access_suspended_at IS NULL
        AND p.revoked_at IS NULL AND p.password_hash IS NOT NULL
        AND (p.password_set_at IS NULL OR p.password_set_at<=s.created_at)
        AND pu.status='active' AND pu.deleted_at IS NULL AND c.status='active' AND c.deleted_at IS NULL
      FOR SHARE OF s,t,p,pu,c`,
    [ctx.environment, sessionHash, ctx.tokenId, ctx.partnerUnitId, ctx.partnerId],
  );
  if (!rows[0]) throw new BranchError(403,'branch_forbidden');
  return rows[0];
}

async function audit(db: PoolClient, env: Environment, id: string, actor: string, action: string, unit: string) {
  await db.query(
    `INSERT INTO audit.events(environment,domain,entity_table,entity_id,event_type,actor_label,payload_after)
     VALUES ($1,'network','network.partner_branch_requests',$2,$3,$4,$5)`,
    [env,id,'partner_branch_'+action,actor,{ partner_unit_id:unit }],
  );
}

async function one(db: PoolClient, env: Environment, scope: BranchScope | null, id: string, lock = false) {
  const row = (await readBranches(db,env,scope,id,lock))[0];
  if (!row) throw new BranchError(404,'branch_not_found');
  return row;
}

export function listBranches(pool: Pool, env: Environment, session?: Owner) {
  return withTeamTransaction(pool, async db =>
    readBranches(db,env,session ? await owner(db,session) : null));
}

export function requestBranch(pool: Pool, session: Owner, input: Form) {
  const { ctx } = session;
  const env = ctx.environment;
  return withTeamTransaction(pool, async db => {
    const profile = await owner(db,session);
    const hash = createHash('sha256').update(JSON.stringify(
      [input.name,input.address,input.city,input.phone].map(v => v.toLowerCase().replace(/\s+/g,' ')),
    )).digest('hex');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['branches:'+env+':'+profile.company]);
    const duplicate = await db.query<{ id: string; request_hash: string; same_key: boolean }>(
      `SELECT id,request_hash,idempotency_key=$3 AS same_key
         FROM network.partner_branch_requests WHERE environment=$1 AND partner_id=$2
          AND (idempotency_key=$3 OR request_hash=$4) ORDER BY same_key DESC LIMIT 1`,
      [env,profile.company,input.idempotency_key,hash],
    );
    const prior = duplicate.rows[0];
    if (prior) {
      if (prior.request_hash !== hash) throw new BranchError(409,'idempotency_conflict');
      if (!prior.same_key) throw new BranchError(409,'branch_already_exists');
      return { row:await one(db,env,profile,prior.id), replayed:true };
    }
    const slug = 'filial-' + randomUUID().replaceAll('-','');
    const unit = await db.query<{ id:string }>(
      `INSERT INTO core.units(environment,slug,name,address,phone,is_active)
       VALUES ($1,$2,$3,$4,$5,true) RETURNING id`,
      [env,slug,input.name,input.address,input.phone],
    );
    const link = await db.query<{ id:string }>(
      `INSERT INTO network.partner_units(environment,partner_id,unit_id,slug,display_name,address,address_city,
          phone,status,service_mode,accepts_network_orders,modern_panel_enabled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active','pickup',false,true) RETURNING id`,
      [env,profile.company,unit.rows[0]!.id,slug,input.name,input.address,input.city,input.phone],
    );
    const target = link.rows[0]!.id;
    const request = await db.query<{ id:string }>(
      `INSERT INTO network.partner_branch_requests
         (environment,partner_id,source_unit_id,partner_unit_id,idempotency_key,request_hash)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [env,profile.company,ctx.partnerUnitId,target,input.idempotency_key,hash],
    );
    const id = request.rows[0]!.id;
    // Somente o vínculo do proprietário autenticado, sem duplicar senha, credencial de entrada ou empresa.
    await db.query(
      `INSERT INTO network.partner_access_tokens(environment,partner_unit_id,token_hash,raw_access_consumed_at,
          role,person_id,login_username,label,created_by)
       VALUES ($1,$2,network.hash_partner_token($3),now(),'owner',$4,$5,$6,$7)`,
      [env,target,randomBytes(32).toString('hex'),profile.person,profile.username,profile.label,'branch:'+id],
    );
    await audit(db,env,id,partnerActor(ctx),'requested',target);
    return { row:await one(db,env,profile,id), replayed:false };
  });
}

export function resubmitBranch(pool: Pool, session: Owner, id: string) {
  const env = session.ctx.environment;
  return withTeamTransaction(pool, async db => {
    const profile = await owner(db,session);
    const row = await one(db,env,profile,id,true);
    if (row.status !== 'rejected') throw new BranchError(409,'branch_not_rejected');
    await db.query(
      "UPDATE network.partner_branch_requests SET status='pending',reviewed_at=NULL,reason=NULL WHERE environment=$1 AND id=$2",
      [env,id],
    );
    await audit(db,env,id,partnerActor(session.ctx),'resubmitted',row.partner_unit_id);
    return one(db,env,profile,id);
  });
}

export function reviewBranch(pool: Pool, env: Environment, id: string, review: Review, actor: string) {
  return withTeamTransaction(pool, async db => {
    const row = await one(db,env,null,id,true);
    if (row.status !== 'pending') throw new BranchError(409,'branch_already_reviewed');
    if (review.decision === 'approved' && row.blockers.length) {
      throw new BranchError(409,'branch_not_ready',row.blockers);
    }
    await db.query(
      `UPDATE network.partner_branch_requests SET status=$3,reason=$4,reviewed_at=clock_timestamp()
        WHERE environment=$1 AND id=$2`,
      [env,id,review.decision,review.decision === 'rejected' ? review.reason : null],
    );
    // As duas mudanças e a auditoria são atômicas. Nenhum pedido ou estoque é criado aqui.
    if (review.decision === 'approved') {
      await db.query(
        `UPDATE network.partner_units SET accepts_network_orders=true WHERE environment=$1 AND id=$2`,
        [env,row.partner_unit_id],
      );
    }
    await audit(db,env,id,actor,review.decision,row.partner_unit_id);
    return one(db,env,null,id);
  });
}
