(function () {
  'use strict';

  const Caixa = window.Caixa;

  function parseNegotiatedPrice(value) {
    let normalized = String(value || '').trim().replace(/R\$|\s/g, '');
    if (normalized.includes(',') && normalized.includes('.')) normalized = normalized.replace(/\./g, '');
    normalized = normalized.replace(',', '.');
    const price = Number(normalized);
    if (!Number.isFinite(price) || price <= 0 || price > 99_999_999.99) return null;
    const cents = Math.round(price * 100);
    if (Math.abs(price * 100 - cents) >= 1e-7) return null;
    return cents / 100;
  }

  Caixa.createCheckoutPricing = function (checkout, ui, productTitle, renderCart, catalogView) {
    function canNegotiate() {
      return !Caixa.isPartner() || Caixa.stored(Caixa.keys.role) === 'owner'
        || Caixa.canModule('negociar_preco') === true;
    }

    function cartTotals() {
      const fixedPrice = !checkout.pendingAttempt && !canNegotiate();
      let quantity = 0;
      let total = 0;
      let valid = true;
      checkout.cart.forEach(function (line) {
        quantity += line.quantity;
        const price = Number(line.negotiatedPrice);
        if (!Number.isFinite(price) || price <= 0 || (fixedPrice && price !== Number(line.referencePrice))) valid = false;
        else total += price * line.quantity;
      });
      return { quantity: quantity, total: Math.round(total * 100) / 100, valid: valid };
    }

    function updateReviewSummary() {
      const totals = cartTotals();
      const amount = ui.reviewContent.querySelector('[data-checkout-review-total]')
        || document.getElementById('checkout-review-total-slot')?.querySelector('[data-checkout-review-total]');
      if (amount) amount.textContent = totals.valid ? Caixa.currency.format(totals.total) : 'Revise os preços';
      ui.confirmButton.disabled = checkout.busy || !totals.valid || totals.quantity === 0;
      ui.submitError.textContent = totals.valid ? '' : 'Informe um preço negociado válido para todos os itens.';
    }

    function reviewRow(line) {
      const row = document.createElement('div'); row.className = 'checkout-review-line';
      row.dataset.quantity = String(line.quantity);
      const copy = document.createElement('span');
      const name = document.createElement('strong'); name.textContent = line.quantity + '× ' + (!Caixa.isPartner() && line.product.tire_size || productTitle(line.product));
      const description = document.createElement('small'); description.textContent = line.product.product_name;
      const partner = Caixa.isPartner();
      if (partner && catalogView) description.textContent = catalogView.productDetails(line.product);
      if (!Caixa.isPartner() && catalogView) {
        row.appendChild(catalogView.productImage(line.product));
        description.textContent = catalogView.productDetails(line.product);
      }
      const official = document.createElement('small'); official.className = 'checkout-reference-price';
      official.textContent = 'Preço oficial: ' + Caixa.currency.format(Number(line.referencePrice));
      const matrix = !Caixa.isPartner() && Boolean(catalogView);
      official.hidden = Number(line.negotiatedPrice) === Number(line.referencePrice);
      copy.append(name, description);
      if (!matrix) copy.appendChild(official);
      const editor = priceEditor(line, function () {
        amount.textContent = line.negotiatedPrice == null ? 'Preço inválido' : Caixa.currency.format(Number(line.negotiatedPrice) * line.quantity);
        official.hidden = Number(line.negotiatedPrice) === Number(line.referencePrice);
      });
      const amount = document.createElement('strong'); amount.className = 'checkout-negotiated-total';
      amount.textContent = Caixa.currency.format(Number(line.negotiatedPrice) * line.quantity);
      row.append(copy, editor);
      if (matrix) row.appendChild(official);
      if (partner) {
        const group = document.createElement('div'); group.className = 'review-item-amount';
        const caption = document.createElement('small'); caption.textContent = 'Subtotal';
        group.append(caption, amount); row.appendChild(group);
        const fieldLabel = editor.querySelector('.checkout-negotiated-label');
        if (fieldLabel) fieldLabel.textContent = 'Preço unitário';
      } else row.appendChild(amount);
      return row;
    }

    function priceEditor(line, changed = function () {}, { draft = false } = {}) {
      const editor = document.createElement('label'); editor.className = 'checkout-negotiated-price';
      const label = document.createElement('span'); label.className = 'checkout-negotiated-label'; label.textContent = 'Preço nesta venda';
      const field = document.createElement('span'); field.className = 'checkout-negotiated-field';
      if (!canNegotiate()) {
        const price = document.createElement('b');
        price.textContent = Caixa.currency.format(Number(line.negotiatedPrice));
        field.appendChild(price); editor.append(label, field);
        return editor;
      }
      const currency = document.createElement('b'); currency.textContent = 'R$';
      const input = document.createElement('input');
      input.disabled = Boolean(checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked);
      input.type = 'text'; input.inputMode = 'decimal'; input.autocomplete = 'off';
      input.maxLength = 12; input.size = 8;
      input.value = line.negotiatedPrice == null ? '' : Number(line.negotiatedPrice).toFixed(2).replace('.', ',');
      input.setAttribute('aria-label', 'Preço negociado de ' + productTitle(line.product));
      field.append(currency, input); editor.append(label, field);
      if (!Caixa.isPartner() && Caixa.createSvg) field.appendChild(Caixa.createSvg([{ d: 'm15 4 5 5M4 20l5-1L21 7l-5-5L4 14v6Z' }]));
      input.addEventListener('input', function () {
        if (!canNegotiate() || checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked) return;
        const price = parseNegotiatedPrice(input.value);
        line.negotiatedPrice = price;
        if (!draft) checkout.idempotencyKey = null;
        input.classList.toggle('invalid', price == null);
        changed();
        if (!draft) { updateReviewSummary(); renderCart(); }
      });
      input.addEventListener('blur', function () {
        if (line.negotiatedPrice != null) input.value = Number(line.negotiatedPrice).toFixed(2).replace('.', ',');
      });
      return editor;
    }

    return { canNegotiate, cartTotals: cartTotals, reviewRow: reviewRow, priceEditor: priceEditor, updateReviewSummary: updateReviewSummary };
  };
}());
