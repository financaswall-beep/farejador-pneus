// Prévia local com dados fictícios; não inicia o Farejador nem consulta bancos.
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { fixturePayload } = require('./prova-parceiro-dados.cjs');
const { pickupPreviewCss } = require('./prova-parceiro-retiradas-dados.cjs');
const root = path.resolve(__dirname, '../painel/public');
const port = Number(process.env.PARTNER_PREVIEW_PORT || 8765);
const extensions = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.html': 'text/html', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg' };
const routes = require('node:fs').readFileSync(path.resolve(__dirname, '../src/admin/caixa/route-static.ts'), 'utf8');
const files = new Map([...routes.matchAll(/text\s*\(\s*'([^']+)'\s*,\s*'([^']+)'/g)].map(match => [match[1], match[2]]));
function previewIdentity(access, partner) {
  const restricted = partner && (access === 'vendas' || access === 'retiradas');
  return {
    display_name: 'João Meier', username: 'joao', role: restricted ? 'funcionario' : 'owner',
    sale_recovery_scope: partner && access !== 'retiradas' ? (restricted ? 'a' : 'b').repeat(64) : undefined,
    store_name: partner ? 'Borracharia Meier' : 'Matriz 2W',
    modules: { vendas: !restricted || access === 'vendas', estoque: !restricted,
      retiradas: !restricted || access === 'retiradas', entregas: !restricted, financeiro: !restricted },
  };
}
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost:' + port);
  const fixture = url.pathname.startsWith('/_preview/');
  try {
    if (url.pathname === '/venda-pendente.js') {
      const script = await readFile(path.resolve(__dirname, '../parceiro/public/venda-pendente.js'));
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }); res.end(script); return;
    }
    if (url.pathname === '/operacao/som-pedido-novo.mp3') {
      const audio = await readFile(path.resolve(__dirname, '../parceiro/public/assets/som-pedido-novo.mp3'));
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(audio); return;
    }
    if (url.pathname === '/_preview-assets/pickup-demo.webp' || /\/operacao\/retiradas\/[^/]+\/itens\/[^/]+\/foto$/.test(url.pathname) || /\/operacao\/entregas\/fotos\/[^/]+$/.test(url.pathname)) {
      const image = await readFile(path.resolve(__dirname, 'fixtures/partner-pickup-demo.webp'));
      res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-store' }); res.end(image); return;
    }
    if (/^\/parceiro\/meier\/api\/operacao\/perfil(?:\/(?:senha|foto))?$/.test(url.pathname)) {
      const access = String(req.headers.authorization || '').split(':')[1];
      return await require('./prova-parceiro-perfil.cjs').profileFixture(req, res, url, previewIdentity(access, true));
    }
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/parceiro/')) {
      let input = {};
      if (req.method !== 'GET') {
        const buffers = []; for await (const chunk of req) buffers.push(chunk);
        if (String(req.headers['content-type']).includes('application/json')) {
          try { input = JSON.parse(Buffer.concat(buffers).toString()); } catch { /* fixture */ }
        }
      }
      let body = fixturePayload(req, url, input) || {};
      if (url.pathname.endsWith('/me')) body = previewIdentity(String(req.headers.authorization || '').split(':')[1], url.pathname.startsWith('/parceiro/'));
      else if (url.pathname.endsWith('/photo-requests')) body = { enabled: true, photo_requests: [] };
      else if (url.pathname.endsWith('/notificacoes')) body = { notifications: [] };
      else if (req.method === 'GET' && (url.pathname.endsWith('/vendas') || url.pathname.endsWith('/minhas-vendas')) && !body.daily_series) body = { summary: {}, sales: [], daily_series: [] };
      else if (url.pathname.endsWith('/photo-stream-ticket')) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'feature_off' })); return; }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body)); return;
    }
    let file = fixture ? 'caixa.html' : files.get(url.pathname);
    if (!file && /^\/operacao\/catalog-brands\/[a-z0-9-]+\.webp$/.test(url.pathname)) file = 'assets/' + url.pathname.slice('/operacao/'.length);
    if (!file && url.pathname.startsWith('/operacao/')) file = url.pathname.slice('/operacao/'.length);
    if (!file) { res.writeHead(404); res.end('Not found'); return; }
    const target = path.resolve(root, file);
    if (!target.startsWith(root + path.sep)) { res.writeHead(403); res.end(); return; }
    let content = await readFile(target);
    if (fixture) {
      const partner = url.pathname === '/_preview/parceiro';
      const scenario = ['avisos','foto','fotos-duas','retirada','retirada-uma','retiradas','entrega','entregas','esperando','fila'].includes(url.searchParams.get('cenario')) ? url.searchParams.get('cenario') : 'vazio';
      // Uma navegação nova reinicia a simulação; F5 preserva vendas e prazos da mesma sessão.
      const access = partner && ['vendas', 'retiradas'].includes(url.searchParams.get('acesso')) ? url.searchParams.get('acesso') : 'dono';
      const identity = previewIdentity(access, partner);
      const prefix = 'preview-only-' + scenario + ':' + access + ':';
      const values = { '2w_caixa_token': prefix + randomUUID(), '2w_caixa_nome': identity.display_name, '2w_caixa_usuario': identity.username,
        '2w_caixa_escopo': partner ? 'partner' : 'matrix', '2w_caixa_unidade_slug': partner ? 'meier' : '',
        '2w_caixa_unidade_nome': identity.store_name, '2w_caixa_papel': identity.role, '2w_caixa_modulos': JSON.stringify(identity.modules) };
      const setup = '<script>const previewSession=' + JSON.stringify(values) + ';'
        + 'const previous=sessionStorage.getItem("2w_caixa_token");'
        + 'if(performance.getEntriesByType("navigation")[0]?.type==="reload" && previous?.startsWith('
        + JSON.stringify(prefix) + ') && sessionStorage.getItem("2w_caixa_escopo")===previewSession["2w_caixa_escopo"])previewSession["2w_caixa_token"]=previous;'
        + 'for(const [key,value] of Object.entries(previewSession))sessionStorage.setItem(key,value);</script>';
      content = content.toString().replace('<head>', '<head>' + setup);
      content = content.replace('</head>', pickupPreviewCss + '</head>');
    }
    res.writeHead(200, { 'Content-Type': extensions[path.extname(target)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(content);
  } catch (error) {
    if (error.statusCode) { res.writeHead(error.statusCode, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: error.message })); return; }
    res.writeHead(404); res.end('Not found');
  }
});
server.listen(port, '127.0.0.1', () => console.log('Prévia: http://127.0.0.1:' + port + '/_preview/parceiro'));
