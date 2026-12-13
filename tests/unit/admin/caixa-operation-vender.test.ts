import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

function source(file: string): string {
  return readFileSync(resolve(file), 'utf8');
}

describe('Etapa 2 - Caixa na Operação da Loja', () => {
  const html = source('painel/public/caixa.html');
  const core = source('painel/public/caixa-core.js');
  const login = source('painel/public/caixa.js');
  const brandCatalog = source('painel/public/caixa-brand-catalog.js');
  const catalog = source('painel/public/caixa-checkout-catalog.js');
  const checkout = source('painel/public/caixa-checkout.js');
  const submit = source('painel/public/caixa-checkout-submit.js');
  const pricing = source('painel/public/caixa-checkout-pricing.js');
  const checkoutSession = source('painel/public/caixa-checkout-session.js');
  const partnerRoute = source('src/parceiro/route.ts');
  const partnerQueries = source('src/parceiro/queries.ts');
  const partnerPricing = source('src/parceiro/partner-sale-pricing.ts');
  const operationLogin = source('src/admin/caixa/route-operation-login.ts');

  it('mantém Matriz e parceiro na mesma tela e identifica operador e unidade', () => {
    expect(html).toContain('id="app-heading-title">Caixa</h2>');
    expect(html).toContain('id="operation-unit-label"');
    expect(core).toContain("scope: '2w_caixa_escopo'");
    expect(core).toContain("elements.operationUnitLabel.textContent = unitName");
    expect(login).toContain("Caixa.showSession(payload)");
    expect(operationLogin).toContain('display_name: workplace.displayName');
    expect(operationLogin).toContain('modules: workplace.modules');
  });

  it('reaproveita os logos homologados do Catálogo da Matriz e mantém fallback textual', () => {
    const sandbox = { window: { Caixa: {} as Record<string, unknown> } };
    runInNewContext(brandCatalog, sandbox);
    runInNewContext(catalog, sandbox);
    const brandLogo = sandbox.window.Caixa.catalogBrandLogo as (brand: string) => string | null;
    const brands = [
      'Pirelli', 'Metzeler', 'Michelin', 'Bridgestone', 'Dunlop', 'Levorin',
      'Rinaldi', 'Maggion', 'Technic', 'Vipal', 'Mitas', 'Kenda', 'CEAT', 'IRA', 'IRC',
      'Maxxis', 'Hankook', 'Toyo', 'XBRI', 'Yokohama', 'Giti',
      'Goodyear', 'Compasal', 'Itaro', 'Speed Max', 'Westlake', 'Kumho', 'Royal Black',
      'Continental', 'Goform',
    ];
    for (const brand of brands) {
      const url = brandLogo(brand);
      expect(url).toMatch(/^\/operacao\/catalog-brands\/[a-z]+\.webp\?v=20260824-catalog-brand3$/);
      const asset = url?.match(/catalog-brands\/([a-z]+\.webp)/)?.[1];
      if (!asset) throw new Error(`Logo não mapeado: ${brand}`);
      expect(asset).toBe(`${brand.toLowerCase().replaceAll(' ', '')}.webp`);
      expect(statSync(resolve('painel/public/assets/catalog-brands', asset)).size).toBeGreaterThan(500);
    }
    expect(brandLogo('Magion')).toBe(brandLogo('Maggion'));
    expect(brandLogo('Levorim')).toBe(brandLogo('Levorin'));
    expect(brandLogo('Michellin')).toBe(brandLogo('Michelin'));
    expect(brandLogo('Ira')).toBe(brandLogo('IRA'));
    expect(brandLogo('Ciat')).toBe(brandLogo('CEAT'));
    expect(brandLogo('Toyo Tires')).toBe(brandLogo('Toyo'));
    const canonical = sandbox.window.Caixa.canonicalCatalogBrand as (brand: string) => string;
    const options = sandbox.window.Caixa.catalogBrandOptions as string[];
    expect(canonical('Levorim')).toBe('Levorin');
    expect(canonical('Michellin')).toBe('Michelin');
    expect(canonical('ira')).toBe('IRA');
    expect(canonical('ciat')).toBe('CEAT');
    expect(canonical('irc')).toBe('IRC');
    for (const [alias, name] of [
      ['SpeedMax', 'Speed Max'], ['West Lake', 'Westlake'], ['Westlake Tyres', 'Westlake'],
      ['Westlake Tires', 'Westlake'], ['Royalblack', 'Royal Black'],
    ]) {
      expect(brandLogo(alias)).toBe(brandLogo(name));
      expect(canonical(alias)).toBe(name);
    }
    expect(options).toContain('IRA');
    expect(options).toContain('CEAT');
    expect(options).toContain('IRC');
    expect(options).toHaveLength(brands.length);
    expect(new Set(options)).toEqual(new Set(brands));
    expect(brandLogo('Marca futura')).toBeNull();
    expect(catalog).toContain("fallback.textContent = String(product.brand || 'Sem marca').toUpperCase()");
  });

  it('normaliza somente o catálogo e o estoque da unidade autenticada', () => {
    expect(checkout).toContain("Caixa.operationPath('produtos')");
    const sandbox = { window: { Caixa: {} }, rows: [
      { stock_id: 'em-loja', quantity_on_hand: 14, quantity_reserved: 2, sale_price: 75 },
      { stock_id: 'reservado', quantity_on_hand: 2, quantity_reserved: 2, sale_price: 75 },
      { stock_id: 'sem-contagem', quantity_on_hand: null, sale_price: 75 },
    ] };
    runInNewContext(catalog, sandbox);
    const produtos = runInNewContext("window.Caixa.normalizePartnerCatalog(rows, 'tire', '')", sandbox);
    expect(produtos).toHaveLength(3);
    expect(produtos).toEqual(expect.arrayContaining([
      expect.objectContaining({ partner_stock_id: 'em-loja', stock_quantity: 12, sellable: true }),
      expect.objectContaining({ partner_stock_id: 'reservado', stock_quantity: 0, sellable: false }),
      expect.objectContaining({ partner_stock_id: 'sem-contagem', stock_quantity: null, sellable: false }),
    ]));
    expect(partnerRoute).toContain("fastify.get('/parceiro/:slug/api/produtos'");
    expect(partnerQueries).toContain('WHERE environment = $1 AND unit_id = $2 AND deleted_at IS NULL');
  });

  it('finaliza de forma idempotente e atribui a venda ao login do parceiro', () => {
    expect(submit).toContain("C.operationPath('vendas', '/api/caixa/vendas')");
    expect(catalog).toContain('idempotency_key: checkout.idempotencyKey');
    expect(catalog).toContain("fulfillment_mode: 'pickup'");
    expect(catalog).toContain("source_tag: 'walkin_balcao'");
    expect(partnerRoute).toContain("requireScreen('vendas')");
    expect(partnerQueries).toContain('SET operator_token_id = $4');
    expect(partnerQueries).toContain('[orderId, ctx.environment, ctx.unitId, ctx.tokenId, input.seller_token_id ?? null, hash]');
  });

  it('permite ao vendedor negociar cada item sem mudar o preço oficial', () => {
    expect(pricing).toContain("label.textContent = 'Preço nesta venda'");
    expect(pricing).toContain('input.maxLength = 12');
    expect(pricing).toContain('line.negotiatedPrice = price');
    expect(pricing).toContain('price <= 0');
    expect(catalog).toContain('unit_price: Number(line.negotiatedPrice)');
    expect(catalog).toContain('reference_unit_price: Number(line.referencePrice)');
    expect(partnerPricing).toContain('partner_sale_price_changed');
    expect(partnerPricing).toContain('FOR UPDATE');
  });

  it('zera o carrinho ao trocar conta ou unidade e ignora respostas da sessão anterior', () => {
    expect(core).toContain('if (Caixa.resetCheckout) Caixa.resetCheckout()');
    expect(core).toContain('Caixa.bindCheckoutSession(sessionFingerprint())');
    expect(core).toContain("window.addEventListener('storage'");
    expect(checkoutSession).toContain('checkout.cart.clear()');
    expect(checkoutSession).toContain("checkout.customerName = 'Cliente Balcão'");
    expect(checkout).toContain('requestSession !== Caixa.sessionFingerprint()');
    expect(submit).toContain('saleSession !== C.sessionFingerprint()');
    expect(checkoutSession).toContain('checkout.pendingAttempt = null');
  });
});
