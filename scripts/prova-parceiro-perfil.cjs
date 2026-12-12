// Apenas para o servidor de prévia local. Todos os dados expiram quando ele termina.
const sharp = require('sharp');
const sessions = new Map();
const mobile = /^(?:1[1-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])9\d{8}$/;

async function profileFixture(req, res, url, identity) {
  function json(status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  }
  const key = req.headers.authorization || '';
  if (!key.startsWith('Bearer preview-only-')) return json(401, { error: 'invalid_session' });
  if (!sessions.has(key)) sessions.set(key, { phone: '21999991234', photo: null });
  const session = sessions.get(key);
  const route = url.pathname.split('/').at(-1);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 2_000_000) return json(413, { error: 'invalid_body' });
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  if (route === 'foto') {
    if (req.method === 'PUT') {
      try {
        session.photo = await sharp(body, { limitInputPixels: 16000000 }).rotate().resize(320, 320).webp().toBuffer();
      } catch { return json(400, { error: 'invalid_body' }); }
    } else if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
    if (!session.photo) { res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-store' });
    return res.end(session.photo);
  }
  if (route === 'perfil' && req.method === 'GET') {
    return json(200, {
      display_name: identity.display_name, username: identity.username, unit_name: identity.store_name,
      role: identity.role, job_role: identity.modules.vendas ? 'vendedor' : 'colaborador', phone: session.phone,
    });
  }
  let input;
  try { input = JSON.parse(body.toString()); } catch { return json(400, { error: 'invalid_body' }); }
  if (route === 'perfil' && req.method === 'PATCH') {
    if (input?.phone !== null && !mobile.test(input?.phone)) return json(400, { error: 'invalid_phone' });
    session.phone = input.phone;
    return json(200, { ok: true, phone: session.phone });
  }
  if (route === 'senha' && req.method === 'POST') {
    if (input?.current_password !== 'senha-da-previa') return json(403, { error: 'invalid_current_password' });
    if (input.new_password === input.current_password) return json(400, { error: 'same_password' });
    if (typeof input.new_password !== 'string' || input.new_password.length < 12 || input.new_password.length > 200) {
      return json(400, { error: 'invalid_body' });
    }
    sessions.delete(key);
    return json(200, { ok: true });
  }
  return json(405, { error: 'method_not_allowed' });
}

module.exports = { profileFixture };
