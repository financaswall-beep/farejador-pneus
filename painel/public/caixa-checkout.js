(function () {
  'use strict';

  const Caixa = window.Caixa;
  const elements = Caixa.elements;
  const byId = function (id) { return document.getElementById(id); };
  const ui = {
    search: byId('checkout-search-input'),
    searchClear: byId('checkout-search-clear'),
    typeButtons: Array.from(document.querySelectorAll('[data-catalog-type]')),
    loading: byId('catalog-loading'),
    error: byId('catalog-error'),
    empty: byId('catalog-empty'),
    list: byId('catalog-list'),
    retry: byId('catalog-retry'),
    customerButton: byId('checkout-customer-button'),
    customerForm: byId('checkout-customer-form'),
    customerNameInput: byId('checkout-customer-name'),
    customerPhoneInput: byId('checkout-customer-phone'),
    customerLabel: byId('checkout-cart-title'),
    itemsLabel: byId('checkout-items-label'),
    cartCount: byId('checkout-cart-count'),
    total: byId('checkout-total'),
    paymentButtons: Array.from(document.querySelectorAll('[data-payment]')),
    reviewButton: byId('checkout-review-button'),
    reviewContent: byId('checkout-review-content'),
    confirmButton: byId('checkout-confirm-button'),
    submitError: byId('checkout-submit-error'),
  };
  const checkout = {
    type: 'tire',
    products: [],
    cart: new Map(),
    payment: 'pix',
    customerName: 'Cliente Balcão',
    customerPhone: '',
    searchTimer: 0,
    request: null,
    idempotencyKey: null,
    busy: false,
  };
  const catalogView = Caixa.createCheckoutCatalogView(checkout, ui, changeQuantity);
  const productTitle = catalogView.productTitle, renderCatalog = catalogView.renderCatalog, setCatalogState = catalogView.setCatalogState;
  const pricing = Caixa.createCheckoutPricing(checkout, ui, productTitle, renderCart, catalogView);
  const cartTotals = pricing.cartTotals, reviewRow = pricing.reviewRow, updateReviewSummary = pricing.updateReviewSummary;
  const saleView = Caixa.createCheckoutView(checkout, catalogView, pricing, changeQuantity);

  async function loadCatalog() {
    if (!Caixa.token()) return;
    const requestSession = Caixa.sessionFingerprint();
    if (checkout.request) checkout.request.abort();
    const controller = new AbortController();
    checkout.request = controller;
    setCatalogState('loading');
    const params = new URLSearchParams({ type: checkout.type });
    const search = ui.search.value.trim();
    if (search) params.set('search', search);
    try {
      if (!Caixa.isPartner() && checkout.type === 'other') { renderCatalog([]); return; }
      const catalogUrl = Caixa.isPartner()
        ? Caixa.operationPath('produtos')
        : '/api/caixa/catalogo?' + params.toString();
      const response = await Caixa.authenticatedFetch(catalogUrl, { signal: controller.signal });
      const payload = await Caixa.json(response);
      if (!response.ok) throw new Error(payload.error || 'request_failed');
      if (requestSession !== Caixa.sessionFingerprint() || checkout.request !== controller) return;
      if (Caixa.isPartner() && Array.isArray(payload.rows) && Caixa.refreshPartnerCartStock(checkout.cart, payload.rows)) renderCart();
      const products = Caixa.isPartner()
        ? Caixa.normalizePartnerCatalog(Array.isArray(payload.rows) ? payload.rows : [], checkout.type, search)
        : Array.isArray(payload.products) ? payload.products : [];
      renderCatalog(products);
    } catch (failure) {
      if (failure instanceof DOMException && failure.name === 'AbortError') return;
      if (failure instanceof Error && failure.message === 'invalid_session') return;
      setCatalogState('error');
    } finally {
      if (checkout.request === controller) checkout.request = null;
    }
  }

  function changeQuantity(product, delta) {
    if (checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked || (delta > 0 && product.sellable === false)) return;
    const current = checkout.cart.get(product.product_id)?.quantity || 0;
    const maximum = product.product_type === 'service' || product.stock_tracked === false ? 50 : Number(product.stock_quantity || 0);
    if (delta > 0 && current >= maximum) {
      Caixa.showToast('Não há mais unidades disponíveis deste item.');
      return;
    }
    const next = delta > 0 ? Math.min(maximum, current + delta) : Math.max(0, current + delta);
    if (next === 0) checkout.cart.delete(product.product_id);
    else if (current === 0) checkout.cart.set(product.product_id, {
      product: product,
      quantity: next,
      referencePrice: Number(product.price_amount),
      negotiatedPrice: Number(product.price_amount),
    });
    else checkout.cart.get(product.product_id).quantity = next;
    checkout.idempotencyKey = null;
    renderCatalog(checkout.products);
    renderCart();
  }

  function renderCart() {
    Caixa.checkoutSellers?.sync();
    const totals = cartTotals();
    ui.cartCount.textContent = String(totals.quantity);
    ui.cartCount.classList.toggle('hidden', totals.quantity === 0);
    const customerDisplay = checkout.customerName === 'Cliente Balcão'
      ? 'Balcão' : (checkout.customerName || 'Balcão');
    ui.customerLabel.textContent = 'Cliente: ' + customerDisplay;
    const itemCount = Caixa.isPartner() ? checkout.cart.size : totals.quantity;
    ui.itemsLabel.textContent = itemCount ? itemCount + (itemCount === 1 ? ' item' : ' itens') : 'Carrinho vazio';
    ui.total.textContent = Caixa.currency.format(totals.total);
    if (!totals.valid) ui.total.textContent = 'Revise os preços';
    ui.reviewButton.disabled = totals.quantity === 0 || !totals.valid || checkout.busy;
    ui.reviewButton.textContent = checkout.pendingAttempt ? 'Verificar venda' : 'Revisar venda';
    if (checkout.recoveryBlocked) ui.reviewButton.disabled = true;
    saleView.render();
  }

  function paymentLabel(value) {
    if (value === 'cartao') return 'Cartão';
    if (value === 'dinheiro') return 'Dinheiro';
    return 'Pix';
  }

  function openCustomer() {
    if (checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked) return;
    ui.customerNameInput.value = ['Balcão', 'Cliente Balcão'].includes(checkout.customerName)
      ? '' : checkout.customerName;
    ui.customerPhoneInput.value = checkout.customerPhone;
    Caixa.partnerCustomerPhone.open();
    elements.customerModal.classList.remove('hidden');
    window.setTimeout(function () {
      if (!elements.customerModal.classList.contains('hidden') && !ui.customerForm.contains(document.activeElement)) ui.customerNameInput.focus();
    }, 20);
  }

  function closeCustomer() {
    elements.customerModal.classList.add('hidden');
  }

  function openReview() {
    if (checkout.cart.size === 0 || checkout.recoveryBlocked) return;
    ui.submitError.textContent = '';
    elements.checkoutReviewModal.querySelector('header p').textContent = Caixa.isPartner() ? 'Balcão' : 'Confira antes de confirmar';
    const actions = elements.checkoutReviewModal.querySelector('.checkout-review-actions'), back = actions.querySelector('[data-close-checkout]');
    if (Caixa.isPartner()) {
      const editLabel = document.createElement('span'), lockedLabel = document.createElement('span');
      editLabel.className = 'review-edit-label'; editLabel.textContent = 'Editar venda';
      lockedLabel.className = 'review-locked-label'; lockedLabel.textContent = 'Voltar ao balcão';
      back.replaceChildren(editLabel, lockedLabel);
    } else back.textContent = 'Voltar';
    if (Caixa.isPartner()) actions.insertBefore(back, ui.confirmButton); else actions.appendChild(back);
    ui.reviewContent.replaceChildren();
    document.getElementById('checkout-review-total-slot').replaceChildren();
    const items = document.createElement('div');
    items.className = 'checkout-review-items';
    checkout.cart.forEach(function (line) { items.appendChild(reviewRow(line)); });
    const meta = document.createElement('dl');
    meta.className = 'checkout-review-meta';
    const reviewCustomer = checkout.customerName === 'Cliente Balcão'
      ? 'Balcão' : checkout.customerName;
    const details = [['Cliente', reviewCustomer], ['Pagamento', paymentLabel(checkout.payment)]];
    if (Caixa.isPartner() && (checkout.seller || !byId('checkout-seller-field').hidden)) {
      const operator = Caixa.checkoutSellers.operatorName();
      details.push(['Vendedor', checkout.seller?.name || operator], ['Operador', operator]);
    }
    details.forEach(function (pair) {
      const row = document.createElement('div');
      const term = document.createElement('dt');
      term.textContent = pair[0];
      const detail = document.createElement('dd');
      detail.textContent = pair[1];
      row.append(term, detail);
      if (!Caixa.isPartner()) {
        const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = 'Alterar ›';
        edit.setAttribute('aria-label', 'Alterar ' + pair[0].toLowerCase());
        edit.disabled = Boolean(checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked);
        edit.addEventListener('click', function () {
          if (checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked) return;
          closeReview();
          if (pair[0] === 'Cliente') openCustomer();
          else ui.paymentButtons.find(button => button.classList.contains('active'))?.focus();
        });
        row.appendChild(edit);
      }
      meta.appendChild(row);
    });
    const total = document.createElement('div');
    total.className = 'checkout-review-total';
    const label = document.createElement('span');
    label.textContent = 'Total da venda';
    const amount = document.createElement('strong');
    amount.dataset.checkoutReviewTotal = 'true';
    amount.textContent = Caixa.currency.format(cartTotals().total);
    total.append(label, amount);
    if (Caixa.isPartner()) {
      const heading = document.createElement('div'); heading.className = 'partner-review-items-title';
      const title = document.createElement('h3'); title.textContent = 'Itens da venda';
      const count = document.createElement('span'), quantity = cartTotals().quantity;
      count.textContent = quantity + (quantity === 1 ? ' unidade' : ' unidades');
      heading.append(title, count); ui.reviewContent.appendChild(heading);
    }
    ui.reviewContent.append(items, meta);
    document.getElementById('checkout-review-total-slot').appendChild(total);
    updateReviewSummary();
    if (checkout.pendingAttempt) { ui.submitError.textContent = Caixa.checkoutPendingMessage; ui.confirmButton.textContent = 'VERIFICAR VENDA'; }
    elements.checkoutReviewModal.classList.remove('hidden');
  }

  function closeReview() {
    if (!checkout.busy) elements.checkoutReviewModal.classList.add('hidden');
  }

  function submitErrorMessage(code) {
    if (code === 'partner_sale_seller_forbidden') return 'Seu acesso para atribuir vendas mudou. Confira o vendedor.';
    if (code === 'partner_sale_seller_ineligible') return 'Este vendedor está indisponível. Escolha outro no balcão.';
    if (code === 'partner_sale_seller_immutable' || code === 'partner_sale_conflict') return 'Esta tentativa já foi registrada com outros dados. Confira o histórico.';
    if (code === 'caixa_finance_not_ready') return 'Financeiro central indisponível. Nada foi vendido e o estoque não foi alterado.';
    if (code === 'walkin_stock_insufficient') return 'O estoque mudou e não há quantidade suficiente. Revise o carrinho.';
    if (code === 'catalog_price_changed') return 'O preço mudou. Atualizamos o catálogo para você revisar.';
    if (code === 'partner_sale_price_forbidden') return 'Seu acesso não permite negociar preços. Remova o item alterado e adicione de novo pelo preço da loja.';
    if (code === 'partner_sale_price_changed') return 'O preço da loja mudou. Remova o item e adicione de novo para revisar.';
    if (code === 'partner_sale_price_missing') return 'Um item ficou sem preço oficial e não pode ser vendido.';
    if (code === 'catalog_price_missing') return 'Um item ficou sem preço e não pode ser vendido.';
    if (code === 'walkin_cost_missing') return 'O custo deste pneu ainda não foi apurado no estoque.';
    if (code === 'walkin_stock_ambiguous') return 'O estoque deste item precisa ser conferido antes da venda.';
    if (code === 'walkin_product_not_sellable') return 'Um item não está mais disponível para venda.';
    if (code === 'sale_line_total_too_large' || code === 'sale_total_too_large') return 'O total da venda ultrapassa o limite aceito.';
    return 'A venda foi recusada. Revise os dados antes de tentar novamente.';
  }
  Caixa.checkoutRuntime = { state: checkout, ui: ui, cartTotals: cartTotals, submitErrorMessage: submitErrorMessage, renderCatalog: renderCatalog, renderCart: renderCart, close: saleView.close };
  Caixa.loadCatalog = loadCatalog;

  ui.search.addEventListener('input', function () {
    ui.searchClear.classList.toggle('hidden', !ui.search.value);
    window.clearTimeout(checkout.searchTimer);
    checkout.searchTimer = window.setTimeout(function () { void loadCatalog(); }, 300);
  });
  ui.searchClear.addEventListener('click', function () {
    ui.search.value = '';
    ui.searchClear.classList.add('hidden');
    ui.search.focus();
    void loadCatalog();
  });
  ui.typeButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      checkout.type = button.dataset.catalogType;
      ui.typeButtons.forEach(function (item) {
        const active = item === button;
        item.classList.toggle('active', active);
        item.setAttribute('aria-pressed', String(active));
      });
      void loadCatalog();
    });
  });
  ui.retry.addEventListener('click', function () { void loadCatalog(); });
  ui.customerButton.addEventListener('click', openCustomer);
  ui.customerForm.addEventListener('submit', function (event) {
    event.preventDefault();
    if (checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked) return;
    const phone = Caixa.isPartner() ? Caixa.partnerCustomerPhone.read() : ui.customerPhoneInput.value.trim();
    if (phone === null) return;
    checkout.customerName = ui.customerNameInput.value.trim() || 'Cliente Balcão';
    checkout.customerPhone = phone;
    checkout.idempotencyKey = null;
    closeCustomer();
    renderCart();
  });
  document.querySelectorAll('[data-close-customer]').forEach(function (button) {
    button.addEventListener('click', closeCustomer);
  });
  ui.paymentButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      if (checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked) return;
      checkout.payment = button.dataset.payment;
      checkout.idempotencyKey = null;
      ui.paymentButtons.forEach(function (item) {
        const active = item === button;
        item.classList.toggle('active', active);
        item.setAttribute('aria-checked', String(active));
      });
    });
  });
  ui.reviewButton.addEventListener('click', openReview);
  document.querySelectorAll('[data-close-checkout]').forEach(function (button) {
    button.addEventListener('click', closeReview);
  });
  ui.confirmButton.addEventListener('click', function () { void Caixa.confirmCheckoutSale(); });
  renderCart();
}());
