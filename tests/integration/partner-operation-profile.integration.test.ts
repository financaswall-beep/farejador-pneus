import Fastify, { type FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPartnerFixture, type PartnerFixture } from './helpers/partner-fixtures.js';
import { buildRestrictedConnectionString, startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

describe('Meu perfil na operação do parceiro', () => {
  let db: IntegrationDb;
  let app: FastifyInstance;
  let unit: PartnerFixture;
  let other: PartnerFixture;
  let url: string;
  const initial = 'senha-inicial-teste';
  const headers = (token: string) => ({ authorization: 'Bearer ' + token });
  const photos = new Map<string, Buffer>();

  beforeAll(async () => {
    db = await startPostgres();
    Object.assign(process.env, {
      NODE_ENV: 'test', FAREJADOR_ENV: 'test', OPERACAO_LOJA_PORTAL: 'true', DATABASE_URL: db.connectionString,
      PARTNER_DATABASE_URL: buildRestrictedConnectionString(db.connectionString),
      CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'emergency-token',
    });
    vi.resetModules();
    const { ProfilePhotoStorage } = await import('../../src/photos/profile-storage.js');
    vi.spyOn(ProfilePhotoStorage.prototype, 'read').mockImplementation(async key => photos.get(key) ?? null);
    vi.spyOn(ProfilePhotoStorage.prototype, 'put').mockImplementation(async (key, bytes) => { photos.set(key, bytes); });
    unit = await createPartnerFixture(db.pool);
    other = await createPartnerFixture(db.pool);
    url = '/parceiro/' + unit.slug + '/api/operacao/perfil';
    const { registerParceiroRoute } = await import('../../src/parceiro/route.js');
    app = Fastify();
    await registerParceiroRoute(app);
    const { registerCaixaOperationLoginRoutes } = await import('../../src/admin/caixa/route-operation-login.js');
    registerCaixaOperationLoginRoutes(app, async () => {});
    await app.ready();
  }, 240_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    if (app) await app.close();
    if (!db) return;
    const { partnerPool } = await import('../../src/parceiro/db.js');
    const { pool } = await import('../../src/persistence/db.js');
    await Promise.all([partnerPool.end(), pool.end()]);
    await stopPostgres(db);
  });

  async function login(username: string, password = initial, slug = unit.slug) {
    const response = await app.inject({
      method: 'POST', url: '/parceiro/' + slug + '/api/login', payload: { username, password },
    });
    expect(response.statusCode).toBe(200);
    return response.json<{ session_token: string }>().session_token;
  }

  async function employee(username: string) {
    const { createPartnerFuncionario } = await import('../../src/parceiro/queries.js');
    await createPartnerFuncionario(unit.ctx, 'Ana', username, initial, {
      vendas: true, estoque: false, pedidos: false, clientes: false, entregas: false, retiradas: false,
      batepapo: false, resumo: false, financeiro: false, compras: false, colaboradores: false, catalogo: false,
    }, db.pool, 'vendedor');
    const result = await app.inject({
      url: '/api/caixa/login', method: 'POST', payload: { username, password: initial },
    });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ scope: 'partner', mode: 'direct', slug: unit.slug });
    return result.json<{ session_token: string }>().session_token;
  }

  it('exige sessão pessoal da própria unidade inclusive para a foto', async () => {
    const token = await employee('perfil');
    expect((await app.inject(url)).statusCode).toBe(401);
    expect((await app.inject({ url: url.replace(unit.slug, other.slug), headers: headers(token) })).statusCode).toBe(401);
    for (const suffix of ['', '/foto']) {
      const raw = await app.inject({ url: url + suffix, headers: headers(unit.tokenPlain) });
      expect(raw.statusCode).toBe(403);
      expect(raw.json()).toEqual({ error: 'personal_session_required' });
    }
    const response = await app.inject({ url: url + '?person_id=outro', headers: headers(token) });
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.json()).toEqual({
      display_name: 'Ana', username: 'perfil', role: 'funcionario', job_role: 'vendedor',
      unit_name: unit.ctx.unitName, phone: null,
    });
  });

  it('valida, guarda e apaga o celular pessoal sem editar cargo, usuário ou outra conta', async () => {
    const token = await employee('celular');
    const another = await employee('outra');
    const patch = (payload: object) => app.inject({ url, method: 'PATCH', headers: headers(token), payload });
    const phone = '21987654321';
    for (const payload of [
      { phone: '00987654321' }, { phone: '21812345678' }, { phone: '2191234567' },
      { phone: '2299999abc9' }, { phone, person_id: other.tokenId }, { phone, role: 'owner' }, { phone, username: 'novo' },
    ]) expect((await patch(payload)).statusCode).toBe(400);
    expect((await patch({ phone })).json()).toEqual({ ok: true, phone });
    expect((await app.inject({ url, headers: headers(await login('celular')) })).json().phone).toBe(phone);
    expect((await app.inject({ url, headers: headers(another) })).json().phone).toBeNull();
    expect((await patch({ phone: null })).json()).toEqual({ ok: true, phone: null });
    expect((await app.inject({ url, headers: headers(token) })).json().phone).toBeNull();
  });

  it('normaliza e isola a foto por pessoa autenticada, sem persistir arquivos inválidos', async () => {
    const token = await employee('foto');
    const colleague = await employee('colega');
    const put = (payload: Buffer) => app.inject({
      url: url + '/foto?person_id=' + other.tokenId, method: 'PUT',
      headers: { ...headers(token), 'content-type': 'image/jpeg' }, payload,
    });
    expect((await put(Buffer.from('arquivo inválido'))).statusCode).toBe(415);
    expect(photos.size).toBe(0);
    const input = await sharp({ create: { width: 900, height: 650, channels: 3, background: '#007666' } })
      .jpeg().withMetadata().toBuffer();
    const result = await put(input);
    expect(result.statusCode).toBe(200);
    const metadata = await sharp(result.rawPayload).metadata();
    expect(metadata).toMatchObject({ format: 'webp', width: 512, height: 512 });
    expect(metadata.exif).toBeUndefined();
    const { rows } = await db.pool.query("SELECT id FROM network.partner_people WHERE environment='test' AND username='foto'");
    expect([...photos.keys()]).toEqual(['test/' + rows[0].id + '/profile.webp']);
    const own = await app.inject({ url: url + '/foto', headers: headers(await login('foto')) });
    expect(own.headers['cache-control']).toContain('no-store');
    expect(own.rawPayload).toEqual(result.rawPayload);
    expect((await app.inject({ url: url + '/foto', headers: headers(colleague) })).statusCode).toBe(204);
  });

  it('exige a senha atual, atualiza todos os vínculos pessoais e revoga apenas as sessões dessa pessoa', async () => {
    const token = await employee('senha');
    const otherUser = await employee('vizinha');
    const second = await db.pool.query<{ id: string; person_id: string }>(`INSERT INTO network.partner_access_tokens
        (environment, partner_unit_id, token_hash, label, created_by, role, person_id, login_username, login_password_hash, login_password_set_at)
      SELECT environment,$1,$2,label,created_by,role,person_id,login_username,login_password_hash,login_password_set_at
        FROM network.partner_access_tokens WHERE environment='test' AND login_username='senha' RETURNING id, person_id`,
      [other.partnerUnitId, '9'.repeat(64)]);
    const link = second.rows[0]!;
    const { listOperationWorkplaces } = await import('../../src/admin/caixa/operation-auth.js');
    const workplaces = () => listOperationWorkplaces('test', link.person_id, db.pool);
    // Só o vínculo, sem permissões individuais, não libera a segunda loja na Operação.
    expect((await workplaces()).map(place => place.id)).toEqual(['partner:' + unit.slug]);
    const { upsertPartnerTokenPermissions } = await import('../../src/parceiro/queries.js');
    await upsertPartnerTokenPermissions(other.ctx, link.id, { minhas_vendas: true }, db.pool);
    const secondPlace = (await workplaces()).find(place => place.id === 'partner:' + other.slug);
    expect(secondPlace?.modules).toMatchObject({ minhas_vendas: true, vendas: false, faturamento: false });
    const sessionB = await login('senha', initial, other.slug);
    const choose = await app.inject({
      url: '/api/caixa/login', method: 'POST', payload: { username: 'senha', password: initial },
    });
    expect(choose.json().mode).toBe('choose');
    const { rows } = await db.pool.query("SELECT id FROM network.partner_people WHERE environment='test' AND username='senha'");
    const personId: string = rows[0].id;
    const portal = await import('../../src/parceiro/login-ticket.js');
    const panel = await import('../../src/admin/panel-login-ticket.js');
    const portalTicket = portal.newLoginTicket('test', personId, []);
    const unaffected = portal.newLoginTicket('test', other.tokenId, []);
    const unrelated = portal.newLoginTicket('prod', personId, []);
    const panelTicket = panel.newPanelLoginTicket('test', personId, 'senha', []);
    const change = (current_password: string, new_password: string) => app.inject({
      url: url + '/senha', method: 'POST', headers: headers(token), payload: { current_password, new_password },
    });
    const next = 'nova-senha-teste';
    expect((await change(initial, 'curta')).statusCode).toBe(400);
    expect((await change(initial, initial)).json()).toEqual({ error: 'same_password' });
    expect((await change('errada', next)).json()).toEqual({ error: 'invalid_current_password' });
    expect((await change(initial, next)).json()).toEqual({ ok: true });
    const stale = await app.inject({
      url: '/api/caixa/login/escolher', method: 'POST',
      payload: { ticket: choose.json().ticket, workplace_id: 'partner:' + other.slug },
    });
    expect(stale.statusCode).toBe(401);
    expect(portal.consumeLoginTicket(portalTicket)).toBeNull();
    expect(panel.consumePanelLoginTicket(panelTicket)).toBeNull();
    expect(portal.consumeLoginTicket(unaffected)).not.toBeNull();
    expect(portal.consumeLoginTicket(unrelated)).not.toBeNull();
    expect((await app.inject({ url, headers: headers(token) })).statusCode).toBe(401);
    expect((await app.inject({ url: url.replace(unit.slug, other.slug), headers: headers(sessionB) })).statusCode).toBe(401);
    expect((await app.inject({ url, headers: headers(otherUser) })).statusCode).toBe(200);
    const { authenticatePartnerLogin } = await import('../../src/parceiro/queries.js');
    expect(await authenticatePartnerLogin('test', unit.slug, 'senha', initial)).toBeNull();
    expect(await login('senha', next)).toMatch(/^ps_/);
    expect(await login('senha', next, other.slug)).toMatch(/^ps_/);
  });

  it('limita as tentativas de senha por pessoa mesmo trocando de sessão', async () => {
    const token = await employee('limite');
    const attempt = (session: string) => app.inject({
      method: 'POST', url: url + '/senha', headers: headers(session),
      payload: { current_password: 'errada', new_password: 'senha-nova-teste' },
    });
    for (let i = 0; i < 5; i++) expect((await attempt(token)).statusCode).toBe(403);
    const blocked = await attempt(await login('limite'));
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });
});
