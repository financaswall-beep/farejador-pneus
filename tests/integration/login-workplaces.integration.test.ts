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
    // A entrada sem histórico escolhe a loja por nome. Os nomes das duas unidades precisam ser estáveis.
    first = await createPartnerFixture(db.pool, { slugSuffix: 'aaaaaaaa' });
    second = await createPartnerFixture(db.pool, { slugSuffix: 'bbbbbbbb' });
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
    return user.id;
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

  describe('Página única da rede', () => {
    type Channel = 'panel' | 'operation';

    function login(username: string, preferredChannel?: Channel) {
      return post(central, {
        username, password, entry: 'unified', ...(preferredChannel && { preferred_channel: preferredChannel }),
      });
    }

    function choose(ticket: string, workplace_id: string, channel: Channel) {
      return post(central + '/escolher', { ticket, workplace_id, channel });
    }

    const unitRoute = '/admin/api/auth/unidades';
    const firstId = () => 'partner:' + first.slug;
    const secondId = () => 'partner:' + second.slug;
    type Choice = { id: string; channel: Channel; choice: string };
    type Session = ReturnType<typeof sessionOf>;

    function sessionOf(response: Awaited<ReturnType<typeof post>>) {
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toMatchObject({ mode: 'direct', unit_access: expect.stringMatching(/.+/) });
      expect(body).not.toHaveProperty('ticket');
      const current_id = body.scope === 'matrix' ? 'matrix' : 'partner:' + body.slug;
      const headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' };
      if (body.session_token) {
        headers.authorization = 'Bearer ' + body.session_token;
      } else {
        const cookie = String(response.headers['set-cookie'] ?? '').split(';')[0]!;
        expect(cookie).toMatch(/=ms_[a-f0-9]{64}$/);
        headers.cookie = cookie;
      }
      return { headers, current_id, unit_access: body.unit_access as string };
    }

    function requestUnits({ headers, current_id, unit_access }: Session, destination?: Choice) {
      return app.inject({
        method: 'POST', url: destination ? unitRoute + '/trocar' : unitRoute,
        headers, remoteAddress: '192.0.2.' + ip,
        payload: { current_id, unit_access, ...(destination && { workplace_id: destination.id, choice: destination.choice }) },
      });
    }

    async function options(session: Session) {
      const response = await requestUnits(session);
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toContain('no-store');
      expect(response.body).not.toMatch(/"(?:session_token|token_id|person_id|collaborator_id|unit_access)"/);
      return response.json().workplaces as Choice[];
    }

    async function destination(session: Session, id = secondId()) {
      const target = (await options(session)).find(unit => unit.id === id);
      expect(target?.choice).toMatch(/.+/);
      return target!;
    }

    async function twoStores(username: string, channel: Channel = 'panel') {
      await employee(username, { vendas: true });
      const token = await linkSecondUnit(username);
      const session = sessionOf(await login(username, channel));
      expect(session.current_id).toBe(firstId());
      const target = await destination(session);
      return { session, target, token };
    }

    async function matrixSeller(username: string, panelRole: 'admin' | null) {
      await employee(username, {});
      await db.pool.query(`
        INSERT INTO network.matriz_collaborators
          (environment,person_id,display_name,job,job_title,work_area,panel_role)
        SELECT environment,id,'Ana','vendedor','Vendedor','sales',$2
          FROM network.partner_people WHERE environment='test' AND username=$1`, [username, panelRole]);
    }

    it('abre o painel direto para quem tem apenas Clientes e não oferece o caixa', async () => {
      const username = 'unico.clientes';
      await employee(username, { clientes: true });
      const response = await login(username, 'operation');
      expect(response.json()).toMatchObject({
        mode: 'direct', channel: 'panel', scope: 'partner', slug: first.slug,
        modules: { clientes: true, vendas: false }, session_token: expect.stringMatching(/^ps_/),
      });
    });

    it('mantém Retiradas como único módulo da Matriz após validar a sessão no app', async () => {
      const username = 'unico.retiradas';
      await employee(username, {});
      const { rows } = await db.pool.query(`
        INSERT INTO network.matriz_collaborators
          (environment,person_id,display_name,job,job_title,work_area,panel_role)
        SELECT environment,id,'Rita','colaborador','Atendente','administrative',NULL
          FROM network.partner_people WHERE environment='test' AND username=$1 RETURNING id`, [username]);
      await db.pool.query(`INSERT INTO network.matriz_collaborator_operation_permissions
        (collaborator_id, environment, allow_vendas, allow_estoque, allow_entregas, allow_retiradas, allow_financeiro)
        VALUES ($1, 'test', false, false, false, true, false)`, [rows[0].id]);
      const response = await login(username);
      const expected = { vendas: false, estoque: false, entregas: false, retiradas: true, financeiro: false };
      expect(response.json()).toMatchObject({ channel: 'operation', scope: 'matrix', modules: expected });
      const { validateCaixaSession } = await import('../../src/admin/caixa/queries.js');
      const session = await validateCaixaSession('test', response.json().session_token, db.pool);
      expect(session?.modules).toEqual(expected);
    });

    it('não transforma uma escolha antiga da Central em login do aplicativo', async () => {
      const username = 'unico.antigo';
      await employee(username, { vendas: true });
      await linkSecondUnit(username);
      const { ticket } = await ticketFor(central, username);
      expect((await choose(ticket, 'partner:' + second.slug, 'operation')).statusCode).toBe(401);
    });

    it('abre somente a Operação para o vendedor da Matriz sem acesso à Central', async () => {
      const username = 'unico.vendedor';
      await matrixSeller(username, null);
      const response = await login(username);
      expect(response.json()).toMatchObject({
        mode: 'direct', channel: 'operation', scope: 'matrix', workplace_id: 'matrix',
        session_token: expect.stringMatching(/^cs_/), modules: { vendas: true, financeiro: false },
      });
      expect(response.headers['set-cookie'] ?? '').not.toContain('ms_');
      expect((await post(central, { username, password })).statusCode).toBe(401);
    });

    it('abre a Matriz sem escolha e separa o cookie da Central da sessão do app', async () => {
      const username = 'unico.admin';
      await matrixSeller(username, 'admin');
      const panel = await login(username);
      expect(panel.json()).toMatchObject({ mode: 'direct', channel: 'panel', scope: 'matrix' });
      expect(panel.json()).not.toHaveProperty('session_token');
      expect(panel.headers['set-cookie']).toMatch(/=ms_[a-f0-9]{64};.*HttpOnly/);
      const operation = await login(username, 'operation');
      expect(operation.json()).toMatchObject({
        mode: 'direct', channel: 'operation', scope: 'matrix', session_token: expect.stringMatching(/^cs_/),
      });
      expect(operation.headers['set-cookie'] ?? '').not.toContain('ms_');
    });

    it.each(['panel', 'operation'] as const)('abre uma loja diretamente no canal %s', async channel => {
      const username = 'unico.loja.' + channel;
      await employee(username, { vendas: true });
      const response = await login(username, channel);
      expect(response.json()).toMatchObject({
        mode: 'direct', channel, scope: 'partner', slug: first.slug,
        session_token: expect.stringMatching(/^ps_/), modules: { vendas: true },
      });
      expect(response.json()).not.toHaveProperty('ticket');
    });

    it('ignora a preferência pelo app quando a operação está desativada', async () => {
      const username = 'unico.desativado';
      await employee(username, { vendas: true });
      await matrixSeller('unico.sem.painel', null);
      const { env } = await import('../../src/shared/config/env.js');
      const enabled = env.OPERACAO_LOJA_PORTAL;
      try {
        env.OPERACAO_LOJA_PORTAL = false;
        expect((await login(username, 'operation')).json()).toMatchObject({
          mode: 'direct', channel: 'panel', scope: 'partner', slug: first.slug,
        });
        expect((await login('unico.sem.painel', 'operation')).statusCode).toBe(401);
      } finally {
        env.OPERACAO_LOJA_PORTAL = enabled;
      }
    });

    it.each(['panel', 'operation'] as const)('troca entre Matriz e parceiro somente com os dois vínculos em %s', async channel => {
      const username = 'unico.misto.' + channel;
      await matrixSeller(username, 'admin');
      await linkSecondUnit(username);
      const original = await login(username, channel);
      expect(original.json()).toMatchObject({ channel, scope: 'matrix' });
      const matrix = sessionOf(original);
      const places = await options(matrix);
      expect(places).toHaveLength(2);
      expect(places).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'matrix', channel }),
        expect.objectContaining({ id: secondId(), channel }),
      ]));
      const store = await requestUnits(matrix, places.find(item => item.id === secondId())!);
      const partner = sessionOf(store);
      expect(partner.current_id).toBe(secondId());
      expect(store.json().session_token).toMatch(/^ps_/);
      expect(store.headers['set-cookie'] ?? '').not.toContain('ms_');
      expect((await requestUnits(matrix)).statusCode).toBe(401);
      const back = await requestUnits(partner, await destination(partner, 'matrix'));
      expect(sessionOf(back).current_id).toBe('matrix');
      expect(back.json()).toMatchObject({ channel, scope: 'matrix' });
      if (channel === 'panel') expect(back.json()).not.toHaveProperty('session_token');
      else expect(back.json().session_token).toMatch(/^cs_/);
      expect((await requestUnits(partner)).statusCode).toBe(401);
    });

    it('prioriza a Central no retorno Dot e preserva a preferência de unidade da conta mista', async () => {
      const username = 'unico.dot';
      await matrixSeller(username, 'admin');
      await linkSecondUnit(username);
      const start = sessionOf(await login(username, 'panel'));
      expect(start.current_id).toBe('matrix');
      expect(sessionOf(await requestUnits(start, await destination(start))).current_id).toBe(secondId());
      const dot = await app.inject({
        method: 'POST', url: central, remoteAddress: '192.0.2.' + ip,
        payload: { username, password, entry: 'unified', preferred_channel: 'panel', matrix_return: true },
      });
      expect(sessionOf(dot).current_id).toBe('matrix');
      expect(dot.json()).toMatchObject({ scope: 'matrix', channel: 'panel' });
      expect(dot.json()).not.toHaveProperty('session_token');
      expect((await login(username, 'operation')).json()).toMatchObject({
        mode: 'direct', scope: 'partner', slug: second.slug, channel: 'operation',
      });
    });

    it('uma solicitação de retorno Dot sem vínculo com a Matriz não concede acesso administrativo', async () => {
      const username = 'unico.dot.loja';
      await employee(username, { vendas: true });
      await linkSecondUnit(username);
      const dot = await app.inject({
        method: 'POST', url: central, remoteAddress: '192.0.2.' + ip,
        payload: { username, password, entry: 'unified', preferred_channel: 'panel', matrix_return: true },
      });
      expect(sessionOf(dot).current_id).toBe(firstId());
      expect(dot.headers['set-cookie'] ?? '').not.toContain('ms_');
    });

    it.each(['panel', 'operation'] as const)('respeita o aparelho na troca mesmo se a origem só libera o painel (%s)', async channel => {
      const username = 'unico.lojas.' + channel;
      await employee(username, { clientes: true });
      await linkSecondUnit(username);
      const initial = await login(username, channel);
      expect(initial.json()).toMatchObject({ slug: first.slug, channel: 'panel', modules: { vendas: false } });
      const current = sessionOf(initial);
      const places = await options(current);
      const partner = { kind: 'partner', role: 'funcionario', name: expect.any(String) };
      expect(places).toHaveLength(2);
      expect(places).toEqual(expect.arrayContaining([
        expect.objectContaining({ ...partner, id: firstId(), channel: 'panel' }),
        expect.objectContaining({ ...partner, id: secondId(), channel, choice: expect.any(String) }),
      ]));
      const target = places.find(item => item.id === secondId())!;
      const changed = await requestUnits(current, target);
      expect(sessionOf(changed).current_id).toBe(secondId());
      expect(changed.json()).toMatchObject({
        mode: 'direct', channel, scope: 'partner', slug: second.slug,
        session_token: expect.stringMatching(/^ps_/), modules: { vendas: true },
      });
      expect(changed.headers['set-cookie'] ?? '').not.toContain('ms_');
      expect((await requestUnits(current, target)).statusCode).toBe(401);
    });

    it('prioriza a primeira loja de que a pessoa é dona antes da primeira loja por nome', async () => {
      const username = 'unico.dono';
      await employee(username, { vendas: true });
      const token = await linkSecondUnit(username);
      await db.pool.query("UPDATE network.partner_access_tokens SET role='owner' WHERE environment='test' AND id=$1", [token]);
      const session = sessionOf(await login(username));
      expect(session.current_id).toBe(secondId());
      expect((await destination(session, firstId())).id).toBe(firstId());
    });

    it('não permite usar uma escolha da loja para abrir a Matriz ou acessar uma terceira unidade', async () => {
      const { session, target } = await twoStores('unico.invalido');
      const other = await createPartnerFixture(db.pool);
      for (const id of ['matrix', 'partner:' + other.slug]) {
        const denied = await requestUnits(session, { ...target, id });
        expect(denied.statusCode).toBe(403);
        expect(denied.headers['set-cookie'] ?? '').not.toContain('ms_');
        expect(denied.json()).not.toHaveProperty('session_token');
      }
      expect((await options(session)).map(item => item.id).sort()).toEqual([firstId(), secondId()]);
    });

    it('separa as autorizações de dois usuários com acesso às mesmas lojas e de sessões antigas', async () => {
      const { session: ana, target } = await twoStores('unico.ana');
      const { session: bia } = await twoStores('unico.bia');
      expect((await requestUnits({ ...bia, unit_access: ana.unit_access })).statusCode).toBe(401);
      expect((await requestUnits(bia, target)).statusCode).toBe(403);
      const { ticket } = await ticketFor(central, 'unico.ana');
      const legacy = await post(central + '/escolher', { ticket, workplace_id: firstId() });
      expect(legacy.statusCode).toBe(200);
      expect(legacy.json()).not.toHaveProperty('unit_access');
      const headers = { ...ana.headers, authorization: 'Bearer ' + legacy.json().session_token };
      expect((await requestUnits({ ...ana, headers })).statusCode).toBe(401);
      const missing = await app.inject({
        method: 'POST', url: unitRoute + '/trocar', headers: ana.headers,
        payload: { current_id: ana.current_id, workplace_id: target.id, choice: target.choice },
      });
      expect(missing.statusCode).toBe(401);
      expect((await options(ana)).map(item => item.id)).toContain(firstId());
    });

    it('exige origem local tanto para listar quanto para trocar com a sessão da Central', async () => {
      const username = 'unico.origem.externa';
      await matrixSeller(username, 'admin');
      await linkSecondUnit(username);
      const session = sessionOf(await login(username));
      const target = await destination(session);
      const cookie = session.headers.cookie!;
      const fallbacks = { cookie, host: 'rede.test' };
      for (const headers of [
        { ...fallbacks, 'sec-fetch-site': 'cross-site' },
        { ...fallbacks, origin: 'http://outra.test' },
        fallbacks,
      ]) {
        expect((await requestUnits({ ...session, headers })).statusCode).toBe(403);
        expect((await requestUnits({ ...session, headers }, target)).statusCode).toBe(403);
      }
      const same = { ...session, headers: { ...fallbacks, origin: 'http://rede.test' } };
      expect(sessionOf(await requestUnits(same, target)).current_id).toBe(secondId());
    });

    it('recusa prova ausente ou alterada, preferência adulterada e opção com assinatura inválida', async () => {
      const { session, target } = await twoStores('unico.prova');
      const alter = (value: string) => value.slice(0, -1) + (value.endsWith('A') ? 'B' : 'A');
      const missing = await app.inject({
        method: 'POST', url: unitRoute, headers: session.headers, payload: { current_id: session.current_id },
      });
      expect(missing.statusCode).toBe(401);
      for (const unit_access of [alter(session.unit_access), session.unit_access.replace('.panel.', '.operation.')]) {
        expect((await requestUnits({ ...session, unit_access })).statusCode).toBe(401);
        expect((await requestUnits({ ...session, unit_access }, target)).statusCode).toBe(401);
      }
      expect((await requestUnits(session, { ...target, choice: alter(target.choice) })).statusCode).toBe(403);
      expect((await requestUnits(session, await destination(session, firstId()))).statusCode).toBe(403);
      expect(sessionOf(await requestUnits(session, target)).current_id).toBe(secondId());
    });

    it('renova a lista depois de dois minutos, mas não reutiliza a prova após doze horas', async () => {
      const { session, target } = await twoStores('unico.prazos');
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now');
      try {
        clock.mockReturnValue(now + 121_000);
        expect((await requestUnits(session, target)).statusCode).toBe(403);
        const fresh = await destination(session);
        expect(fresh.choice).not.toBe(target.choice);
        clock.mockReturnValue(now + 12 * 60 * 60 * 1000 + 1);
        expect((await requestUnits(session)).statusCode).toBe(401);
        expect((await requestUnits(session, fresh)).statusCode).toBe(401);
      } finally {
        clock.mockRestore();
      }
    });

    it('deixa de oferecer a unidade transferida a outra pessoa sem afetar a sessão de origem', async () => {
      const { session, target, token } = await twoStores('unico.cessao');
      await employee('unico.destinatario', { vendas: true });
      const moved = await db.pool.query(`
        UPDATE network.partner_access_tokens a SET person_id=p.id
          FROM network.partner_people p
         WHERE a.environment='test' AND a.id=$1 AND p.environment=a.environment
           AND p.username='unico.destinatario' AND p.revoked_at IS NULL`, [token]);
      expect(moved.rowCount).toBe(1);
      expect((await requestUnits(session, target)).statusCode).toBe(403);
      expect((await options(session)).map(item => item.id)).toEqual([firstId()]);
    });

    it.each(['papel', 'novo vínculo', 'sem permissão', 'canal retirado'])(
      'recusa opção desatualizada sem encerrar a sessão de origem após mudança de %s', async change => {
        const username = 'unico.altera.' + change.split(' ')[0];
        const { session, target, token } = await twoStores(username, 'operation');
        if (change === 'papel') {
          await db.pool.query("UPDATE network.partner_access_tokens SET role='owner' WHERE environment='test' AND id=$1", [token]);
        } else if (change === 'novo vínculo') {
          await db.pool.query("UPDATE network.partner_access_tokens SET revoked_at=now() WHERE environment='test' AND id=$1", [token]);
          expect(await linkSecondUnit(username)).not.toBe(token);
        } else {
          await queries.upsertPartnerTokenPermissions(second.ctx, token, {
            clientes: change === 'canal retirado', vendas: false, minhas_vendas: false,
          }, db.pool);
        }
        expect((await requestUnits(session, target)).statusCode).toBe(403);
        const { authenticatePartnerSession } = await import('../../src/parceiro/auth.js');
        const source = await authenticatePartnerSession(first.slug, session.headers.authorization!.slice(7));
        expect(source?.partnerUnitId).toBe(first.partnerUnitId);
        if (change === 'canal retirado') {
          const fresh = await destination(session);
          expect(fresh.channel).toBe('panel');
          const changed = await requestUnits(session, fresh);
          expect(changed.json()).toMatchObject({ mode: 'direct', channel: 'panel', slug: second.slug, modules: { vendas: false } });
        }
      },
    );

    it.each(['revogada', 'expirada'])('bloqueia listagem e troca com a sessão de origem %s', async state => {
      const { session, target } = await twoStores('unico.origem.' + state);
      const { hashSessionToken } = await import('../../src/parceiro/password.js');
      const hash = hashSessionToken(session.headers.authorization!.slice(7));
      const assignment = state === 'revogada' ? 'revoked_at=now()' : "expires_at=now()-interval '1 minute'";
      const updated = await db.pool.query(`UPDATE network.partner_sessions SET ${assignment}
        WHERE environment='test' AND session_hash=$1`, [hash]);
      expect(updated.rowCount).toBe(1);
      expect((await requestUnits(session)).statusCode).toBe(401);
      expect((await requestUnits(session, target)).statusCode).toBe(401);
    });

    it('executa só uma troca concorrente, audita sem segredos e reabre apenas a última unidade ainda autorizada', async () => {
      const username = 'unico.concorrente';
      const { session, target, token } = await twoStores(username);
      const attempts = await Promise.all([requestUnits(session, target), requestUnits(session, target)]);
      expect(attempts.map(r => r.statusCode).sort()).toEqual([200, 401]);
      const changed = attempts.find(r => r.statusCode === 200)!;
      expect(sessionOf(changed).current_id).toBe(secondId());
      const { authenticatePartnerSession } = await import('../../src/parceiro/auth.js');
      const oldToken = session.headers.authorization!.slice(7);
      expect(await authenticatePartnerSession(first.slug, oldToken)).toBeNull();
      expect((await authenticatePartnerSession(second.slug, changed.json().session_token))?.tokenId).toBe(token);
      const { rows } = await db.pool.query(`
        SELECT e.* FROM audit.events e
          JOIN network.partner_people p ON p.id=e.entity_id AND p.environment::text=e.environment
         WHERE e.environment='test' AND e.event_type='workplace.switched' AND p.username=$1`, [username]);
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows[0].payload_before)).toContain(firstId());
      expect(JSON.stringify(rows[0].payload_after)).toContain(secondId());
      for (const secret of [password, oldToken, target.choice, session.unit_access, changed.json().session_token]) {
        expect(JSON.stringify(rows[0])).not.toContain(secret);
      }
      expect((await login(username, 'operation')).json()).toMatchObject({
        mode: 'direct', slug: second.slug, channel: 'operation',
      });
      await queries.upsertPartnerTokenPermissions(second.ctx, token, { vendas: false, minhas_vendas: false }, db.pool);
      expect((await login(username)).json()).toMatchObject({ mode: 'direct', slug: first.slug, channel: 'panel' });
    });
  });
});
