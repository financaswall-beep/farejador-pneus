(function () {
  'use strict';
  const C = window.Caixa, runtime = C.checkoutRuntime;
  const checkout = runtime.state, ui = runtime.ui;
  const pendingMessage = 'Não foi possível confirmar se a venda entrou. Toque em Verificar venda antes de refazer.';
  const partnerMessage = 'Toque em Verificar venda. Se a venda não constar, o app repetirá o mesmo envio.';

  const recovery = window.FarejadorSaleRecovery;
  const panel = C.elements.cashPanel?.querySelector('#checkout-recovery');
  const verify = panel?.querySelector('#checkout-verify');
  const rebuild = panel?.querySelector('#checkout-rebuild');

  function renderRecovery() {
    if (!panel) return;
    const store = checkout.recovery;
    panel.hidden = !(store && (checkout.recoveryBlocked || checkout.pendingAttempt?.lookupOnly));
    if (panel.hidden) return;
    const failed = checkout.recoveryBlocked;
    panel.querySelector('p').textContent = failed
      ? 'Não foi possível acessar a tentativa neste navegador. Confira com o responsável e verifique o armazenamento antes de continuar.'
      : store.missing ? 'A venda não foi localizada. Confira o histórico com o responsável antes de refazer.'
        : 'A confirmação da venda anterior não chegou. Verifique o registro antes de iniciar outra venda.';
    verify.hidden = failed;
    verify.disabled = checkout.busy;
    verify.textContent = checkout.busy ? 'Verificando…' : 'Verificar venda';
    rebuild.hidden = failed || !store.missing;
    rebuild.disabled = checkout.busy;
  }
  verify?.addEventListener('click', () => { void confirmSale(); });
  rebuild?.addEventListener('click', () => {
    const store = checkout.recovery;
    if (checkout.busy || !store?.missing || !checkout.pendingAttempt?.lookupOnly
        || C.checkoutSessionChanged(C.sessionFingerprint())) return;
    // Mesmo depois da conferência manual, o próximo envio usa a chave original.
    store.refilling = true;
    checkout.pendingAttempt = null;
    renderRecovery();
    runtime.renderCart();
    void C.checkoutSellers.open();
  });
  C.renderCheckoutRecovery = renderRecovery;

  function restorePartner() {
    if (C.canModule?.('vendas') === false) return;
    const store = checkout.recovery = recovery?.bind(C.saleRecoveryScope, storageKey()) || { blocked: true };
    checkout.recoveryBlocked = store.blocked;
    if (store.key) {
      checkout.pendingAttempt = { lookupOnly: true, body: { idempotency_key: store.key } };
      C.showToast('Há uma venda aguardando conferência no Balcão.');
    }
    renderRecovery();
    runtime.renderCart();
  }

  function storageKey() {
    return '2w_checkout_attempt:' + JSON.stringify([C.scope(), C.slug(), C.stored(C.keys.user)]);
  }
  async function saveAttempt(body, store, current) {
    const attempt = { body: body, cart: Array.from(checkout.cart.entries()),
      payment: checkout.payment, customerName: checkout.customerName, customerPhone: checkout.customerPhone };
    if (body.seller_token_id) attempt.sellerName = checkout.seller.name;
    // Se o navegador não conseguir preservar a tentativa, não envia a venda.
    if (C.isPartner()) {
      await store.start(body.idempotency_key);
      if (!current()) return;
    } else sessionStorage.setItem(storageKey(), JSON.stringify(attempt));
    checkout.pendingAttempt = attempt;
    return attempt;
  }
  function restoreAttempt() {
    if (C.isPartner()) { restorePartner(); return; }
    const saved = sessionStorage.getItem(storageKey());
    if (!saved) return;
    try {
      const attempt = JSON.parse(saved);
      if (!attempt.body?.idempotency_key || !Array.isArray(attempt.cart)) throw new Error('invalid_attempt');
      checkout.pendingAttempt = attempt;
      checkout.cart = new Map(attempt.cart);
      checkout.idempotencyKey = attempt.body.idempotency_key;
      checkout.payment = attempt.payment;
      checkout.customerName = attempt.customerName;
      checkout.customerPhone = attempt.customerPhone;
      ui.submitError.textContent = pendingMessage;
      runtime.renderCart();
      C.showToast('Há uma venda aguardando conferência. Toque em Verificar venda.');
    } catch (_) {
      checkout.recoveryBlocked = true;
      C.showToast('Não foi possível recuperar a tentativa. Confira a venda com o responsável antes de continuar.');
    }
  }
  async function finish(payload, key, saleSession) {
    if (saleSession !== C.sessionFingerprint()) return;
    if (C.isPartner()) checkout.recovery.clear(checkout.pendingAttempt.body.idempotency_key);
    else sessionStorage.removeItem(key);
    const seller = checkout.seller;
    checkout.seller = null;
    checkout.pendingAttempt = null;
    checkout.cart.clear(); checkout.idempotencyKey = null;
    C.elements.checkoutReviewModal.classList.add('hidden');
    runtime.renderCart();
    if (C.isPartner() && C.partnerHome?.currentTab() === 'partner-cash') {
      // A próxima venda começa sem os dados do cliente e do pagamento anterior.
      C.bindCheckoutSession(saleSession);
      if (seller || payload.found) {
        // A venda pertence ao histórico do colaborador e não entra em Minhas vendas do operador.
        void C.checkoutSellers.open();
        void C.loadCatalog();
        C.showToast(payload.status === 'cancelled' ? 'Esta venda já foi cancelada.'
          : payload.found ? 'Venda localizada. Não foi necessário registrar novamente.'
            : 'Venda registrada para ' + seller.name + '.');
        return;
      }
      C.state.weekOffset = 0;
      C.state.selectedSalesDay = null;
      if (C.canModule('minhas_vendas')) C.partnerHome.open('partner-sales', true);
      else {
        void C.checkoutSellers.open();
        void C.loadCatalog();
      }
    } else {
      await C.loadCatalog();
      if (!C.isPartner()) void C.loadSales();
      if (!C.isPartner() && payload.receipt) {
        C.elements.receiptModal.classList.remove('hidden');
        C.renderReceipt(payload.receipt);
      }
    }
    C.showToast(payload.status === 'cancelled' ? 'Esta venda já foi registrada e cancelada. Confira o histórico.'
      : 'Venda registrada, estoque baixado e financeiro atualizado.');
  }
  async function confirmSale() {
    if (checkout.busy || checkout.recoveryBlocked
      || (!checkout.pendingAttempt && (checkout.cart.size === 0 || !runtime.cartTotals().valid))) return;
    const saleSession = C.sessionFingerprint();
    if (C.checkoutSessionChanged(saleSession)) {
      C.resetCheckout(); C.showToast('A conta mudou. O carrinho anterior foi limpo.'); return;
    }
    const store = checkout.recovery;
    if (store && !checkout.pendingAttempt && !store.refilling && store.refresh()) {
      C.bindCheckoutSession(saleSession);
      return;
    }
    const current = () => saleSession === C.sessionFingerprint() && store === checkout.recovery;
    const key = storageKey(), recovering = Boolean(checkout.pendingAttempt || store?.refilling);
    checkout.busy = true;
    ui.submitError.textContent = ''; ui.confirmButton.disabled = true;
    ui.confirmButton.textContent = recovering ? 'VERIFICANDO…' : 'REGISTRANDO…';
    runtime.renderCart();
    renderRecovery();
    let response;
    try {
      if (!checkout.pendingAttempt) {
        checkout.idempotencyKey = store?.key || checkout.idempotencyKey || 'caixa-' + window.crypto.randomUUID();
        await saveAttempt(C.saleRequestBody(checkout, runtime.cartTotals()), store, current);
        if (!current()) return;
      }
      const attempt = checkout.pendingAttempt;
      if (recovering) {
        const lookup = C.operationPath('vendas/por-chave/', '/api/caixa/vendas/por-chave/')
          + encodeURIComponent(attempt.body.idempotency_key);
        if (store) store.missing = false;
        const checked = await C.authenticatedFetch(lookup, { cache: 'no-store' });
        const found = await C.json(checked);
        if (!checked.ok) throw new Error('verification_unavailable');
        if (!current()) return;
        if (store ? recovery.found(found) : found.found) { await finish(found, key, saleSession); return; }
        if (attempt.lookupOnly) { store.missing = true; return; }
      }
      // Após reload do parceiro, nunca envia automaticamente. A revisão é obrigatória.
      if (store && !store.allows(attempt.body.idempotency_key)) throw new Error('other_attempt');
      response = await C.authenticatedFetch(C.operationPath('vendas', '/api/caixa/vendas'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(attempt.body),
      });
      const payload = await C.json(response);
      if (!response.ok) throw new Error(payload.error || 'request_failed');
      if (!current()) return;
      if (store ? !recovery.confirmed(payload) : !payload.order_id) throw new Error('confirmation_missing');
      await finish(payload, key, saleSession);
    } catch (failure) {
      if (!current()) return;
      // Uma resposta perdida ou um conflito nunca libera outra chave. Se a consulta
      // não encontrou o pedido e o novo POST recusou vendedor ou preço, permita corrigir.
      const sellerRejected = checkout.seller && ['partner_sale_seller_forbidden', 'partner_sale_seller_ineligible'].includes(failure.message);
      const conflict = ['partner_sale_conflict', 'partner_sale_seller_immutable'].includes(failure.message);
      const priceRejected = C.isPartner() && ['partner_sale_price_forbidden', 'partner_sale_price_changed', 'partner_sale_price_missing'].includes(failure.message);
      const definitive = (!recovering || sellerRejected || priceRejected) && response && [400, 403, 404, 409, 422].includes(response.status)
        && !conflict && !/idempotency|confirmation_missing/.test(failure.message);
      if (definitive) {
        if (store) store.clear(checkout.pendingAttempt.body.idempotency_key);
        else sessionStorage.removeItem(key);
        checkout.pendingAttempt = null;
        if (sellerRejected) {
          checkout.idempotencyKey = null;
          checkout.seller = null;
          C.elements.checkoutReviewModal.classList.add('hidden');
          void C.checkoutSellers.open();
          C.showToast(runtime.submitErrorMessage(failure.message));
        }
        ui.submitError.textContent = runtime.submitErrorMessage(failure.message);
        void C.loadCatalog();
      } else if (checkout.pendingAttempt?.lookupOnly) {
        C.showToast('Consulta indisponível. Confira a venda com o responsável e tente verificar novamente.');
      } else if (store && !checkout.pendingAttempt && store.refresh()) {
        C.elements.checkoutReviewModal.classList.add('hidden');
        C.bindCheckoutSession(saleSession);
      } else if (conflict) ui.submitError.textContent = runtime.submitErrorMessage(failure.message);
      else if (checkout.pendingAttempt) ui.submitError.textContent = store ? partnerMessage : pendingMessage;
      else ui.submitError.textContent = 'Não foi possível salvar a tentativa neste navegador. A venda não foi enviada.';
    } finally {
      if (current()) {
        checkout.busy = false; ui.confirmButton.disabled = false;
        ui.confirmButton.textContent = checkout.pendingAttempt ? 'VERIFICAR VENDA' : 'CONFIRMAR VENDA';
        renderRecovery();
        runtime.renderCart();
      }
    }
  }
  C.confirmCheckoutSale = confirmSale;
  C.restoreCheckoutAttempt = restoreAttempt;
  Object.defineProperty(C, 'checkoutPendingMessage', { get: () => C.isPartner() ? partnerMessage : pendingMessage });
}());
