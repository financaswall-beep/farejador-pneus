import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

const app = Fastify(), password = 'senha-ficticia-teste', inbox = 'operacao/perfil/convites';
let db: IntegrationDb, a: PartnerFixture, b: PartnerFixture, c: PartnerFixture, d: PartnerFixture;
let q: typeof import('../../src/parceiro/queries.js'), owner: string;
const path = (id: string) => 'funcionarios/' + id + '/convites';
const call = (token: string, suffix: string, method: 'GET'|'POST'|'DELETE' = 'GET',
              payload?: Record<string, unknown>, unit = a) =>
  app.inject({ method, url: '/parceiro/' + unit.slug + '/api/' + suffix, payload,
    headers: { authorization: 'Bearer ' + token } });
const invite = (id: string, target = b, changes: Record<string, unknown> = {}) =>
  call(owner,path(id),'POST',{slug:target.slug,job_role:'vendedor',permissions:['vendas'],...changes});
const answer = (token: string,id: string,accept = true) => call(token,inbox + '/' + id + '/responder','POST',{accept});

async function employee() {
  const username = randomUUID();
  const { id } = await q.createPartnerFuncionario(a.ctx,'Pessoa',username,password,undefined,db.pool,'vendedor');
  await q.upsertPartnerTokenPermissions(a.ctx,id,{ vendas:true, financeiro:true, faturamento:true },db.pool);
  return { username,id,token:(await q.mintPartnerSession('test',id))!.session_token };
}

beforeAll(async () => {
  db = await startPostgres();
  Object.assign(process.env,{
    NODE_ENV:'test',FAREJADOR_ENV:'test',OPERACAO_LOJA_PORTAL:'true',DATABASE_SSL:'false',
    DATABASE_URL:db.connectionString,PARTNER_DATABASE_URL:buildRestrictedConnectionString(db.connectionString),
    CHATWOOT_HMAC_SECRET:'test-secret',ADMIN_AUTH_TOKEN:'test-token',
  });
  q = await import('../../src/parceiro/queries.js');
  await (await import('../../src/parceiro/route.js')).registerParceiroRoute(app);
  [a,b,c,d] = await Promise.all(['aa11','bb22','cc33','dd44'].map(slugSuffix =>
    createPartnerFixture(db.pool,{slugSuffix})));
  await db.pool.query("UPDATE network.partner_units SET partner_id=$1 WHERE environment='test' AND id IN ($2,$3)",
    [a.partnerId,b.partnerUnitId,c.partnerUnitId]);
  owner = (await q.setOwnPartnerCredentials(a.ctx,'dono.teste',password,true)).session_token;
  // O dono também opera D, de outra empresa. D nunca pode participar destes convites.
  await db.pool.query(`UPDATE network.partner_access_tokens dst SET person_id=src.person_id,
      login_username=src.login_username,raw_access_consumed_at=now()
    FROM network.partner_access_tokens src WHERE src.id=$1 AND dst.id IN ($2,$3,$4)`,
    [a.tokenId,b.tokenId,c.tokenId,d.tokenId]);
},240000);
afterAll(async () => {
  await app.close();
  if (!db) return;
  await (await import('../../src/parceiro/db.js')).partnerPool.end();
  await (await import('../../src/persistence/db.js')).pool.end();
  await stopPostgres(db);
});

it('exige o aceite da pessoa, não replica senha, permissões, salário ou comissão, e mantém a mesma conta em três lojas', async () => {
  const { id,token,username } = await employee();
  const choices = await call(owner,path(id));
  expect(choices.statusCode,choices.body).toBe(200);
  expect(choices.json().units.map((u: any) => u.slug).sort()).toEqual([b.slug,c.slug].sort());
  const sent = await invite(id);
  expect(sent.statusCode,sent.body).toBe(201);
  const requestId = sent.json().id;
  expect((await invite(id)).statusCode).toBe(409);
  expect(await q.authenticatePartnerLogin('test',b.slug,username,password)).toBeNull();
  const list = await call(token,inbox);
  expect(list.json()).toEqual({ invitations:[{ id:requestId,slug:b.slug,name:expect.any(String),
    job_role:'vendedor',permissions:['vendas'],expires_at:expect.any(String) }] });
  expect(list.headers['cache-control']).toContain('no-store');
  expect((await call(owner,path(id))).json().units.map((u: any) => u.slug)).toEqual([c.slug]);
  const replies = await Promise.all([answer(token,requestId),answer(token,requestId)]);
  expect(replies.map(r => r.statusCode).sort()).toEqual([200,404]);
  expect((await call(token,inbox)).json().invitations).toEqual([]);
  expect((await invite(id)).statusCode).toBe(404);
  const next = await invite(id,c,{job_role:'estoque',permissions:['estoque']});
  expect(next.statusCode,next.body).toBe(201);
  expect((await answer(token,next.json().id)).json()).toEqual({ok:true,accepted:true});
  const { rows } = await db.pool.query(`
    SELECT dst.id,dst.partner_unit_id,dst.job_role,dst.role,dst.login_password_hash,
           dst.raw_access_consumed_at IS NOT NULL as raw_blocked,
           p.allow_vendas,p.allow_minhas_vendas,p.allow_estoque,p.allow_pedidos,p.allow_financeiro,p.allow_faturamento,
           p.allow_atribuir_vendas,p.allow_comissoes_equipe,p.allow_colaboradores,p.allow_batepapo,
           p.allow_negociar_preco,p.allow_cancelar_vendas,p.allow_ver_margem,
           NOT EXISTS(SELECT FROM network.partner_collaborator_compensation s WHERE s.token_id=dst.id) as no_salary,
           NOT EXISTS(SELECT FROM network.partner_token_commission r WHERE r.token_id=dst.id) as no_commission
      FROM network.partner_access_tokens src
      JOIN network.partner_access_tokens dst ON dst.person_id=src.person_id AND dst.id<>src.id
      JOIN network.partner_token_permissions p ON p.token_id=dst.id
     WHERE src.id=$1 AND dst.environment='test'`,[id]);
  expect(rows).toHaveLength(2);
  for (const record of rows) {
    expect(record).toMatchObject({ role:'funcionario',login_password_hash:null,raw_blocked:true,
      allow_pedidos:false,allow_minhas_vendas:false,allow_financeiro:false,allow_faturamento:false,
      allow_atribuir_vendas:false,allow_comissoes_equipe:false,allow_colaboradores:false,allow_batepapo:false,
      allow_negociar_preco:false,allow_cancelar_vendas:false,allow_ver_margem:false,
      no_salary:true,no_commission:true });
    const sales = record.partner_unit_id === b.partnerUnitId;
    expect(record).toMatchObject({ job_role:sales?'vendedor':'estoque',allow_vendas:sales,allow_estoque:!sales });
  }
  expect(await q.authenticatePartnerLogin('test',b.slug,username,password)).toBeTruthy();
  expect(await q.authenticatePartnerLogin('test',c.slug,username,password)).toBeTruthy();
  await expect(q.resetPartnerFuncionarioPassword(a.ctx,id,'troca-nao-autorizada')).rejects.toMatchObject({
    code:'personal_password_required',
  });
  expect((await call(token,'me')).statusCode).toBe(200);
});

it('exige sessão pessoal e autorização nas duas lojas, recusa outra empresa, dados inesperados ou permissões implícitas', async () => {
  const { id,token } = await employee();
  expect((await invite(id,d)).statusCode).toBe(404);
  expect((await invite(id,a)).statusCode).toBe(404);
  expect((await invite(a.tokenId)).statusCode).toBe(404);
  expect((await call(token,path(id))).statusCode).toBe(403);
  expect((await call(owner,inbox)).statusCode).toBe(403);
  const rawOwner = await createPartnerFixture(db.pool);
  expect((await call(rawOwner.tokenPlain,path(id),'GET',undefined,rawOwner)).statusCode).toBe(403);
  for (const permissions of [[],['owner'],['batepapo'],['resumo'],['atribuir_vendas'],['vendas','vendas'],
    ['negociar_preco'],['cancelar_vendas'],['ver_margem','faturamento'],['ver_margem','resumo']]) {
    expect((await invite(id,b,{permissions})).statusCode).toBe(400);
  }
  expect((await invite(id,b,{password:'dados-indevidos'})).statusCode).toBe(400);
  expect((await invite(id,b,{job_role:'owner'})).statusCode).toBe(400);
  const other = await employee();
  const pending = await invite(id);
  expect((await answer(other.token,pending.json().id)).statusCode).toBe(404);
  expect((await answer(owner,pending.json().id)).statusCode).toBe(403);
  expect((await call(owner,path(other.id)+'/'+pending.json().id,'DELETE')).statusCode).toBe(404);
  expect((await call(other.token,inbox)).json().invitations).toEqual([]);
});

it('aplica as ações do convite aceito só na nova unidade, sem permissões implícitas do cargo', async () => {
  const { id,token,username } = await employee();
  const permissions = ['vendas','negociar_preco','resumo','faturamento','ver_margem'];
  const pending = await invite(id,b,{job_role:'gerente',permissions});
  expect(pending.statusCode,pending.body).toBe(201);
  expect((await call(token,inbox)).json().invitations[0].permissions).toEqual(permissions);
  expect((await answer(token,pending.json().id)).statusCode).toBe(200);
  const login = (await q.authenticatePartnerLogin('test',b.slug,username,password))!;
  expect((await call(login.session_token,'me','GET',undefined,b)).json().permissions).toMatchObject({
    negociar_preco:true,cancelar_vendas:false,ver_margem:true,financeiro:false,
  });
  expect((await call(token,'me')).json().permissions).toMatchObject({
    negociar_preco:false,cancelar_vendas:false,ver_margem:false,financeiro:true,
  });
});

it('trata recusa, expiração, cancelamento e suspensão antes do aceite sem criar nenhum vínculo', async () => {
  const { id,token,username } = await employee();
  let pending = await invite(id);
  expect((await answer(token,pending.json().id,false)).json()).toEqual({ok:true,accepted:false});
  expect((await answer(token,pending.json().id)).statusCode).toBe(404);
  pending = await invite(id);
  expect((await call(owner,path(id)+'/'+pending.json().id,'DELETE')).statusCode).toBe(200);
  expect((await answer(token,pending.json().id)).statusCode).toBe(404);
  pending = await invite(id);
  await db.pool.query(`UPDATE network.partner_staff_invitations
    SET created_at=now()-interval '3 days',expires_at=now()-interval '1 day' WHERE id=$1`,[pending.json().id]);
  expect((await answer(token,pending.json().id)).statusCode).toBe(404);
  pending = await invite(id);
  expect(pending.statusCode).toBe(201);
  await q.setStaffAccessSuspension(a.ctx,id,true);
  expect((await answer(token,pending.json().id)).statusCode).toBe(401);
  await q.setStaffAccessSuspension(a.ctx,id,false);
  const renewed = (await q.mintPartnerSession('test',id))!.session_token;
  expect((await answer(renewed,pending.json().id)).statusCode).toBe(404);
  expect(await q.authenticatePartnerLogin('test',b.slug,username,password)).toBeNull();
});

it('preserva a senha pessoal na troca e na recuperação, inclusive quando só resta a unidade convidada', async () => {
  const { issuePersonRecoveryCode,recoverPersonPassword } = await import('../../src/parceiro/person-password.js');
  const { id,token,username } = await employee();
  const sent = await invite(id,b,{job_role:'gerente',permissions:['pedidos']});
  expect(sent.statusCode,sent.body).toBe(201);
  expect((await answer(token,sent.json().id)).statusCode).toBe(200);
  const login = (await q.authenticatePartnerLogin('test',b.slug,username,password))!;
  const { rows:[link] } = await db.pool.query(`SELECT id FROM network.partner_access_tokens
    WHERE environment='test' AND partner_unit_id=$1 AND login_username=$2`,[b.partnerUnitId,username]);
  const changedPassword = 'senha-nova-ficticia';
  const restoredPassword = 'senha-restaurada-ficticia';
  const change = await call(login.session_token,'operacao/perfil/senha','POST',
    { current_password:password, new_password:changedPassword },b);
  expect(change.statusCode,change.body).toBe(200);
  expect((await call(token,'me')).statusCode).toBe(401);
  expect((await call(login.session_token,'me','GET',undefined,b)).statusCode).toBe(401);
  const backup = await issuePersonRecoveryCode('test',username,changedPassword,db.pool);
  expect(backup).toBeTruthy();
  const fresh = (await q.authenticatePartnerLogin('test',a.slug,username,changedPassword))!;
  expect(await recoverPersonPassword('test',username,backup!.code,restoredPassword,db.pool)).toBe('changed');
  expect((await call(fresh.session_token,'me')).statusCode).toBe(401);
  expect(await q.authenticatePartnerLogin('test',a.slug,username,restoredPassword)).toBeTruthy();
  const last = (await q.authenticatePartnerLogin('test',b.slug,username,restoredPassword))!;
  expect(await q.revokePartnerFuncionario(a.ctx,id)).toEqual({revoked:true});
  const attempt = await call(last.session_token,'set-credentials','POST',{username,password},b);
  expect(attempt.statusCode).toBe(409);
  expect(attempt.json().error).toBe('personal_password_required');
  await expect(q.resetPartnerFuncionarioPassword(b.ctx,link.id,password)).rejects.toMatchObject({
    code:'personal_password_required',
  });
  expect((await db.pool.query('SELECT login_password_hash FROM network.partner_access_tokens WHERE id=$1',
    [link.id])).rows[0].login_password_hash).toBeNull();
  expect(await q.authenticatePartnerLogin('test',b.slug,username,restoredPassword)).toBeTruthy();
});

it('revalida a empresa e os dois vínculos do dono mesmo depois do envio', async () => {
  const { id,token } = await employee();
  const invitation = await invite(id);
  const cancelOwner = async (unit: PartnerFixture) => {
    await db.pool.query("UPDATE network.partner_access_tokens SET revoked_at=now() WHERE id=$1",[unit.tokenId]);
  };
  await db.pool.query("UPDATE network.partner_units SET partner_id=$1 WHERE id=$2",[d.partnerId,b.partnerUnitId]);
  expect((await answer(token,invitation.json().id)).statusCode).toBe(404);
  await db.pool.query("UPDATE network.partner_units SET partner_id=$1 WHERE id=$2",[a.partnerId,b.partnerUnitId]);
  await cancelOwner(b);
  expect((await answer(token,invitation.json().id)).statusCode).toBe(404);
  expect((await invite(id,b)).statusCode).toBe(404);
  const invitationC = await invite(id,c);
  expect(invitationC.statusCode).toBe(201);
  await cancelOwner(a);
  expect((await answer(token,invitationC.json().id)).statusCode).toBe(404);
});
