(function () {
  'use strict';

  const Caixa = window.Caixa;
  const elements = Caixa.elements;

  function canSwitchUnit() {
    const sale = Caixa.checkoutRuntime?.state;
    if (sale?.busy) return 'Aguarde a confirmação da venda para trocar de unidade.';
    if (sale?.pendingAttempt || sale?.recoveryBlocked || sale?.recovery?.refresh?.()) {
      return 'Há uma venda pendente de conferência. Verifique a venda nesta unidade antes de trocar.';
    }
    if (sale?.cart.size) return 'Conclua a venda ou retire os itens do carrinho antes de trocar de unidade.';
    if (elements.app.querySelector('dialog[open], .account-modal:not(.hidden)')) {
      return 'Feche a janela em uso antes de trocar de unidade.';
    }
    if (Caixa.isPartner()) {
      if (Caixa.partnerHome?.busy()) return 'Aguarde a conclusão da operação antes de trocar de unidade.';
      if (Caixa.partnerBuy?.state.cart.size) return 'Conclua o pedido ou esvazie o carrinho de compras antes de trocar de unidade.';
      if (Caixa.partnerStockForm?.isOpen() || elements.app.querySelector('#partner-home-screen .ps-store form')) {
        return 'Salve ou cancele a edição antes de trocar de unidade.';
      }
    } else {
      const purchase = Caixa.purchases?.state;
      if (purchase?.pending || purchase?.busy || Caixa.financeExpense?.pending()) {
        return 'Confira o lançamento pendente antes de trocar de unidade.';
      }
      if (Caixa.financeExpense?.hasDraft() || elements.app.querySelector('#purchase-wizard:not([hidden])')) {
        return 'Salve ou feche o lançamento antes de trocar de unidade.';
      }
      if (Caixa.marketing?.active() && (Caixa.marketing.busy() || Caixa.marketing.publisher.mpDirty)) {
        return 'Conclua a edição de marketing antes de trocar de unidade.';
      }
      if (Caixa.purchaseTrips?.blockNavigation() || Caixa.matrixDeliveries?.blockNavigation()
        || Caixa.financeClean?.blockNavigation() || Caixa.teamClean?.blockNavigation()
        || Caixa.profilePhoto?.blockNavigation()) return 'Aguarde a conclusão da operação antes de trocar de unidade.';
    }
    return true;
  }

  Caixa.mountUnitSwitcher = function () {
    if (!window.FarejadorUnits || !Caixa.token()) return;
    const partner = Caixa.isPartner(), session = Caixa.sessionFingerprint();
    window.FarejadorUnits.mount({
      anchor: partner ? document.getElementById('partner-home-store') : elements.operationUnitLabel,
      id: partner ? 'partner:' + Caixa.slug() : 'matrix',
      channel: 'operation',
      token: Caixa.token(),
      canSwitch: () => session === Caixa.sessionFingerprint() ? canSwitchUnit() : 'A conta mudou. Atualize a página.',
      clear(next) {
        if (session !== Caixa.sessionFingerprint()) return;
        // O reset remove o visual do parceiro. Cobrir a página antes de executá-lo.
        Caixa.unitTransition?.show(next?.store_name);
        Caixa.stopPhotoNotifications?.();
        Caixa.stopSystemNotifications?.();
        Caixa.clearSession();
      },
    });
  };

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    if (!elements.receiptModal.classList.contains('hidden')) Caixa.closeReceipt();
    else if (!elements.passwordModal.classList.contains('hidden')) Caixa.closePasswordModal();
    else if (!elements.helpModal.classList.contains('hidden')) Caixa.closeHelpModal();
  });

  // Entrada da mesma aba de /login. Um erro aqui não pode abrir outra conta já salva.
  function receiveOperationEntry() {
    const key = 'farejador_operation_entry';
    const raw = sessionStorage.getItem(key);
    if (raw === null) return null;
    sessionStorage.removeItem(key);
    const entry = JSON.parse(raw);
    if (entry?.channel !== 'operation' || entry.mode !== 'direct'
        || typeof entry.session_token !== 'string' || typeof entry.username !== 'string' || !entry.username
        || typeof entry.role !== 'string' || !entry.role || !entry.modules || typeof entry.modules !== 'object'
        || Array.isArray(entry.modules) || !(Date.parse(entry.expires_at) > Date.now())) {
      throw new Error('invalid_entry');
    }
    const matrix = entry.scope === 'matrix' && entry.workplace_id === 'matrix'
      && !entry.slug && /^cs_[a-f0-9]{64}$/.test(entry.session_token);
    const partner = entry.scope === 'partner' && typeof entry.slug === 'string'
      && /^[a-z0-9-]{1,80}$/.test(entry.slug) && entry.workplace_id === 'partner:' + entry.slug
      && /^ps_[a-f0-9]{64}$/.test(entry.session_token);
    if (!matrix && !partner) throw new Error('invalid_entry');

    Caixa.saveSession(entry);
    return entry;
  }

  async function start() {
    try {
      Caixa.applyPreferences();
      const entry = receiveOperationEntry();
      const current = Caixa.token();
      if (!current) return Caixa.showLogin('login');
      const response = await Caixa.authenticatedFetch(Caixa.operationPath('me', '/api/caixa/me'));
      const payload = await Caixa.json(response);
      if (current !== Caixa.token()) return;
      if (!response.ok || !payload?.role || !(payload.modules || payload.permissions)) {
        throw new Error('entry_rejected');
      }
      if (entry && (payload.role !== entry.role || (entry.scope === 'partner'
        ? payload.slug !== entry.slug || !payload.permissions
        : !payload.modules))) throw new Error('entry_rejected');
      Caixa.showSession(payload);
      // Manter a cobertura inclusive durante um redirecionamento para /login.
      Caixa.unitTransition?.finish();
    } catch (failure) {
      if (failure instanceof Error && failure.message === 'invalid_session') return;
      Caixa.showLogin();
    }
  }

  window.addEventListener('pagehide', event => {
    if (event.persisted) Caixa.unitTransition?.show();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) window.location.reload();
  });
  void start();
}());
