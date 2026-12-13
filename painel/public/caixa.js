(function () {
  'use strict';

  const Caixa = window.Caixa;
  const elements = Caixa.elements;
  let pendingTicket = '';

  function canSwitchUnit() {
    const sale = Caixa.checkoutRuntime?.state;
    if (sale?.busy) return 'Aguarde a confirmação da venda para trocar de unidade.';
    if (sale?.pendingAttempt || sale?.recoveryBlocked) {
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

  function resetWorkplaceChooser() {
    pendingTicket = '';
    elements.workplaceList.replaceChildren();
    elements.workplaceError.textContent = '';
    elements.workplaceChooser.classList.add('hidden');
    elements.form.classList.remove('hidden');
  }

  function completeLogin(payload) {
    // O formulário legado não deve herdar uma autorização da entrada comum.
    sessionStorage.removeItem('farejador_unified_entry');
    sessionStorage.removeItem('farejador_unit_access');
    Caixa.saveSession(payload);
    Caixa.showSession(payload);
  }

  function workplaceIcon(kind) {
    if (kind === 'matrix') {
      return Caixa.createSvg([
        { d: 'M5 21V4h14v17M9 8h1m4 0h1m-6 4h1m4 0h1m-6 4h1m4 0h1M3 21h18' },
      ]);
    }
    return Caixa.createSvg([
      { d: 'M4 10h16M5 10v10h14V10M3 6h18l-1 4H4L3 6Z' },
      { d: 'M9 20v-6h6v6' },
    ]);
  }

  function showWorkplaceChooser(payload) {
    pendingTicket = payload.ticket;
    elements.password.value = '';
    elements.form.classList.add('hidden');
    elements.workplaceChooser.classList.remove('hidden');
    elements.workplaceList.replaceChildren();
    (payload.workplaces || []).forEach(function (workplace) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'workplace-option';
      button.dataset.workplaceId = workplace.id;
      button.appendChild(workplaceIcon(workplace.kind));

      const copy = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = workplace.name;
      const subtitle = document.createElement('small');
      subtitle.textContent = workplace.kind === 'matrix' ? 'Matriz · Vendas' : 'Unidade parceira · ' + (workplace.role === 'owner' ? 'Proprietário' : 'Funcionário');
      copy.append(title, subtitle);
      button.appendChild(copy);
      button.appendChild(Caixa.createSvg([{ d: 'm9 18 6-6-6-6' }]));
      elements.workplaceList.appendChild(button);
    });
    const first = elements.workplaceList.querySelector('button');
    if (first) first.focus({ preventScroll: true });
  }

  async function chooseWorkplace(workplaceId) {
    const buttons = Array.from(elements.workplaceList.querySelectorAll('button'));
    buttons.forEach(function (button) { button.disabled = true; });
    elements.workplaceError.textContent = '';
    try {
      const response = await fetch('/api/caixa/login/escolher', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket: pendingTicket, workplace_id: workplaceId }),
      });
      const payload = await Caixa.json(response);
      if (!response.ok) throw new Error(payload.error || 'request_failed');
      completeLogin(payload);
    } catch (failure) {
      elements.workplaceError.textContent = Caixa.errorMessage(
        failure instanceof Error ? failure.message : 'request_failed',
      );
      buttons.forEach(function (button) { button.disabled = false; });
    }
  }

  elements.passwordToggle.addEventListener('click', function () {
    const visible = elements.password.type === 'text';
    elements.password.type = visible ? 'password' : 'text';
    elements.passwordToggle.setAttribute('aria-pressed', String(!visible));
    elements.passwordToggle.setAttribute('aria-label', visible ? 'Mostrar senha' : 'Ocultar senha');
    elements.password.focus({ preventScroll: true });
  });

  elements.form.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!elements.username.value.trim() || !elements.password.value) {
      elements.error.textContent = 'Preencha usuário e senha.';
      return;
    }
    Caixa.setBusy(true);
    elements.error.textContent = '';
    try {
      const response = await fetch('/api/caixa/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: elements.username.value.trim(),
          password: elements.password.value,
        }),
      });
      const payload = await Caixa.json(response);
      if (!response.ok) throw new Error(payload.error || 'request_failed');
      elements.password.value = '';
      if (payload.mode === 'choose') {
        showWorkplaceChooser(payload);
        return;
      }
      completeLogin(payload);
    } catch (failure) {
      elements.error.textContent = Caixa.errorMessage(
        failure instanceof Error ? failure.message : 'request_failed',
      );
    } finally {
      Caixa.setBusy(false);
    }
  });

  elements.workplaceList.addEventListener('click', function (event) {
    const button = event.target.closest('.workplace-option');
    if (!button || button.disabled) return;
    void chooseWorkplace(button.dataset.workplaceId || '');
  });

  elements.workplaceBack.addEventListener('click', function () {
    resetWorkplaceChooser();
    elements.username.focus({ preventScroll: true });
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    if (!elements.workplaceChooser.classList.contains('hidden')) {
      resetWorkplaceChooser();
      elements.username.focus({ preventScroll: true });
    } else if (!elements.receiptModal.classList.contains('hidden')) Caixa.closeReceipt();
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

    // O checkbox do app vem marcado por padrão e só vale para o formulário local.
    const remember = elements.remember.checked;
    elements.remember.checked = false;
    try {
      Caixa.saveSession(entry);
    } finally {
      elements.remember.checked = remember;
    }
    return entry;
  }

  async function start() {
    let entry;
    try {
      entry = receiveOperationEntry();
    } catch {
      try { Caixa.clearSession(); } catch { /* navegador sem armazenamento */ }
      Caixa.showLogin('Não foi possível validar a entrada. Entre novamente.');
      elements.username.focus({ preventScroll: true });
      return;
    }
    const current = Caixa.token();
    if (!current) {
      elements.username.focus({ preventScroll: true });
      return;
    }
    try {
      const response = await Caixa.authenticatedFetch(Caixa.operationPath('me', '/api/caixa/me'));
      if (!response.ok) throw new Error(entry ? 'entry_rejected' : 'invalid_session');
      const payload = await Caixa.json(response);
      if (entry && (payload.role !== entry.role || (entry.scope === 'partner'
        ? payload.slug !== entry.slug || !payload.permissions
        : !payload.modules))) throw new Error('entry_rejected');
      Caixa.showSession(payload);
    } catch (failure) {
      if (failure instanceof Error && failure.message === 'invalid_session') return;
      Caixa.clearSession();
      Caixa.showLogin('Sua sessão expirou. Entre novamente.');
      elements.username.focus({ preventScroll: true });
    }
  }

  Caixa.applyPreferences();
  void start().finally(() => Caixa.unitTransition?.finish());
}());
