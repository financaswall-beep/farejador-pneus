(function () {
  'use strict';

  const Caixa = window.Caixa;
  const runtime = Caixa.checkoutRuntime;
  const checkout = runtime.state;
  const ui = runtime.ui;
  let checkoutSession = '';

  const field = document.getElementById('checkout-seller-field');
  const select = document.getElementById('checkout-seller');
  const operator = document.getElementById('partner-home-operator');
  let request = 0, sellers = [], previousLabel = '';

  function closeSellers() {
    request++;
    sellers = [];
    field.hidden = true;
    select.disabled = true;
    select.replaceChildren();
    if (previousLabel) operator.textContent = previousLabel;
    previousLabel = '';
  }

  function operatorName() {
    return Caixa.elements.sessionName.textContent || Caixa.stored(Caixa.keys.name) || 'Operador';
  }

  function option(id, name) {
    const item = document.createElement('option');
    item.value = id; item.textContent = name;
    select.appendChild(item);
  }

  function renderSellers() {
    select.replaceChildren();
    if (!sellers.length && !checkout.seller) { closeSellers(); return; }
    if (!['owner', 'gerente'].includes(operator.dataset.operationRole)) {
      if (!previousLabel) previousLabel = operator.textContent;
      operator.textContent = 'Operador: ' + operatorName();
    }
    option('', 'Eu · ' + operatorName());
    sellers.forEach(row => option(row.id, row.name));
    // Um rascunho ou uma tentativa pendente nunca muda silenciosamente de vendedor.
    if (checkout.seller && !sellers.some(row => row.id === checkout.seller.id)) {
      option(checkout.seller.id, checkout.seller.name);
    }
    field.hidden = false;
    select.value = checkout.seller?.id || '';
    syncSellers();
  }

  function syncSellers() {
    select.disabled = Boolean(field.hidden || checkout.busy || checkout.pendingAttempt || checkout.recoveryBlocked);
  }

  async function openSellers() {
    closeSellers();
    if (!Caixa.isPartner() || !Caixa.canModule('vendas') || checkout.recoveryBlocked) return;
    if (checkout.seller) renderSellers();
    if (checkout.pendingAttempt) return;
    const ticket = ++request, session = Caixa.sessionFingerprint();
    try {
      const data = await Caixa.partnerData.api('vendas/vendedores', { cache: 'no-store' });
      if (ticket !== request || session !== Caixa.sessionFingerprint() || checkout.pendingAttempt) return;
      if (data.can_assign === true && Array.isArray(data.sellers)) {
        sellers = data.sellers.filter(row => row?.id && row.name);
        renderSellers();
      }
    } catch (_) {
      if (ticket === request && session === Caixa.sessionFingerprint() && checkout.seller) {
        Caixa.showToast('Não foi possível atualizar os vendedores. Confira a atribuição na revisão.');
      }
    }
  }

  select.addEventListener('change', () => {
    if (select.disabled || field.hidden || checkoutSessionChanged(Caixa.sessionFingerprint())) return;
    const next = sellers.find(row => row.id === select.value);
    if (select.value && !next) return;
    checkout.seller = next || null;
    checkout.idempotencyKey = null;
    renderSellers();
  });

  Caixa.checkoutSellers = { open: openSellers, close: closeSellers, sync: syncSellers, operatorName };

  function selectDefault(buttons, dataKey, expected, ariaAttribute) {
    buttons.forEach(function (button) {
      const active = button.dataset[dataKey] === expected;
      button.classList.toggle('active', active);
      button.setAttribute(ariaAttribute, String(active));
    });
  }

  function resetCheckout() {
    runtime.close();
    closeSellers();
    checkout.seller = null;
    ui.reviewContent.replaceChildren();
    if (checkout.request) checkout.request.abort();
    window.clearTimeout(checkout.searchTimer);
    checkout.type = 'tire';
    checkout.products = [];
    checkout.cart.clear();
    checkout.payment = 'pix';
    checkout.customerName = 'Cliente Balcão';
    checkout.customerPhone = '';
    checkout.idempotencyKey = null;
    checkout.busy = false;
    checkout.pendingAttempt = null;
    checkout.recovery = null;
    Caixa.renderCheckoutRecovery?.();
    checkout.recoveryBlocked = false;
    checkout.request = null;
    ui.search.value = '';
    ui.searchClear.classList.add('hidden');
    ui.submitError.textContent = '';
    ui.confirmButton.disabled = false;
    ui.confirmButton.textContent = 'CONFIRMAR VENDA';
    selectDefault(ui.typeButtons, 'catalogType', 'tire', 'aria-pressed');
    selectDefault(ui.paymentButtons, 'payment', 'pix', 'aria-checked');
    Caixa.elements.customerModal.classList.add('hidden');
    Caixa.elements.checkoutReviewModal.classList.add('hidden');
    runtime.renderCatalog([]);
    runtime.renderCart();
    checkoutSession = '';
  }

  function bindCheckoutSession(fingerprint) {
    resetCheckout();
    checkoutSession = fingerprint;
    if (Caixa.restoreCheckoutAttempt) Caixa.restoreCheckoutAttempt();
  }

  function checkoutSessionChanged(fingerprint) {
    return !checkoutSession || checkoutSession !== fingerprint;
  }

  Object.assign(Caixa, {
    resetCheckout: resetCheckout,
    bindCheckoutSession: bindCheckoutSession,
    checkoutSessionChanged: checkoutSessionChanged,
  });
}());
