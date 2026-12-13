import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

describe('Entrada por pessoa e escolha de unidade', () => {
  const app = Fastify();
  const portal = '/api/login';
  const central = '/admin/api/auth/login';
  const caixa = '/api/caixa/login';
  const routes = [portal, central, caixa];
  const password = 'senha-teste-2026';
  let db: IntegrationDb;
  let first: PartnerFixture;
  let second: PartnerFixture;
  let queries: typeof import('../../src/parceiro/queries.js');
  let ip = 0;

  beforeAll(async () => {
    db = await startPostgres();
    Object.assign(process.env, {
      NODE_ENV: 'test', FAREJADOR_ENV: 'test', OPERACAO_LOJA_PORTAL: 'true',
      DATABASE_URL: db.connectionString, PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString),
      DATABASE_SSL: 'false', CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'test-admin-token',
    });
    vi.resetModules();
    queries = await import('../../src/parceiro/queries.js');
    first = await createPartnerFixture(db.pool);
    second = await createPartnerFixture(db.pool);
    const { registerLoginGlobalRoute } = await import('../../src/parceiro/login-global.route.js');
    const { registerAdminLoginRoute } = await import('../../src/admin/login.route.js');
    const { registerCaixaOperationLoginRoutes } = await import('../../src/admin/caixa/route-operation-login.js');
    await registerLoginGlobalRoute(app);
    await registerAdminLoginRoute(app);
    registerCaixaOperationLoginRoutes(app, async () => {});
    await app.ready();
  }, 240_000);

  beforeEach(() => { ip++; });

  afterAll(async () => {
    await app.close();
    if (!db) return;
    const { partnerPool } = await import('../../src/parceiro/db.js');
    const { pool } = await import('../../src/persistence/db.js');
    await Promise.all([partnerPool.end(), pool.end()]);
    await stopPostgres(db);
  });

  function post(url: string, payload: Record<string, string>) {
    return app.inject({ method: 'POST', url, payload, remoteAddress: '192.0.2.' + ip });
  }

  async function employee(username: string, permissions: { clientes?: boolean; pedidos?: boolean; vendas?: boolean }) {
    const user = await queries.createPartnerFuncionario(first.ctx, 'Ana', username, password, undefined, db.pool);
    await queries.upsertPartnerTokenPermissions(first.ctx, user.id, permissions, db.pool);
  }

  async function linkSecondUnit(username: string) {
    const { rows } = await db.pool.query<{ id: string }>(`
      INSERT INTO network.partner_access_tokens
        (environment, partner_unit_id, token_hash, label, created_by, role, person_id,
         login_username, login_password_hash, login_password_set_at)
      SELECT environment,$1,$2,label,created_by,role,person_id,login_username,login_password_hash,login_password_set_at
        FROM network.partner_access_tokens
       WHERE environment='test' AND partner_unit_id=$3 AND login_username=$4 RETURNING id`,
      [second.partnerUnitId, randomBytes(32).toString('hex'), first.partnerUnitId, username]);
    const id = rows[0]!.id;
    await queries.upsertPartnerTokenPermissions(second.ctx, id, { vendas: true }, db.pool);
    return id;
  }

  async function ticketFor(url: string, username: string) {
    const response = await post(url, { username, password });
    expect(response.statusCode, url).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ mode: 'choose', ticket: expect.any(String) });
    expect(body).not.toHaveProperty('session_token');
    expect(url === portal ? body.stores : body.workplaces).toHaveLength(2);
    return { url, ticket: body.ticket as string };
  }

  function chooseSecond({ url, ticket }: { url: string; ticket: string }) {
    return post(url + '/escolher', url === portal
      ? { ticket, slug: second.slug } : { ticket, workplace_id: 'partner:' + second.slug });
  }

  it.each(['clientes', 'pedidos'])('permite só %s no portal e na Central, sem liberar a Operação', async screen => {
    const username = 'web.' + screen;
    await employee(username, { [screen]: true });
    for (const url of [portal, central]) {
      const response = await post(url, { username, password });
      expect(response.statusCode, url).toBe(200);
      expect(response.json()).toMatchObject({ mode: 'direct', slug: first.slug, session_token: expect.stringMatching(/^ps_/) });
      if (url === central) {
        expect(response.json()).toMatchObject({ scope: 'partner', modules: { vendas: false, [screen]: true } });
      }
    }
    const denied = await post(caixa, { username, password });
    expect(denied.statusCode).toBe(401);
    expect(denied.json()).toEqual({ error: 'invalid_credentials' });
  });

  it('nega os três caminhos para um vínculo sem nenhuma tela', async () => {
    const username = 'sem.telas';
    await employee(username, {});
    for (const url of routes) {
      const denied = await post(url, { username, password });
      expect(denied.statusCode, url).toBe(401);
      expect(denied.json()).toEqual({ error: 'invalid_credentials' });
    }
  });

  it('recalcula os módulos na escolha e consome cada ticket uma única vez', async () => {
    const username = 'troca.perfil';
    await employee(username, { vendas: true });
    const id = await linkSecondUnit(username);
    const tickets = await Promise.all(routes.map(url => ticketFor(url, username)));
    await queries.upsertPartnerTokenPermissions(second.ctx, id, { estoque: true, minhas_vendas: false }, db.pool);
    for (const entry of tickets) {
      const response = await chooseSecond(entry);
      expect(response.statusCode, entry.url).toBe(200);
      expect(response.json()).toMatchObject({ slug: second.slug, session_token: expect.stringMatching(/^ps_/) });
      if (entry.url !== portal) expect(response.json().modules).toMatchObject({ vendas: false, estoque: true });
      expect((await chooseSecond(entry)).statusCode).toBe(401);
    }
  });

  it.each(['retirada', 'substituicao'])('recusa ticket antigo após %s de acesso à segunda loja', async change => {
    const username = 'acesso.' + change;
    await employee(username, { vendas: true });
    const id = await linkSecondUnit(username);
    const tickets = await Promise.all(routes.map(url => ticketFor(url, username)));
    if (change === 'retirada') {
      await queries.upsertPartnerTokenPermissions(second.ctx, id, { vendas: false, minhas_vendas: false }, db.pool);
    } else {
      await db.pool.query("UPDATE network.partner_access_tokens SET revoked_at=now() WHERE environment='test' AND id=$1", [id]);
      // Mesmo usuário e slug, porém o novo vínculo nunca foi oferecido pelo ticket.
      expect(await linkSecondUnit(username)).not.toBe(id);
    }
    for (const entry of tickets) {
      const response = await chooseSecond(entry);
      expect(response.statusCode, entry.url).toBe(401);
      expect(response.json()).toEqual({ error: 'ticket_invalid' });
    }
  });

  it.each(['pessoa', 'unidade', 'papel'])('recusa uma escolha antiga após mudança de %s', async change => {
    const username = 'mudanca.' + change;
    await employee(username, { vendas: true });
    const id = await linkSecondUnit(username);
    const tickets = await Promise.all(routes.map(url => ticketFor(url, username)));
    if (change === 'pessoa') {
      await db.pool.query(`UPDATE network.partner_people SET revoked_at=now()
        WHERE environment='test' AND username=$1`, [username]);
    } else if (change === 'unidade') {
      await db.pool.query(`UPDATE network.partner_units SET deleted_at=now()
        WHERE environment='test' AND id=$1`, [second.ctx.partnerUnitId]);
    } else {
      await db.pool.query(`UPDATE network.partner_access_tokens SET role='owner'
        WHERE environment='test' AND id=$1`, [id]);
    }
    try {
      for (const ticket of tickets) {
        const response = await chooseSecond(ticket);
        expect(response.statusCode, ticket.url).toBe(401);
        expect(response.json()).toEqual({ error: 'ticket_invalid' });
      }
    } finally {
      if (change === 'unidade') {
        await db.pool.query(`UPDATE network.partner_units SET deleted_at=NULL
          WHERE environment='test' AND id=$1`, [second.ctx.partnerUnitId]);
      }
    }
  });

  it('separa a permissão da Central das permissões da Operação da Matriz', async () => {
    const username = 'admin.clientes';
    await employee(username, {});
    const { rows } = await db.pool.query(`
      INSERT INTO network.matriz_collaborators
        (environment,person_id,display_name,job,job_title,work_area,panel_role)
      SELECT environment,id,'Marina','colaborador','Administrativo','administrative','admin'
        FROM network.partner_people WHERE environment='test' AND username=$1 RETURNING id`, [username]);
    const id = rows[0].id;
    await db.pool.query(`INSERT INTO network.matriz_collaborator_operation_permissions
      (collaborator_id,environment,allow_vendas,allow_entregas,allow_financeiro,
       allow_resumo,allow_bot,allow_retiradas,allow_clientes,allow_compras,allow_estoque,
       allow_logistica,allow_rede,allow_marketing,allow_colaboradores,allow_catalogo)
      VALUES ($1,'test',false,false,false,false,false,false,true,false,false,false,false,false,false,false)`, [id]);
    const response = await post(central, { username, password });
    expect(response.json()).toMatchObject({ scope: 'matrix', modules: ['clientes'] });
    expect((await post(caixa, { username, password })).statusCode).toBe(401);
    await db.pool.query(`UPDATE network.matriz_collaborator_operation_permissions SET allow_clientes=false
      WHERE environment='test' AND collaborator_id=$1`, [id]);
    expect((await post(central, { username, password })).statusCode).toBe(401);
  });

  it('mantém o dono no portal da loja e permite escolher a Matriz na Central', async () => {
    const username = 'dono.matriz';
    await queries.setOwnPartnerCredentials(first.ctx, username, password, true);
    await db.pool.query(`
      INSERT INTO network.matriz_collaborators
        (environment,person_id,display_name,job,job_title,work_area,panel_role)
      SELECT environment,person_id,'Gestor','colaborador','Gestor','administrative','admin'
        FROM network.partner_access_tokens WHERE environment='test' AND id=$1`, [first.tokenId]);
    const partner = await post(portal, { username, password });
    expect(partner.json()).toMatchObject({ mode: 'direct', slug: first.slug, session_token: expect.stringMatching(/^ps_/) });
    const { ticket } = await ticketFor(central, username);
    const matrix = await post(central + '/escolher', { ticket, workplace_id: 'matrix' });
    expect(matrix.statusCode).toBe(200);
    expect(matrix.json()).toMatchObject({ mode: 'direct', scope: 'matrix' });
    expect(matrix.json()).not.toHaveProperty('session_token');
    expect(matrix.headers['set-cookie']).toContain('ms_');
  });
});
