// A loja e o login autorizados vêm da sessão. As escolhas nunca persistem no aparelho.
window.PARCEIRO_MODULES = window.PARCEIRO_MODULES || {};
window.PARCEIRO_MODULES.pdvOrigem = () => ({
  customer_id: null, customer_name: '', customer_phone: '',
  partner_stock_id: '', quantity: 1, unit_price: 0, payment_method: 'Pix',
  payment_status: 'received', receivable_due_date: '', receivable_installments: 1,
  fulfillment_mode: 'pickup', delivery_address: '',
  source_tag: 'porta', source_reason: '', seller_token_id: '',
  saleSellers: [],
  saleSellerRequest: 0,
  saleSellerError: false,
  resetAttribution(app) {
    this.saleSellerRequest++;
    this.saleSellers = [];
    this.saleSellerError = false;
    app.posClearCart();
    app.resetOrderForm();
    app.saleForm = window.PARCEIRO_MODULES.pdvOrigem();
    app.posCustomerQuery = '';
    app.posCustomerResults = [];
    app.posSelectedCustomerAddress = '';
  },
  async loadSellers(app, list) {
    const request = ++this.saleSellerRequest;
    const { slug, apiToken } = app;
    const current = () => request === this.saleSellerRequest
      && app.slug === slug && app.apiToken === apiToken;
    if (!apiToken || !app.canSee('vendas')) {
      this.saleSellers = [];
      return;
    }
    try {
      const data = await list();
      if (!current()) return;
      this.saleSellers = data?.can_assign === true && Array.isArray(data.sellers) ? data.sellers : [];
      this.saleSellerError = false;
    } catch {
      if (!current()) return;
      this.saleSellers = [];
      this.saleSellerError = true;
    }
  },
  get canChooseSeller() {
    return this.fulfillment_mode === 'pickup'
      && this.payment_status === 'received' && this.source_tag !== '2w'
      && this.saleSellers.length > 0;
  },
  onSourceChange(form = this) {
    form.source_reason = '';
    form.seller_token_id = '';
  },
  pricedItems(app, items, discount = 0) {
    const fixed = !app.canSee('negociar_preco');
    if (fixed && app.num(discount) > 0) throw new Error('partner_sale_price_forbidden');
    return items.map(item => {
      const unit_price = app.num(item.unit_price);
      const reference_unit_price = item.reference_unit_price;
      if (fixed && unit_price !== reference_unit_price) throw new Error('partner_sale_price_forbidden');
      return { partner_stock_id: item.partner_stock_id, quantity: app.num(item.quantity) || 1,
        unit_price, reference_unit_price };
    });
  },
  attribution(isOwner, form = this) {
    const source_tag = form.source_tag || 'porta';
    if (source_tag === '2w') {
      if (!isOwner) throw new Error('partner_sale_source_forbidden');
      const source_reason = String(form.source_reason || '').trim();
      if (source_reason.length < 5 || source_reason.length > 240) {
        throw new Error('partner_sale_source_reason_required');
      }
      return { source_tag, source_reason };
    }
    const seller = form.seller_token_id;
    if (!seller) return { source_tag };
    if (form !== this || !this.canChooseSeller || !this.saleSellers.some(s => s.id === seller)) {
      throw new Error('partner_sale_seller_ineligible');
    }
    return { source_tag, seller_token_id: seller };
  },
});
