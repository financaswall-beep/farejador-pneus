(function () {
  'use strict';
  const C = window.Caixa, el = id => document.getElementById(id);
  const icons = {
    trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
    pencil: 'm15 4 5 5M4 20l5-1L21 7l-5-5L4 14v6Z',
  };
  function node(tag, text, className) {
    const n = document.createElement(tag); if (text) n.textContent = text; if (className) n.className = className; return n;
  }
  C.createCheckoutView = function (checkout, catalog, pricing, changeQuantity) {
    const picker = el('checkout-picker'), priceDialog = el('checkout-price-dialog'), rows = el('checkout-lines');
    let priceLine = null, sourceLine = null;
    function button(label, className, action, symbol) {
      const b = node('button', symbol ? '' : label, className); b.type = 'button'; b.setAttribute('aria-label', label);
      if (symbol) b.appendChild(C.createSvg([{ d: icons[symbol] }]));
      b.disabled = Boolean(checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked); b.addEventListener('click', action); return b;
    }
    function editPrice(line) {
      if (!pricing.canNegotiate() || checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked) return;
      sourceLine = line;
      const partner = C.isPartner();
      priceLine = partner ? { ...line } : line;
      el('checkout-price-title').textContent = partner ? 'Editar preço' : 'Preço nesta venda';
      el('checkout-price-back').textContent = partner ? 'Cancelar' : 'Voltar';
      el('checkout-price-done').textContent = partner ? 'Aplicar preço' : 'Concluir';
      el('checkout-price-name').textContent = (!C.isPartner() && line.product.tire_size) || catalog.productTitle(line.product);
      el('checkout-price-reference').textContent = 'Preço oficial: ' + C.currency.format(line.referencePrice);
      el('checkout-price-image').replaceChildren(catalog.productImage(line.product));
      el('checkout-price-description').textContent = catalog.productDetails(line.product);
      el('checkout-price-official').textContent = C.currency.format(line.referencePrice);
      el('checkout-price-field').replaceChildren(pricing.priceEditor(priceLine, refreshPrice, { draft: partner }));
      refreshPrice(); priceDialog.showModal();
      const input = priceDialog.querySelector('input'); input.focus(); if (partner) input.select();
    }
    function refreshPrice() {
      const valid = priceLine?.negotiatedPrice != null && priceLine.negotiatedPrice > 0;
      el('checkout-price-error').hidden = valid; el('checkout-price-done').disabled = !valid;
      if (C.isPartner()) {
        const input = priceDialog.querySelector('input');
        input?.setAttribute('aria-invalid', String(!valid));
        if (input) { if (valid) input.removeAttribute('aria-describedby'); else input.setAttribute('aria-describedby', 'checkout-price-error'); }
      }
      const summary = el('checkout-price-difference');
      summary.hidden = !valid;
      if (valid) {
        const cents = Math.round(priceLine.referencePrice * 100) - Math.round(priceLine.negotiatedPrice * 100);
        summary.textContent = cents > 0 ? 'Redução de ' + C.currency.format(cents / 100)
          : cents < 0 ? 'Acréscimo de ' + C.currency.format(-cents / 100) : 'Preço oficial mantido';
      }
    }
    function tireStock(product) {
      const stock = node('div', '', 'pc-line-stock');
      stock.appendChild(C.createSvg([{ d: 'M4 7 12 3l8 4-8 4-8-4Zm0 0v10l8 4 8-4V7M12 11v10' }]));
      if (product.stock_tracked === false) {
        stock.appendChild(node('span', 'Sem controle de estoque'));
      } else if (Number.isInteger(product.stock_quantity) && product.stock_quantity >= 0) {
        stock.append(node('span', 'Disponíveis na loja'), node('strong', product.stock_quantity + ' un.'));
      } else {
        stock.appendChild(node('span', 'Estoque não informado'));
      }
      return stock;
    }
    function cartLine(line) {
      const product = line.product, card = node('article', '', 'co-line'); card.dataset.productId = product.product_id;
      card.dataset.quantity = String(line.quantity);
      const image = catalog.productImage(product);
      const partnerTire = C.isPartner() && product.product_type === 'tire';
      const brand = partnerTire && C.catalogBrandLogo?.(product.brand);
      if (brand) {
        const logo = node('img', '', 'pc-brand'); logo.src = brand; logo.alt = '';
        logo.addEventListener('error', () => logo.remove(), { once: true });
        image.prepend(logo);
      }
      card.appendChild(image);
      const body = node('div', '', 'co-line-body');
      const title = partnerTire && product.tire_size ? 'Pneu ' + product.tire_size : product.tire_size || product.product_name;
      body.append(node('strong', title, 'co-line-title'), node('small', catalog.productDetails(product), 'co-line-meta'));
      const remove = button('Remover ' + catalog.productTitle(product), 'co-remove', () => changeQuantity(product, -line.quantity), 'trash');
      const unit = line.negotiatedPrice == null ? 'Corrigir preço' : C.currency.format(line.negotiatedPrice);
      const partner = C.isPartner();
      const price = button((partner ? 'Editar' : 'Alterar') + ' preço de ' + catalog.productTitle(product), 'co-line-price', () => editPrice(line));
      let rate = price;
      if (partner) {
        price.replaceChildren(C.createSvg([
          { d: 'M20.5 7.5V4.3a1.8 1.8 0 0 0-1.8-1.8H13L2.5 13a1.6 1.6 0 0 0 0 2.3l5.8 5.8a1.6 1.6 0 0 0 2.3 0l2-2' },
          { tag: 'circle', cx: '16.4', cy: '6.5', r: '1', fill: 'currentColor', stroke: 'none' },
          { d: 'm13.5 15.3 6.6-6.6 2.3 2.3-6.6 6.6-3.3 1Z', fill: 'currentColor', 'stroke-width': '1' },
        ]));
        price.title = 'Editar preço'; remove.title = 'Remover item';
        const actions = node('div', '', 'pc-line-actions');
        if (pricing.canNegotiate()) actions.appendChild(price);
        actions.appendChild(remove);
        const unitPrice = node('span', '', 'pc-unit-price');
        unitPrice.append(node('small', 'Preço unitário'), node('b', unit));
        rate = node('div', '', 'pc-line-rate'); rate.append(unitPrice, actions);
      } else {
        price.textContent = '';
        price.append(node('b', unit), node('span', '/ un.'), C.createSvg([{ d: icons.pencil }]));
      }
      const footer = node('div', '', 'co-line-footer'), stepper = node('div', '', 'co-stepper');
      const minus = button('Diminuir quantidade de ' + catalog.productTitle(product), '', () => changeQuantity(product, -1)); minus.textContent = '−';
      const plus = button('Aumentar quantidade de ' + catalog.productTitle(product), '', () => changeQuantity(product, 1)); plus.textContent = '+';
      plus.disabled = Boolean(checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked) || product.sellable === false || line.quantity >= (product.product_type === 'service' || product.stock_tracked === false ? 50 : Number(product.stock_quantity || 0));
      stepper.append(minus, node('span', String(line.quantity)), plus);
      const amount = node('strong', line.negotiatedPrice == null ? '—' : C.currency.format(line.quantity * line.negotiatedPrice), 'co-line-total');
      if (partner) {
        const subtotal = node('div', '', 'pc-line-subtotal');
        const qty = node('div', '', 'pc-line-quantity');
        qty.append(node('small', 'Quantidade'), stepper);
        subtotal.append(node('small', 'Subtotal do item'), amount); footer.append(qty, subtotal);
      } else footer.append(stepper, amount);
      body.appendChild(rate);
      if (partnerTire) body.appendChild(tireStock(product));
      body.appendChild(footer); card.appendChild(body);
      if (!partner) card.appendChild(remove);
      return card;
    }
    function render() {
      const total = pricing.cartTotals(), count = total.quantity + (total.quantity === 1 ? ' item' : ' itens');
      const focused = document.activeElement, focusedCard = focused?.closest('.co-line'), index = focusedCard ? Array.from(focusedCard.querySelectorAll('button')).indexOf(focused) : -1;
      rows.replaceChildren(...Array.from(checkout.cart.values(), cartLine));
      if (focusedCard && index >= 0) {
        const replacement = Array.from(rows.children).find(row => row.dataset.productId === focusedCard.dataset.productId);
        (replacement?.querySelectorAll('button')[index] || el('checkout-add-item')).focus({ preventScroll: true });
      }
      el('checkout-empty-cart').hidden = total.quantity > 0;
      if (!C.isPartner()) {
        el('checkout-empty-cart').querySelector('strong').textContent = 'Comece uma venda';
        el('checkout-empty-cart').querySelector('p').textContent = 'Adicione pneus ou serviços.';
        document.querySelector('.co-heading p').textContent = total.quantity ? 'Venda em andamento' : 'Nova venda';
      }
      el('checkout-picker-count').textContent = count + ' na venda';
      el('checkout-picker-total').textContent = total.valid ? C.currency.format(total.total) : 'Revise os preços';
      el('checkout-customer-caption').textContent = checkout.customerName === 'Cliente Balcão' ? 'Identifique se desejar' : 'Cliente identificado';
      const locked = Boolean(checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked);
      ['checkout-add-item', 'checkout-customer-button'].forEach(id => { el(id).disabled = locked; });
      document.querySelectorAll('[data-payment], #checkout-review-content input, #checkout-review-content button').forEach(input => { input.disabled = locked; });
    }
    function close() { picker.close(); priceDialog.close(); }
    el('checkout-add-item').addEventListener('click', function () {
      if (checkout.busy) return;
      picker.showModal(); void C.loadCatalog();
    });
    ['checkout-picker-close', 'checkout-picker-done'].forEach(id => el(id).addEventListener('click', () => picker.close()));
    picker.addEventListener('click', event => { if (event.target === picker) picker.close(); });
    el('checkout-price-done').addEventListener('click', function () {
      if (!C.isPartner() || !pricing.canNegotiate()) { priceDialog.close(); return; }
      if (!sourceLine || !priceLine || !(priceLine.negotiatedPrice > 0) || checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked) return;
      if (checkout.cart.get(sourceLine.product.product_id) !== sourceLine) { priceDialog.close(); return; }
      if (sourceLine.negotiatedPrice !== priceLine.negotiatedPrice) {
        sourceLine.negotiatedPrice = priceLine.negotiatedPrice; checkout.idempotencyKey = null;
        C.checkoutRuntime.renderCart();
      }
      priceDialog.close();
    });
    ['checkout-price-close', 'checkout-price-back'].forEach(id => el(id).addEventListener('click', () => priceDialog.close()));
    priceDialog.addEventListener('close', () => {
      const id = sourceLine?.product.product_id;
      sourceLine = null; priceLine = null; el('checkout-price-field').replaceChildren();
      if (C.isPartner() && id && !priceDialog.open && (document.activeElement === document.body || priceDialog.contains(document.activeElement))) {
        const trigger = Array.from(rows.children).find(row => row.dataset.productId === id)?.querySelector('.co-line-price');
        if (trigger?.getClientRects().length) trigger.focus({ preventScroll: true });
      }
    });
    return { render, close };
  };
}());
