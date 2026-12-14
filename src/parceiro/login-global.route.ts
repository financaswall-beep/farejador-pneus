// Página comum da rede. Os favoritos continuam válidos e clientes antigos devem reabrir /login.
import { retiredLogin } from './route-login.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';

const publicDir = path.join(process.cwd(), 'parceiro', 'public');

async function sendStatic(reply: FastifyReply, file: string, type: string) {
  const content = await readFile(path.join(publicDir, file));
  return reply.header('Content-Type', type).header('Cache-Control', 'no-store').send(content);
}

export async function registerLoginGlobalRoute(fastify: FastifyInstance): Promise<void> {
  fastify.get('/login', async (_request, reply) => sendStatic(reply, 'login.html', 'text/html; charset=utf-8'));
  fastify.get('/venda-pendente.js', async (_request, reply) => sendStatic(reply, 'venda-pendente.js', 'text/javascript; charset=utf-8'));
  fastify.get('/comissao-equipe.js', async (_request, reply) => sendStatic(reply, 'comissao-equipe.js', 'text/javascript; charset=utf-8'));
  fastify.get('/pedidos-loja.js', async (_request, reply) => sendStatic(reply, 'pedidos-loja.js', 'text/javascript; charset=utf-8'));
  fastify.get('/avisos-loja.js', async (_request, reply) => sendStatic(reply, 'avisos-loja.js', 'text/javascript; charset=utf-8'));
  fastify.get('/clientes-loja.js', async (_request, reply) => sendStatic(reply, 'clientes-loja.js', 'text/javascript; charset=utf-8'));
  fastify.get('/origem-venda.js', async (_request, reply) => sendStatic(reply, 'origem-venda.js', 'text/javascript; charset=utf-8'));
  fastify.get('/contas-loja.js', async (_request, reply) => sendStatic(reply, 'contas-loja.js', 'text/javascript; charset=utf-8'));
  fastify.get('/contrato-equipe.js', async (_request, reply) => sendStatic(reply, 'contrato-equipe.js', 'text/javascript; charset=utf-8'));
  fastify.get('/configuracao-loja.js', async (_request, reply) => sendStatic(reply, 'configuracao-loja.js', 'text/javascript; charset=utf-8'));
  fastify.get('/filiais.js', async (_request, reply) => sendStatic(reply, 'filiais.js', 'text/javascript; charset=utf-8'));
  fastify.get('/convites-unidades.js', async (_request, reply) => sendStatic(reply, 'convites-unidades.js', 'text/javascript; charset=utf-8'));
  fastify.get('/convites-unidades.css', async (_request, reply) => sendStatic(reply, 'convites-unidades.css', 'text/css; charset=utf-8'));
  fastify.get('/login-unidades.js', async (_request, reply) => sendStatic(reply, 'login-unidades.js', 'text/javascript; charset=utf-8'));
  fastify.get('/login-unidades.css', async (_request, reply) => sendStatic(reply, 'login-unidades.css', 'text/css; charset=utf-8'));
  fastify.get('/login.js', async (_request, reply) => sendStatic(reply, 'login.js', 'text/javascript; charset=utf-8'));
  fastify.get('/login.css', async (_request, reply) => sendStatic(reply, 'login.css', 'text/css; charset=utf-8'));
  fastify.get('/assets/login-partner-hero-v1.webp', async (_request, reply) =>
    sendStatic(reply, 'assets/login-partner-hero-v1.webp', 'image/webp'));
  fastify.get('/assets/login-2w-desktop.webp', async (_request, reply) =>
    sendStatic(reply, 'assets/login-2w-desktop.webp', 'image/webp'));

  // Nunca reencaminhar uma senha por redirecionamento HTTP.
  for (const endpoint of ['/api/login', '/api/login/escolher']) {
    fastify.post(endpoint, retiredLogin);
  }
}
