(function () {
  'use strict';
  const C = window.Caixa, runtime = C.checkoutRuntime;
  const checkout = runtime.state, ui = runtime.ui;
  const pendingMessage = 'Não foi possível confirmar se a venda entrou. Toque em Verificar venda antes de refazer.';

  function storageKey() {
    return '2w_checkout_attempt:' + JSON.stringify([C.scope(), C.slug(), C.stored(C.keys.user)]);
  }
  function saveAttempt(body) {
    const attempt = { body: body, cart: Array.from(checkout.cart.entries()),
      payment: checkout.payment, customerName: checkout.customerName, customerPhone: checkout.customerPhone };
    if (body.seller_token_id) attempt.sellerName = checkout.seller.name;
    // Se o navegador não conseguir preservar a tentativa, não envia a venda.
    sessionStorage.setItem(storageKey(), JSON.stringify(attempt));
    checkout.pendingAttempt = attempt;
    return attempt;
  }
  function restoreAttempt() {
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
      if (C.isPartner() && attempt.body.seller_token_id) {
        checkout.seller = { id: attempt.body.seller_token_id, name: attempt.sellerName || 'Vendedor selecionado' };
      }
      ui.submitError.textContent = pendingMessage;
      runtime.renderCart();
      C.showToast('Há uma venda aguardando conferência. Toque em Verificar venda.');
    } catch (_) {
      checkout.recoveryBlocked = true;
      C.showToast('Não foi possível recuperar a tentativa. Confira a venda com o responsável antes de continuar.');
    }
  }
  async function finish(payload, key, saleSession) {
    sessionStorage.removeItem(key);
    if (saleSession !== C.sessionFingerprint()) return;
    const seller = checkout.seller;
    checkout.seller = null;
    checkout.pendingAttempt = null;
    checkout.cart.clear(); checkout.idempotencyKey = null;
    C.elements.checkoutReviewModal.classList.add('hidden');
    runtime.renderCart();
    if (C.isPartner() && C.partnerHome?.currentTab() === 'partner-cash') {
      // A próxima venda começa sem os dados do cliente e do pagamento anterior.
      C.bindCheckoutSession(saleSession);
      if (seller) {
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
    if (checkout.busy || checkout.recoveryBlocked || checkout.cart.size === 0 || !runtime.cartTotals().valid) return;
    const saleSession = C.sessionFingerprint();
    if (C.checkoutSessionChanged(saleSession)) {
      C.resetCheckout(); C.showToast('A conta mudou. O carrinho anterior foi limpo.'); return;
    }
    const key = storageKey(), recovering = Boolean(checkout.pendingAttempt);
    checkout.busy = true;
    ui.submitError.textContent = ''; ui.confirmButton.disabled = true;
    ui.confirmButton.textContent = recovering ? 'VERIFICANDO…' : 'REGISTRANDO…';
    runtime.renderCart();
    let response;
    try {
      if (!checkout.pendingAttempt) {
        checkout.idempotencyKey ||= 'caixa-' + window.crypto.randomUUID();
        saveAttempt(C.saleRequestBody(checkout, runtime.cartTotals()));
      }
      const attempt = checkout.pendingAttempt;
      if (recovering) {
        const lookup = C.operationPath('vendas/por-chave/', '/api/caixa/vendas/por-chave/')
          + encodeURIComponent(attempt.body.idempotency_key);
        const checked = await C.authenticatedFetch(lookup);
        const found = await C.json(checked);
        if (!checked.ok) throw new Error('verification_unavailable');
        if (saleSession !== C.sessionFingerprint()) return;
        if (found.found) { await finish(found, key, saleSession); return; }
      }
      // Mesmo corpo e mesma chave após timeout, reload ou troca de rede.
      response = await C.authenticatedFetch(C.operationPath('vendas', '/api/caixa/vendas'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(attempt.body),
      });
      const payload = await C.json(response);
      if (!response.ok) throw new Error(payload.error || 'request_failed');
      if (!payload.order_id) throw new Error('confirmation_missing');
      await finish(payload, key, saleSession);
    } catch (failure) {
      if (saleSession !== C.sessionFingerprint()) return;
      // Uma resposta perdida ou um conflito nunca libera outra chave. Se a consulta
      // não encontrou o pedido e o novo POST recusou o vendedor, permita corrigir.
      const sellerRejected = checkout.seller && ['partner_sale_seller_forbidden', 'partner_sale_seller_ineligible'].includes(failure.message);
      const conflict = ['partner_sale_conflict', 'partner_sale_seller_immutable'].includes(failure.message);
      const definitive = (!recovering || sellerRejected) && response && [400, 403, 404, 409, 422].includes(response.status)
        && !conflict && !/idempotency|confirmation_missing/.test(failure.message);
      if (definitive) {
        sessionStorage.removeItem(key); checkout.pendingAttempt = null;
        if (sellerRejected) {
          checkout.idempotencyKey = null;
          checkout.seller = null;
          C.elements.checkoutReviewModal.classList.add('hidden');
          void C.checkoutSellers.open();
          C.showToast(runtime.submitErrorMessage(failure.message));
        }
        ui.submitError.textContent = runtime.submitErrorMessage(failure.message);
        void C.loadCatalog();
      } else if (conflict) ui.submitError.textContent = runtime.submitErrorMessage(failure.message);
      else if (checkout.pendingAttempt) ui.submitError.textContent = pendingMessage;
      else ui.submitError.textContent = 'Não foi possível salvar a tentativa neste navegador. A venda não foi enviada.';
    } finally {
      if (saleSession === C.sessionFingerprint()) {
        checkout.busy = false; ui.confirmButton.disabled = false;
        ui.confirmButton.textContent = checkout.pendingAttempt ? 'VERIFICAR VENDA' : 'CONFIRMAR VENDA';
        runtime.renderCart();
      }
    }
  }
  C.confirmCheckoutSale = confirmSale;
  C.restoreCheckoutAttempt = restoreAttempt;
  C.checkoutPendingMessage = pendingMessage;
}());
