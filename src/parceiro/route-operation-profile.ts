import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ProfilePhotoStorage, profilePhotoPath } from '../photos/profile-storage.js';
import { registerProfilePhotoRoutes } from '../photos/profile-routes.js';
import { rateLimitClear, rateLimitHit, rateLimitRetryAfterSeconds } from '../shared/rate-limit.js';
import { getPartnerContext, requirePartnerAuth, requireOwner, type PartnerAuthedRequest } from './auth.js';
import type { OperationProfile } from './operation-profile.js';
import { isSessionToken } from './password.js';
import { operationProfile } from './queries.js';
import { bearerFrom } from './request-token.js';

const path = '/parceiro/:slug/api/operacao/perfil';
const mobile = /^(?:1[1-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])9\d{8}$/;
const phoneSchema = z.object({ phone: z.string().regex(mobile).nullable() }).strict();
const passwordSchema = z.object({
  current_password: z.string().min(1).max(200),
  new_password: z.string().min(12).max(200),
}).strict();

interface ProfileRequest extends PartnerAuthedRequest {
  profile?: OperationProfile;
}

export async function requirePersonalSession(request: ProfileRequest, reply: FastifyReply): Promise<void> {
  reply.header('Cache-Control', 'private, no-store');
  const profile = isSessionToken(bearerFrom(request))
    ? await operationProfile.read(getPartnerContext(request))
    : null;
  if (!profile) {
    void reply.code(403).send({ error: 'personal_session_required' });
    return;
  }
  request.profile = profile;
}

export function registerPartnerProfileRoutes(app: FastifyInstance): void {
  const preHandler = [requirePartnerAuth, requirePersonalSession];
  const photos = new ProfilePhotoStorage();
  app.get('/parceiro/:slug/api/funcionarios/:tokenId/foto', {
    preHandler: [requirePartnerAuth, requireOwner],
  }, async (request: PartnerAuthedRequest, reply) => {
    reply.header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff');
    const params = z.object({ tokenId: z.string().uuid() }).safeParse(request.params);
    const ctx = getPartnerContext(request);
    const person = params.success ? await operationProfile.staffPhotoPerson(ctx, params.data.tokenId) : null;
    if (!person) return reply.code(404).send({ error: 'funcionario_not_found' });
    try {
      const bytes = await photos.read(profilePhotoPath(ctx.environment, person));
      return bytes ? reply.type('image/webp').send(bytes) : reply.code(204).send();
    } catch {
      return reply.code(503).send({ error: 'photo_storage_unavailable' });
    }
  });
  app.get(path, { preHandler }, async (request: ProfileRequest) => {
    const { unitName, role } = getPartnerContext(request);
    const { display_name, username, job_role, phone } = request.profile!;
    return { display_name, username, unit_name: unitName, role, job_role, phone };
  });

  app.patch(path, { preHandler }, async (request: ProfileRequest, reply) => {
    const body = phoneSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_phone' });
    const { phone } = body.data;
    const saved = await operationProfile.savePhone(getPartnerContext(request), request.profile!.person_id, phone);
    if (!saved) return reply.code(403).send({ error: 'personal_session_required' });
    return { ok: true, phone };
  });

  app.post(path + '/senha', { preHandler }, async (request: ProfileRequest, reply) => {
    const body = passwordSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_body' });
    const ctx = getPartnerContext(request);
    const personId = request.profile!.person_id;
    const key = 'partner-password:' + ctx.environment + ':' + personId;
    if (rateLimitHit(key, 5, 5 * 60_000)) {
      return reply.code(429).header('Retry-After', rateLimitRetryAfterSeconds(key)).send({ error: 'too_many_attempts' });
    }
    const result = await operationProfile.changePassword(ctx, personId, body.data.current_password, body.data.new_password);
    if (result === 'invalid_current_password') return reply.code(403).send({ error: result });
    if (result === 'same_password') return reply.code(400).send({ error: result });
    if (result === 'account_not_found') return reply.code(404).send({ error: result });
    rateLimitClear(key);
    return { ok: true };
  });

  registerProfilePhotoRoutes(app, path + '/foto', preHandler, (request: ProfileRequest) => ({
    environment: getPartnerContext(request).environment,
    personId: request.profile!.person_id,
  }));
}
