// Obra 300 (2026-07-05): fatia da PORTARIA da matriz — estáticos do painel (index/app.js/módulos/css).
// VERBATIM das linhas 377-394 do route.ts pré-obra (corpo de registerPainelRoute).
// Registrada por ./route.js (porta de entrada) na ordem original.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdminAuth } from '../auth.js';
import { env } from '../../shared/config/env.js';
import { logger } from '../../shared/logger.js';
import { sendStatic } from './route-helpers.js';

export async function registerPainelStatic(fastify: FastifyInstance): Promise<void> {
  for (const file of ['purchase-sharing.css','purchase-sharing.js','customer-fields.js','app.clientes.cadastro.js','clientes-cadastro.css']) {
    fastify.get(`/admin/painel/${file}`,async (_request,reply) => sendStatic(reply,file,
      file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8'));
  }
  for(const [file,type] of [['google-contact.css','text/css'],['google-contact.js','text/javascript'],['google-chatwoot.js','text/javascript']]) {
    fastify.get(`/admin/painel/assets/${file}`,async(_request,reply)=>sendStatic(reply.header('Cache-Control','no-store'),file!,`${type}; charset=utf-8`));
  }
  fastify.get('/admin/painel/catalog-photos.css',async(_request,reply)=>sendStatic(reply,'catalog-photos.css','text/css; charset=utf-8'));
  fastify.get('/admin/login', async (request, reply) => {
    const { hasMatrizOwner } = await import('../session.js');
    if (!await hasMatrizOwner()) {
      return sendStatic(reply.header('Cache-Control', 'no-store'), 'login.html', 'text/html; charset=utf-8');
    }
    // Apenas atalhos GET. O retorno do Dot também passa pela lista permitida em /login.
    const target = (request.query as { dot_return?: unknown }).dot_return;
    const dot = typeof target === 'string' && target.length < 6000
      && /^\/admin\/dot\/(?:authorize|connections)(?:\?[^#]*)?$/.test(target);
    return reply.header('Cache-Control', 'no-store')
      .redirect(dot ? '/login?dot_return=' + encodeURIComponent(target) : '/login', 303);
  });
  fastify.get('/admin/login.js', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'no-store'), 'login.js', 'text/javascript; charset=utf-8'));
  fastify.get('/admin/login.css', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'no-store'), 'login.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/login/hero-v1.webp', async (_request, reply) =>
    sendStatic(
      reply.header('Cache-Control', 'public, max-age=31536000, immutable'),
      'assets/login-matriz-hero-v1.webp',
      'image/webp',
    ));
  fastify.get('/admin/painel', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'no-store'), 'index.html', 'text/html; charset=utf-8'));
  fastify.get('/admin/painel/', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'no-store'), 'index.html', 'text/html; charset=utf-8'));
  fastify.get('/admin/painel/app.js', async (_request, reply) => sendStatic(reply, 'app.js', 'text/javascript; charset=utf-8'));
  // Obra 300 (2026-07-05): módulos-fábrica do painel — lista FIXA (sem wildcard; nada de path traversal).
  const painelModulos = [
    'app.compras.viagens.js', 'app.compras.viagens.dialog.js',
    'app.catalogo.photos.js', 'app.partner-retiradas.report.js',
    'app.atacado.requests.js',
    'app.catalogo.atacado.js', 'app.catalogo.stats.js',
    'stock-origin-view.js','stock-group-labels.js','stock-waitlist-view.js','stock-waitlist.js','app.bot.waitlist.js','app.dot-alerts.js',
    'app.marketing.comments.js', 'app.marketing.paid.js', 'app.marketing.google.js', 'app.marketing.google.overview.js', 'app.marketing.google.ads.js', 'app.marketing.google.campaign.js',
    'app.marketing.google.detail.js',
    'app.marketing.google.compare.js',
    'app.marketing.compare.js', 'app.marketing.compare.view.js',
    'app.marketing.organic.js', 'app.marketing.organic.mock.js',
    'app.marketing.organic.summary.js',
    'app.marketing.organic.compare.js', 'app.marketing.organic.compare-charts.js',
    'app.marketing.organic.results.js',
    'app.marketing.organic.networks.js', 'app.marketing.organic.networks.view.js',
    'app.marketing.publisher.js', 'app.marketing.publisher.media.js', 'app.marketing.publisher.view.js',
    'app.marketing.publisher.helpers.js',
    'chat-channel-alerts.js', 'app.bot.channels.js',
    'app.bot.chat.js','caixa-chat.js','caixa-chat-view.js','caixa-chat-channels.js','caixa-chat-media.js','caixa-chat-customer.js',
    'caixa-chat-milly.js','caixa-chat-milly-view.js',
    'app.resumo.js', 'app.resumo.chart.js',
    'app.estoque.lotes.js',
    'app.estoque.transferencias.js',
    'app.estoque.custos.js', 'sale-payment-plan.js', 'app.vendas.lotes.js',
    'app.marketing.geography.js','app.marketing.geography.actions.js','app.marketing.geography.mock.js',
    'app.marketing.creatives.js', 'app.marketing.creatives.chart.js', 'app.marketing.creatives.mock.js',
    'app.relatorios.demanda.js', 'app.relatorios.demanda.view.js', 'app.relatorios.demanda.charts.js', 'app.relatorios.demanda.export.js', 'app.relatorios.demanda.pdf.js',
    'app.relatorios.faltas.js', 'app.relatorios.faltas.view.js', 'app.relatorios.faltas.export.js', 'app.relatorios.faltas.pdf.js',
    'app.relatorios.parceiros.js', 'app.relatorios.parceiros.view.js', 'app.relatorios.parceiros.charts.js', 'app.relatorios.parceiros.export.js', 'app.relatorios.parceiros.pdf.js',
    'app.relatorios.financeiro.js', 'app.relatorios.financeiro.view.js', 'app.relatorios.financeiro.charts.js', 'app.relatorios.financeiro.export.js', 'app.relatorios.financeiro.pdf.js',
    'app.relatorios.logistica.js', 'app.relatorios.logistica.view.js', 'app.relatorios.logistica.export.js', 'app.relatorios.logistica.pdf.js',
    'app.relatorios.estoque.js', 'app.relatorios.estoque.view.js', 'app.relatorios.estoque.export.js', 'app.relatorios.estoque.pdf.js',
    'app.relatorios.pdf.core.js', 'app.relatorios.compras.js', 'app.relatorios.compras.view.js',
    'app.relatorios.compras.export.js', 'app.relatorios.compras.pdf.js',
    'app.relatorios.js', 'app.relatorios.view.js', 'app.relatorios.export.js', 'app.relatorios.pdf.js',
    'app.bot.entrega.js', 'app.bot.entrega.mapa.js', 'app.bot.faltas.js', 'app.bot.milly.js',
    'app.nav.js', 'app.rede.kpis.js', 'app.rede.operacao.js', 'app.rede.canario.js', 'app.unidade.kpis.js', 'app.venda.modal.js', 'app.api.js', 'app.partner-api.js', 'app.partner-resumo.js', 'app.partner-retiradas.js', 'app.partner-estoque.js', 'app.partner-estoque.actions.js', 'app.partner-vendas.js', 'app.partner-vendas.dashboard.js', 'app.partner-compras.js', 'app.partner-compras.receipt.js', 'app.partner-logistica.js', 'app.partner-financeiro.js', 'app.partner-colaboradores.js', 'app.partner-colaboradores.finance.js', 'app.partner-colaboradores.permissions.js', 'app.partner-catalogo.js', 'app.municipios.js',
    'business-time.js', 'app.format.js', 'app.varejo.js', 'app.vendas.marcas.js', 'app.vendas.historico.js', 'app.comissoes.js', 'app.atacado.js', 'app.atacado.transfer.js', 'app.compras.js', 'app.compras.lotes.js', 'app.compras.relatorios.js', 'app.compras.fornecedor.js', 'app.compras.precos.js', 'app.compras.reposicao.js', 'app.compras.reposicao.pdf.js', 'app.compras.historico.js', 'app.compras.acoes.js',
    'app.logistica.conciliacao.js', 'app.logistica.historico.js', 'app.logistica.entregas.js', 'app.logistica.operacao.js', 'app.logistica.js', 'app.logistica.resultado.js', 'app.logistica.comprovantes.js',
    'app.logistica.acoes.js', 'app.colaboradores.js', 'app.colaboradores.payroll.js', 'app.colaboradores.gestao.js', 'app.colaboradores.finance.js', 'app.colaboradores.permissions.js', 'app.colaboradores.performance.js', 'app.sino.js', 'app.financeiro.js',
    'app.financeiro.baixas.js',
    'app.financeiro.visao.js', 'app.financeiro.visao.chart.js', 'app.financeiro.retiradas.js', 'app.financeiro.entradas.js',
    'app.financeiro.indicadores.js', 'app.financeiro.despesas.js', 'expense-receipt-viewer.js', // fatia 07-14 do financeiro (fiscal 300)
    'app.galpao.contagem.js', 'app.galpao.grupos.js', 'app.galpao.ajuste.js', 'app.galpao.multibrand.js', 'app.galpao.correcao.js', 'app.galpao.js', 'app.catalogo.ficha.js', 'app.catalogo.referencia.js', 'app.catalogo.descobertas.js', 'app.vehicle-types.js', 'app.catalogo.js', 'app.catalogo.bootstrap.js', 'app.catalogo.compatibilidade.js', 'app.catalogo.carros.js', 'app.catalogo.marca.js', 'app.rede.apply.js', 'app.pedidos.parceiros.js', 'app.core.js',
    'app.charts.rede.js', 'app.charts.saude.js', 'app.charts.unidade.js',
    'mapa-rm-dados.js', 'app.bot.js', 'app.bot.controle.js', 'app.bot.movimento.js', 'app.bot.mapa.js', 'app.clientes.js', 'app.clientes.ficha.js', 'app.clientes.kanban.js', 'app.clientes.leads.js', 'app.clientes.identity.js',
    'app.marketing.js', 'app.marketing.chart.js', 'app.marketing.campaigns.js', 'app.marketing.campaign-detail.js', 'app.marketing.campaign-detail.mock.js', 'app.marketing.ad-detail.js', 'app.marketing.ad-detail.mock.js', 'app.marketing.journeys.js', 'app.marketing.reviews.js', 'app.marketing.integrations.js',
    'catalog-create-utils.js', 'purchase-price-utils.js',
    'app.montagem.js', // fatia 07-14: compositor + lista de fábricas (app.js ficou só o estado)
  ];
  for (const modulo of painelModulos) {
    fastify.get(`/admin/painel/${modulo}`, async (_request, reply) => sendStatic(reply, modulo, 'text/javascript; charset=utf-8'));
  }
  fastify.get('/admin/painel/rede-fallback.js', async (_request, reply) => sendStatic(reply, 'rede-fallback.js', 'text/javascript; charset=utf-8'));
  for (const vendor of [
    'alpine-3.14.9.min.js',
    'chart-4.4.7.umd.min.js',
    'lucide-1.17.0.min.js',
    'publisher-tus-4.3.1.min.js',
  ]) {
    fastify.get(`/admin/painel/vendor/${vendor}`, async (_request, reply) =>
      sendStatic(
        reply.header('Cache-Control', 'public, max-age=31536000, immutable'),
        `vendor/${vendor}`,
        'text/javascript; charset=utf-8',
      ));
  }
  for(const file of ['caixa-chat.css','caixa-chat-customer.css','bot-chat.css','caixa-chat-milly.css','caixa-chat-milly-desktop.css','fornecedor-financeiro.css']) {
    fastify.get(`/admin/painel/${file}`,async(_request,reply)=>sendStatic(reply,file,'text/css; charset=utf-8'));
  }
  fastify.get('/admin/painel/chat-channel-alerts.css', async (_request, reply) => sendStatic(reply, 'chat-channel-alerts.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/compras-lotes.css', async (_request, reply) => sendStatic(reply, 'compras-lotes.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/financeiro-visao.css', async (_request, reply) => sendStatic(reply, 'financeiro-visao.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/vendas-lotes.css', async (_request, reply) => sendStatic(reply, 'vendas-lotes.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/estoque-custos.css', async (_request, reply) => sendStatic(reply, 'estoque-custos.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/estoque-lotes.css', async (_request, reply) => sendStatic(reply, 'estoque-lotes.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/resumo.css', async (_request, reply) => sendStatic(reply, 'resumo.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/logistica-historico.css', async (_request, reply) => sendStatic(reply, 'logistica-historico.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/logistica-entregas.css', async (_request, reply) => sendStatic(reply, 'logistica-entregas.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/logistica-operacao.css', async (_request, reply) => sendStatic(reply, 'logistica-operacao.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/style.css', async (_request, reply) => sendStatic(reply, 'style.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-creatives.css', async (_request, reply) => sendStatic(reply, 'marketing-creatives.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-paid.css', async (_request, reply) => sendStatic(reply, 'marketing-paid.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-compare.css', async (_request, reply) => sendStatic(reply, 'marketing-compare.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-campaign.css', async (_request, reply) => sendStatic(reply, 'marketing-campaign.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-ad-detail.css', async (_request, reply) => sendStatic(reply, 'marketing-ad-detail.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-google-detail.css', async (_request, reply) => sendStatic(reply, 'marketing-google-detail.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-google-compare.css', async (_request, reply) => sendStatic(reply, 'marketing-google-compare.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-ads.css', async (_request, reply) => sendStatic(reply, 'marketing-ads.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-google-ads.css', async (_request, reply) => sendStatic(reply, 'marketing-google-ads.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-geography.css', async (_request, reply) => sendStatic(reply, 'marketing-geography.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/clientes-lead.css', async (_request, reply) => sendStatic(reply, 'clientes-lead.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/bot-entrega.css', async (_request, reply) => sendStatic(reply, 'bot-entrega.css', 'text/css; charset=utf-8'));
  // Fontes locais usadas no conteúdo da subaba de entrega.
  for (const font of ['roboto-latin-v1.woff2', 'roboto-condensed-latin-v1.woff2']) {
    fastify.get('/admin/painel/assets/fonts/' + font, async (_request, reply) =>
      sendStatic(reply.header('Cache-Control', 'public, max-age=31536000, immutable'), 'assets/fonts/' + font, 'font/woff2'));
  }
  fastify.get('/admin/painel/bot-demanda.css', async (_request, reply) => sendStatic(reply, 'bot-demanda.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/stock-waitlist.css', async (_request, reply) => sendStatic(reply, 'stock-waitlist.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/stock-origin.css', async (_request, reply) => sendStatic(reply, 'stock-origin.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/bot-faltas.css', async (_request, reply) => sendStatic(reply, 'bot-faltas.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/relatorios.css', async (_request, reply) => sendStatic(reply, 'relatorios.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/relatorios-compras.css', async (_request, reply) => sendStatic(reply, 'relatorios-compras.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/relatorios-demanda.css', async (_request, reply) => sendStatic(reply, 'relatorios-demanda.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/relatorios-faltas.css', async (_request, reply) => sendStatic(reply, 'relatorios-faltas.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/relatorios-parceiros.css', async (_request, reply) => sendStatic(reply, 'relatorios-parceiros.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/relatorios-financeiro.css', async (_request, reply) => sendStatic(reply, 'relatorios-financeiro.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/relatorios-logistica.css', async (_request, reply) => sendStatic(reply, 'relatorios-logistica.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/relatorios-estoque.css', async (_request, reply) => sendStatic(reply, 'relatorios-estoque.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-organic.css', async (_request, reply) => sendStatic(reply, 'marketing-organic.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-organic-results.css', async (_request, reply) => sendStatic(reply, 'marketing-organic-results.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/marketing-publisher.css', async (_request, reply) => sendStatic(reply, 'marketing-publisher.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/tailwind.css', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), 'tailwind.css', 'text/css; charset=utf-8'));
  fastify.get('/admin/painel/assets/logistica-hero.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), 'assets/logistica-hero.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/logistica-hero-v2.webp', async (_request, reply) =>
    sendStatic(
      reply.header('Cache-Control', 'public, max-age=31536000, immutable'),
      'assets/logistica-hero-v2.webp',
      'image/webp',
    ));
  fastify.get('/admin/painel/assets/bot-hero.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), 'assets/bot-hero.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/compras-hero.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), 'assets/compras-hero.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/financeiro-hero.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), 'assets/financeiro-hero.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/financeiro-fechamento.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), 'assets/financeiro-fechamento.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/estoque-hero-warehouse.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), 'assets/estoque-hero-warehouse.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/estoque-hero.webp', async (request, reply) => {
    const query = request.query as { preview?: string };
    const asset = query.preview === 'warehouse'
      ? 'assets/estoque-hero-warehouse.webp'
      : query.preview === 'tire'
        ? 'assets/tire-dashboard.webp'
        : 'assets/estoque-hero.webp';
    return sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), asset, 'image/webp');
  });
  fastify.get('/admin/painel/assets/colaboradores-hero.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), 'assets/colaboradores-hero.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/colaboradores-hero-v2.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), 'assets/colaboradores-hero-v2.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/clientes-hero.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), 'assets/clientes-hero.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/vendas-hero.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), 'assets/vendas-hero.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/marketing-hero.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), 'assets/marketing-hero.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/catalog-tire.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=31536000, immutable'), 'assets/catalog-tire.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/catalog-tire-car.png', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=31536000, immutable'), 'assets/catalog-tire-car.png', 'image/png'));
  const catalogBrandAssets = new Set([
    'pirelli.webp', 'metzeler.webp', 'michelin.webp', 'bridgestone.webp', 'dunlop.webp', 'levorin.webp',
    'rinaldi.webp', 'maggion.webp', 'technic.webp', 'vipal.webp', 'mitas.webp', 'kenda.webp',
    'ceat.webp', 'ira.webp', 'irc.webp',
    'maxxis.webp', 'hankook.webp', 'toyo.webp', 'xbri.webp', 'yokohama.webp', 'giti.webp',
    'goodyear.webp', 'compasal.webp', 'itaro.webp', 'speedmax.webp', 'westlake.webp',
    'kumho.webp', 'royalblack.webp', 'continental.webp', 'goform.webp',
  ]);
  fastify.get('/admin/painel/assets/catalog-brands/:asset', async (request, reply) => {
    const { asset } = request.params as { asset: string };
    if (!catalogBrandAssets.has(asset)) {
      return reply.code(404).send({ error: 'catalog_brand_asset_not_found' });
    }
    return sendStatic(
      reply.header('Cache-Control', 'public, max-age=31536000, immutable'),
      `assets/catalog-brands/${asset}`,
      'image/webp',
    );
  });
  fastify.get('/admin/painel/assets/rede-hero-v2.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=31536000, immutable'), 'assets/rede-hero-v2.webp', 'image/webp'));
  fastify.get('/admin/painel/assets/rede-hero-visao-v3.webp', async (_request, reply) =>
    sendStatic(reply.header('Cache-Control', 'public, max-age=31536000, immutable'), 'assets/rede-hero-visao-v3.webp', 'image/webp'));
  for (const brand of ['facebook.svg', 'google-ads.svg', 'instagram.svg', 'whatsapp.svg']) {
    fastify.get(`/assets/brands/${brand}`, async (_request, reply) =>
      sendStatic(reply.header('Cache-Control', 'public, max-age=86400'), `assets/brands/${brand}`, 'image/svg+xml'));
  }
  fastify.get('/seja-parceiro-2w.png', async (_request, reply) => sendStatic(reply, 'seja-parceiro-2w.png', 'image/png'));

}
