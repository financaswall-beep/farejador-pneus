import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

type FlagGate = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
const publicDir = path.join(process.cwd(), 'painel', 'public');
const partnerAssetsDir = path.join(process.cwd(), 'parceiro', 'public', 'assets');

async function sendStatic(
  reply: FastifyReply,
  file: string,
  type: string,
  cacheControl = 'no-store',
): Promise<FastifyReply> {
  const content = await readFile(path.join(publicDir, file));
  return reply.header('Content-Type', type).header('Cache-Control', cacheControl).send(content);
}

export function registerCaixaStaticRoutes(fastify: FastifyInstance, flagGate: FlagGate): void {
  const text = (url: string, file: string, type: string, cacheControl = 'no-store') =>
    fastify.get(url, { preHandler: flagGate }, async (_request, reply) =>
      sendStatic(reply, file, type, cacheControl));

  text('/operacao', 'caixa.html', 'text/html; charset=utf-8');
  text('/operacao/', 'caixa.html', 'text/html; charset=utf-8');
  text('/operacao/caixa-transition.css', 'caixa-transition.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-transition.js', 'caixa-transition.js', 'text/javascript; charset=utf-8');
  text('/operacao/catalog-photos.css','catalog-photos.css','text/css; charset=utf-8');
  text('/operacao/app.catalogo.photos.js','app.catalogo.photos.js','text/javascript; charset=utf-8');
  text('/operacao/caixa-catalog-photos.js','caixa-catalog-photos.js','text/javascript; charset=utf-8');
  for (const url of ['/caixa', '/caixa/', '/vendas', '/caixa/vendas']) {
    fastify.get(url, { preHandler: flagGate }, async (_request, reply) =>
      reply.header('Cache-Control', 'no-store').redirect('/operacao#vendas'));
  }
  for (const url of ['/entregas', '/entregas/']) {
    fastify.get(url, { preHandler: flagGate }, async (_request, reply) =>
      reply.header('Cache-Control', 'no-store').redirect('/operacao#entregas'));
  }
  text('/operacao/caixa.css', 'caixa.css', 'text/css; charset=utf-8', 'public, max-age=86400');
  text('/operacao/caixa-checkout.css', 'caixa-checkout.css', 'text/css; charset=utf-8');
  for (const file of ['caixa-checkout-metal', 'caixa-checkout-metal-sheets', 'caixa-checkout-metal-receipt']) {
    text(`/operacao/${file}.css`, `${file}.css`, 'text/css; charset=utf-8');
  }
  text('/operacao/caixa-checkout-receipt.js', 'caixa-checkout-receipt.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-sale-commission.js', 'caixa-sale-commission.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-sales-metal.css', 'caixa-sales-metal.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-sales-metal.js', 'caixa-sales-metal.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-deliveries-flow.css', 'caixa-deliveries-flow.css', 'text/css; charset=utf-8');
  for (const file of ['caixa-deliveries-flow-view', 'caixa-deliveries-flow-actions', 'caixa-deliveries-flow-receipts']) {
    text(`/operacao/${file}.js`, `${file}.js`, 'text/javascript; charset=utf-8');
  }
  text('/operacao/caixa-navigation.js', 'caixa-navigation.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-checkout-view.js', 'caixa-checkout-view.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-chat.css', 'caixa-chat.css', 'text/css; charset=utf-8');
  for (const file of ['caixa-chat-metal', 'caixa-chat-metal-sheets', 'caixa-chat-metal-media', 'caixa-chat-milly','caixa-chat-milly-mobile']) {
    text(`/operacao/${file}.css`, `${file}.css`, 'text/css; charset=utf-8');
  }
  for (const file of ['caixa-chat-metal', 'caixa-chat-metal-filters', 'caixa-chat-metal-audio', 'caixa-chat-metal-media']) {
    text(`/operacao/${file}.js`, `${file}.js`, 'text/javascript; charset=utf-8');
  }
  text('/operacao/stock-waitlist.css', 'stock-waitlist.css', 'text/css; charset=utf-8');
  text('/operacao/stock-origin.css', 'stock-origin.css', 'text/css; charset=utf-8');
  text('/operacao/stock-origin-view.js', 'stock-origin-view.js', 'text/javascript; charset=utf-8');
  for(const file of ['stock-waitlist-view','stock-waitlist','caixa-waitlist']) {
    text(`/operacao/${file}.js`,`${file}.js`,'text/javascript; charset=utf-8');
  }
  text('/operacao/caixa-chat-customer.css', 'caixa-chat-customer.css', 'text/css; charset=utf-8');
  text('/operacao/chat-channel-alerts.css', 'chat-channel-alerts.css', 'text/css; charset=utf-8');
  for (const file of ['chat-channel-alerts','caixa-chat','caixa-chat-view','caixa-chat-media','caixa-chat-customer','caixa-chat-channels','caixa-chat-milly','caixa-chat-milly-view']) {
    text(`/operacao/${file}.js`, `${file}.js`, 'text/javascript; charset=utf-8');
  }
  text('/operacao/business-time.js', 'business-time.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-core.js', 'caixa-core.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-modules.js', 'caixa-modules.js', 'text/javascript; charset=utf-8');
  for (const file of ['caixa-partner-owner', 'caixa-partner-units', 'caixa-partner-sales', 'caixa-partner-hours']) {
    text(`/operacao/${file}.js`, `${file}.js`, 'text/javascript; charset=utf-8');
  }
  text('/operacao/caixa-partner-owner.css', 'caixa-partner-owner.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-home.js', 'caixa-partner-home.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-partner-hours.css', 'caixa-partner-hours.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-replenishment.js', 'caixa-partner-replenishment.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-partner-customer-phone.js', 'caixa-partner-customer-phone.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-partner-orders-layout.css', 'caixa-partner-orders-layout.css', 'text/css; charset=utf-8');
  for (const file of ['caixa-partner-profile', 'caixa-partner-sale-detail', 'caixa-partner-item-picker', 'caixa-partner-customer-sheet', 'caixa-partner-counter-edit', 'caixa-partner-review']) {
    text(`/operacao/${file}.css`, `${file}.css`, 'text/css; charset=utf-8');
  }
  text('/operacao/caixa-partner-operator.css', 'caixa-partner-operator.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-counter.css', 'caixa-partner-counter.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-sales-screen.css', 'caixa-partner-sales-screen.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-orientation.js', 'caixa-partner-orientation.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-partner-home.css', 'caixa-partner-home.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-screens.css', 'caixa-partner-screens.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-photo.css', 'caixa-partner-photo.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-pickups.css', 'caixa-partner-pickups.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-deliveries.css', 'caixa-partner-deliveries.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-photo-ui.js', 'caixa-partner-photo-ui.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-alert-sound.js', 'caixa-alert-sound.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-partner-photo-upload.js', 'caixa-partner-photo-upload.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-partner-buy.css', 'caixa-partner-buy.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-buy-orders.js', 'caixa-partner-buy-orders.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-partner-idle.css', 'caixa-partner-idle.css', 'text/css; charset=utf-8');
  text('/operacao/assets/partner-idle-emblem-v1.webp', 'assets/partner-idle-emblem-v1.webp', 'image/webp', 'public, max-age=31536000, immutable');
  text('/operacao/assets/partner-idle-background-v1.webp', 'assets/partner-idle-background-v1.webp', 'image/webp', 'public, max-age=31536000, immutable');
  text('/operacao/assets/partner-replenishment-tire-v1.webp', 'assets/partner-replenishment-tire-v1.webp', 'image/webp', 'public, max-age=31536000, immutable');
  text('/operacao/caixa-partner-waiting.css', 'caixa-partner-waiting.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-sales.css', 'caixa-partner-sales.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-receipt.css', 'caixa-partner-receipt.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-receipt.js', 'caixa-partner-receipt.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-partner-stock.css', 'caixa-partner-stock.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-stock-fields.css', 'caixa-partner-stock-fields.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-store.css', 'caixa-partner-store.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-permissions.css', 'caixa-partner-permissions.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-partner-store-art.css', 'caixa-partner-store-art.css', 'text/css; charset=utf-8');
  text('/operacao/assets/partner-store-icons-v2.webp', 'assets/partner-store-icons-v2.webp', 'image/webp', 'public, max-age=31536000, immutable');
  text('/operacao/assets/partner-store-background-v2.webp', 'assets/partner-store-background-v2.webp', 'image/webp', 'public, max-age=31536000, immutable');
  text('/operacao/assets/partner-screw.svg', 'assets/partner-screw.svg', 'image/svg+xml');
  text('/operacao/assets/partner-buy-tread-v1.svg', 'assets/partner-buy-tread-v1.svg', 'image/svg+xml', 'public, max-age=31536000, immutable');
  for (const file of ['ui', 'data', 'profile-view', 'profile', 'orders', 'waiting', 'photo', 'pickups', 'deliveries', 'stock-fields', 'stock-form', 'stock', 'store', 'store-form', 'permissions', 'team', 'extras', 'buy-ui', 'buy']) {
    text(`/operacao/caixa-partner-${file}.js`, `caixa-partner-${file}.js`, 'text/javascript; charset=utf-8');
  }
  text('/operacao/assets/partner-steel-v2.webp', 'assets/partner-steel-v2.webp', 'image/webp', 'public, max-age=31536000, immutable');
  text('/operacao/assets/partner-steel-v3.webp', 'assets/partner-steel-v3.webp', 'image/webp', 'public, max-age=31536000, immutable');
  text('/operacao/assets/fonts/roboto-condensed-latin-v1.woff2', 'assets/fonts/roboto-condensed-latin-v1.woff2', 'font/woff2', 'public, max-age=31536000, immutable');
  text('/operacao/assets/fonts/roboto-latin-v1.woff2', 'assets/fonts/roboto-latin-v1.woff2', 'font/woff2', 'public, max-age=31536000, immutable');
  text('/operacao/assets/fonts/oswald-latin-v1.woff2', 'assets/fonts/oswald-latin-v1.woff2', 'font/woff2', 'public, max-age=31536000, immutable');
  text('/operacao/assets/partner-status-v2.webp', 'assets/partner-status-v2.webp', 'image/webp', 'public, max-age=31536000, immutable');
  text('/operacao/caixa-brand-catalog.js', 'caixa-brand-catalog.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-catalog.js', 'caixa-catalog.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-catalog-view.js', 'caixa-catalog-view.js', 'text/javascript; charset=utf-8');
  text('/operacao/catalog-create-utils.js', 'catalog-create-utils.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-catalog-editor.js', 'caixa-catalog-editor.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-catalog-fitments.js', 'caixa-catalog-fitments.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-catalog-editor.css', 'caixa-catalog-editor.css', 'text/css; charset=utf-8');
  for (const file of ['caixa-catalog-metal', 'caixa-catalog-metal-forms', 'caixa-catalog-metal-media']) {
    text(`/operacao/${file}.css`, `${file}.css`, 'text/css; charset=utf-8');
  }
  for (const file of ['caixa-catalog-metal-view', 'caixa-catalog-media-view', 'caixa-catalog-metal-forms', 'caixa-catalog-metal']) {
    text(`/operacao/${file}.js`, `${file}.js`, 'text/javascript; charset=utf-8');
  }
  text('/operacao/caixa-checkout-catalog.js', 'caixa-checkout-catalog.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-checkout-pricing.js', 'caixa-checkout-pricing.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-checkout.js', 'caixa-checkout.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-checkout-session.js', 'caixa-checkout-session.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-sales-weekly.js', 'caixa-sales-weekly.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-sales-view.js', 'caixa-sales-view.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-stock-view.js', 'caixa-stock-view.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-tire-illustration.js', 'caixa-tire-illustration.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-stock-metal-view.js', 'caixa-stock-metal-view.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-stock-metal.js', 'caixa-stock-metal.js', 'text/javascript; charset=utf-8');
  for (const file of ['caixa-purchases-metal-view', 'caixa-purchases-metal']) {
    text(`/operacao/${file}.js`, `${file}.js`, 'text/javascript; charset=utf-8');
  }
  for (const file of ['caixa-purchases-metal', 'caixa-purchases-metal-forms', 'caixa-purchases-metal-prices']) {
    text(`/operacao/${file}.css`, `${file}.css`, 'text/css; charset=utf-8');
  }
  text('/operacao/caixa-stock-metal.css', 'caixa-stock-metal.css', 'text/css; charset=utf-8');
  for (const file of ['caixa-deliveries-people', 'caixa-deliveries-metal-view']) {
    text('/operacao/' + file + '.js', file + '.js', 'text/javascript; charset=utf-8');
  }
  text('/operacao/caixa-deliveries-metal.css', 'caixa-deliveries-metal.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-header.css', 'caixa-header.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-stock-detail.js', 'caixa-stock-detail.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-stock-price.js', 'caixa-stock-price.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-stock-price.css', 'caixa-stock-price.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-stock-edit.js', 'caixa-stock-edit.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-stock.js', 'caixa-stock.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-stock-count.js', 'caixa-stock-count.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-stock-receipts.js', 'caixa-stock-receipts.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-pickups-core.js', 'caixa-pickups-core.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-pickups-sheet.js', 'caixa-pickups-sheet.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-pickups-actions.js', 'caixa-pickups-actions.js', 'text/javascript; charset=utf-8');
  for (const file of ['caixa-pickups-metal-view', 'caixa-pickups-metal-forms', 'caixa-pickups-metal']) {
    text(`/operacao/${file}.js`, `${file}.js`, 'text/javascript; charset=utf-8');
  }
  for (const file of ['caixa-pickups-metal', 'caixa-pickups-metal-forms']) {
    text(`/operacao/${file}.css`, `${file}.css`, 'text/css; charset=utf-8');
  }
  text('/operacao/caixa-sales.js', 'caixa-sales.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-purchases.js', 'caixa-purchases.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-purchases-list.js', 'caixa-purchases-list.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-purchases-items.js', 'caixa-purchases-items.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-purchases-review.js', 'caixa-purchases-review.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-purchases-wizard.js', 'caixa-purchases-wizard.js', 'text/javascript; charset=utf-8');
  text('/operacao/purchase-sharing.js', 'purchase-sharing.js', 'text/javascript; charset=utf-8');
  text('/operacao/purchase-sharing.css', 'purchase-sharing.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-purchases-detail.js', 'caixa-purchases-detail.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-purchases.css', 'caixa-purchases.css', 'text/css; charset=utf-8');
  text('/operacao/purchase-price-utils.js', 'purchase-price-utils.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-purchase-prices.js', 'caixa-purchase-prices.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-purchase-prices-detail.js', 'caixa-purchase-prices-detail.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-purchase-prices.css', 'caixa-purchase-prices.css', 'text/css; charset=utf-8');
  text('/operacao/catalog-tire-car.png', 'assets/catalog-tire-car.png', 'image/png', 'public, max-age=31536000, immutable');
  text('/operacao/caixa-deliveries-matrix.js', 'caixa-deliveries-matrix.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-deliveries.js', 'caixa-deliveries.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance.js', 'caixa-finance.js', 'text/javascript; charset=utf-8');
  for (const file of [
    'app.marketing.publisher.helpers', 'app.marketing.publisher', 'app.marketing.publisher.media',
    'app.marketing.organic.summary', 'app.marketing.organic.results',
    'caixa-marketing-template', 'caixa-marketing', 'caixa-marketing-view', 'caixa-marketing-content',
    'caixa-marketing-compose', 'caixa-marketing-library', 'caixa-marketing-calendar',
    'caixa-marketing-results', 'caixa-marketing-sales', 'caixa-marketing-history', 'caixa-marketing-reconciliation',
  ]) text('/operacao/' + file + '.js', file + '.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-marketing.css', 'caixa-marketing.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-marketing-tools.css', 'caixa-marketing-tools.css', 'text/css; charset=utf-8');
  text('/operacao/vendor/publisher-tus-4.3.1.min.js', 'vendor/publisher-tus-4.3.1.min.js', 'text/javascript; charset=utf-8');
  text('/operacao/assets/brands/instagram.svg', 'assets/brands/instagram.svg', 'image/svg+xml');
  text('/operacao/assets/brands/facebook.svg', 'assets/brands/facebook.svg', 'image/svg+xml');
  text('/operacao/caixa-finance-clean.css', 'caixa-finance-clean.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-finance-clean-tools.css', 'caixa-finance-clean-tools.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-finance-clean.js', 'caixa-finance-clean.js', 'text/javascript; charset=utf-8');
  for (const name of ['caixa-purchase-trips', 'caixa-purchase-trip-expense']) {
    text('/operacao/' + name + '.css', name + '.css', 'text/css; charset=utf-8');
    text('/operacao/' + name + '.js', name + '.js', 'text/javascript; charset=utf-8');
  }
  for (const name of ['caixa-purchase-trips-view', 'caixa-purchase-trips-dialogs']) text('/operacao/' + name + '.js', name + '.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance-matrix.css', 'caixa-finance-matrix.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-finance-view.js', 'caixa-finance-view.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance-matrix.js', 'caixa-finance-matrix.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance-accounts.css', 'caixa-finance-accounts.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-finance-accounts.js', 'caixa-finance-accounts.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance-payment.js', 'caixa-finance-payment.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance-commission-month.js', 'caixa-finance-commission-month.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance-tools.css', 'caixa-finance-tools.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-finance-expense.js', 'caixa-finance-expense.js', 'text/javascript; charset=utf-8');
  text('/operacao/expense-receipt-viewer.js', 'expense-receipt-viewer.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance-receipts.js', 'caixa-finance-receipts.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance-reports.js', 'caixa-finance-reports.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance-report-view.js', 'caixa-finance-report-view.js', 'text/javascript; charset=utf-8');
  text('/operacao/app.relatorios.pdf.core.js', 'app.relatorios.pdf.core.js', 'text/javascript; charset=utf-8');
  text('/operacao/app.relatorios.financeiro.pdf.js', 'app.relatorios.financeiro.pdf.js', 'text/javascript; charset=utf-8');
  text('/operacao/finance-waves.svg', 'assets/finance-waves.svg', 'image/svg+xml');
  text('/operacao/caixa-finance-month.js', 'caixa-finance-month.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance-entries.js', 'caixa-finance-entries.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance-commissions.js', 'caixa-finance-commissions.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-finance-commission-detail.js', 'caixa-finance-commission-detail.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-team.js', 'caixa-team.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-team-clean.js', 'caixa-team-clean.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-team-clean.css', 'caixa-team-clean.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-team-clean-forms.css', 'caixa-team-clean-forms.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-team-remuneration.js', 'caixa-team-remuneration.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-team-commission.js', 'caixa-team-commission.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-team-permissions.js', 'caixa-team-permissions.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-profile.js', 'caixa-profile.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-profile-photo.js', 'caixa-profile-photo.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-profile-camera.js', 'caixa-profile-camera.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-profile-steel.css', 'caixa-profile-steel.css', 'text/css; charset=utf-8');
  text('/operacao/caixa-photo.js', 'caixa-photo.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-notifications.js', 'caixa-notifications.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa.js', 'caixa.js', 'text/javascript; charset=utf-8');
  text('/operacao/caixa-checkout-submit.js', 'caixa-checkout-submit.js', 'text/javascript; charset=utf-8');
  fastify.get('/operacao/som-pedido-novo.mp3', { preHandler: flagGate }, async (_request, reply) => {
    const content = await readFile(path.join(partnerAssetsDir, 'som-pedido-novo.mp3'));
    return reply.header('Content-Type', 'audio/mpeg')
      .header('Cache-Control', 'public, max-age=31536000, immutable').send(content);
  });
  text(
    '/operacao/logo-2w.svg',
    'assets/2w-app-icon-1024.svg',
    'image/svg+xml',
    'public, max-age=31536000, immutable',
  );
  text(
    '/operacao/hero-atendente-v1.webp',
    'assets/caixa-login-atendente-v1.webp',
    'image/webp',
    'public, max-age=31536000, immutable',
  );
  text(
    '/operacao/catalog-tire.webp',
    'assets/catalog-tire.webp',
    'image/webp',
    'public, max-age=31536000, immutable',
  );
  for (const asset of [
    'pirelli', 'metzeler', 'michelin', 'bridgestone', 'dunlop', 'levorin',
    'rinaldi', 'maggion', 'technic', 'vipal', 'mitas', 'kenda', 'ceat', 'ira', 'irc',
    'maxxis', 'hankook', 'toyo', 'xbri', 'yokohama', 'giti',
    'goodyear', 'compasal', 'itaro', 'speedmax', 'westlake', 'kumho', 'royalblack', 'continental', 'goform',
  ]) {
    text(
      `/operacao/catalog-brands/${asset}.webp`,
      `assets/catalog-brands/${asset}.webp`,
      'image/webp',
      'public, max-age=31536000, immutable',
    );
  }
  text(
    '/operacao/vendas-hero.webp',
    'assets/vendas-hero.webp',
    'image/webp',
    'public, max-age=31536000, immutable',
  );
  text('/operacao/maps-logo.png', 'assets/navigation-google-maps-official-v1.png', 'image/png', 'public, max-age=31536000, immutable');
  text('/operacao/waze-logo.png', 'assets/navigation-waze-official-v1.png', 'image/png', 'public, max-age=31536000, immutable');
  text('/operacao/finance-hero.webp', 'assets/finance-simple-hero-v1.webp', 'image/webp', 'public, max-age=31536000, immutable');
  text('/operacao/finance-shell-positive-v2.webp', 'assets/finance-shell-positive-v2.webp', 'image/webp', 'public, max-age=31536000, immutable');
  text('/operacao/finance-shell-negative-v2.webp', 'assets/finance-shell-negative-v2.webp', 'image/webp', 'public, max-age=31536000, immutable');
  text('/operacao/finance-shell-positive-v3.webp', 'assets/finance-shell-positive-v3.webp', 'image/webp', 'public, max-age=31536000, immutable');
  text('/operacao/finance-shell-negative-v3.webp', 'assets/finance-shell-negative-v3.webp', 'image/webp', 'public, max-age=31536000, immutable');
}
