(function () { 'use strict';
  const Caixa = window.Caixa = window.Caixa || {};
  const keys = {
    token: '2w_caixa_token', name: '2w_caixa_nome', user: '2w_caixa_usuario',
    scope: '2w_caixa_escopo', slug: '2w_caixa_unidade_slug',
    store: '2w_caixa_unidade_nome',
    role: '2w_caixa_papel',
    modules: '2w_caixa_modulos',
    notifications: '2w_caixa_notificacoes', compact: '2w_caixa_compacto',
  };
  const byId = function (id) { return document.getElementById(id); };
  const elements = {
    form: byId('caixa-login-form'),
    workplaceChooser: byId('workplace-chooser'),
    workplaceList: byId('workplace-list'),
    workplaceError: byId('workplace-error'),
    workplaceBack: byId('workplace-back'),
    username: byId('caixa-username'),
    password: byId('caixa-password'),
    remember: byId('caixa-remember'),
    submit: byId('caixa-submit'),
    error: byId('caixa-login-error'),
    loginView: byId('login-view'),
    sessionView: byId('session-view'),
    sessionName: byId('session-name'),
    profileUsername: byId('profile-username'),
    operatorLabel: byId('operator-label'),
    appHeadingTitle: byId('app-heading-title'),
    operationUnitLabel: byId('operation-unit-label'),
    profileInitials: byId('profile-initials'),
    profileMetricSales: byId('profile-metric-sales'),
    profileMetricRevenue: byId('profile-metric-revenue'),
    notificationsToggle: byId('notifications-toggle'),
    compactToggle: byId('compact-toggle'),
    passwordModal: byId('password-modal'),
    helpModal: byId('help-modal'),
    passwordForm: byId('password-change-form'),
    currentPassword: byId('current-password'),
    newPassword: byId('new-password'),
    confirmPassword: byId('confirm-password'),
    passwordChangeError: byId('password-change-error'),
    passwordChangeSubmit: byId('password-change-submit'),
    logout: byId('caixa-logout'),
    passwordToggle: byId('password-toggle'),
    app: document.querySelector('.caixa-app'),
    cashPanel: byId('cash-panel'),
    salesPanel: byId('sales-panel'), pickupsPanel: byId('pickups-panel'), catalogPanel: byId('operation-catalog-panel'),
    deliveriesPanel: byId('deliveries-panel'),
    financePanel: byId('finance-panel'), notificationsPanel: byId('notifications-panel'),
    profilePanel: byId('profile-panel'),
    salesSearch: byId('sales-search-input'),
    searchClear: byId('sales-search-clear'),
    salesList: byId('sales-list'),
    salesLoading: byId('sales-loading'), salesError: byId('sales-error'),
    salesEmpty: byId('sales-empty'),
    salesResultCount: byId('sales-result-count'),
    salesListTitle: byId('sales-list-title'),
    weeklySummary: byId('weekly-summary'),
    weeklyPrev: byId('weekly-prev'),
    weeklyNext: byId('weekly-next'),
    weeklyRange: byId('weekly-range'),
    weeklyWeekState: byId('weekly-week-state'),
    weeklyTotal: byId('weekly-total'),
    weeklySummaryTitle: byId('weekly-summary-title'),
    weeklyTotalLabel: byId('weekly-total-label'),
    weeklyReference: byId('weekly-reference'),
    weeklyReferenceValue: byId('weekly-reference-value'),
    weeklyGrid: byId('weekly-grid'),
    weeklyBars: byId('weekly-bars'),
    weeklyClearDay: byId('weekly-clear-day'),
    weeklySalesCount: byId('weekly-sales-count'),
    weeklyItemsCount: byId('weekly-items-count'),
    weeklyTicket: byId('weekly-ticket'),
    weeklyCommission: byId('weekly-commission'),
    weeklyDetailPeriod: byId('weekly-detail-period'),
    weeklyPix: byId('weekly-pix'),
    weeklyCard: byId('weekly-card'),
    weeklyCash: byId('weekly-cash'),
    weeklyOther: byId('weekly-other'),
    weeklyDetailTotal: byId('weekly-detail-total'),
    receiptModal: byId('receipt-modal'),
    customerModal: byId('checkout-customer-modal'),
    checkoutReviewModal: byId('checkout-review-modal'),
    receiptContent: byId('receipt-content'),
    toast: byId('app-toast'),
  };
  const state = {
    weekOffset: 0,
    selectedSalesDay: null,
    salesPayload: null,
    searchTimer: 0,
    salesRequest: null,
    toastTimer: 0,
  };
  const currency = new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
  const dateTime = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Sao_Paulo',
  });
  function token() {
    return sessionStorage.getItem(keys.token) || localStorage.getItem(keys.token) || '';
  }
  function stored(key) {
    return sessionStorage.getItem(key) || localStorage.getItem(key) || '';
  }
  function sessionFingerprint() {
    const currentToken = token();
    if (!currentToken) return '';
    return [currentToken, scope(), slug(), stored(keys.user)].join('|');
  }
  function clearSession() {
    window.FarejadorUnits?.unmount();
    Caixa.matrixDeliveries?.reset();
    Caixa.matrixCatalogMetal?.reset();
    Caixa.matrixStock?.reset();
    if (Caixa.matrixPickups) Caixa.matrixPickups.reset();
    if (Caixa.partnerHome) Caixa.partnerHome.reset();
    if (Caixa.chat) Caixa.chat.reset();
    if (Caixa.financeMatrix) Caixa.financeMatrix.reset();
    Caixa.marketing?.reset(); Caixa.teamClean?.reset(); Caixa.profilePhoto?.reset();
    if (Caixa.purchases) Caixa.purchases.reset();
    if (Caixa.resetCheckout) Caixa.resetCheckout();
    if (Caixa.resetSales) Caixa.resetSales();
    const partnerSlug = stored(keys.slug);
    if (partnerSlug) {
      sessionStorage.removeItem('farejador_partner_token_' + partnerSlug);
      localStorage.removeItem('farejador_partner_token_' + partnerSlug);
    }
    [keys.token, keys.name, keys.user, keys.scope, keys.slug, keys.store, keys.role, keys.modules].forEach(function (key) {
      sessionStorage.removeItem(key);
      localStorage.removeItem(key);
    });
  }
  function saveSession(payload) {
    clearSession();
    const storage = elements.remember.checked ? localStorage : sessionStorage;
    storage.setItem(keys.token, payload.session_token);
    storage.setItem(keys.name, payload.display_name || 'Operador');
    storage.setItem(keys.user, payload.username || elements.username.value.trim());
    storage.setItem(keys.scope, payload.scope || 'matrix');
    storage.setItem(keys.store, payload.store_name || (payload.scope === 'partner' ? 'Unidade parceira' : 'Matriz'));
    storage.setItem(keys.role, payload.role || 'vendedor');
    storage.setItem(keys.modules, JSON.stringify(payload.modules || { vendas: true }));
    if (payload.slug) storage.setItem(keys.slug, payload.slug);
    if (payload.scope === 'partner' && payload.slug) {
      storage.setItem('farejador_partner_token_' + payload.slug, payload.session_token);
    }
  }
  function scope() { return stored(keys.scope) || 'matrix'; }
  function slug() { return stored(keys.slug); }
  function isPartner() { return scope() === 'partner' && Boolean(slug()); }
  function operationPath(resource, matrixPath) {
    if (isPartner()) return '/parceiro/' + encodeURIComponent(slug()) + '/api/' + resource;
    return matrixPath || '/api/caixa/' + resource;
  }

  function firstName(value) {
    return String(value || 'Operador').trim().split(/\s+/)[0] || 'Operador';
  }

  function showSession(payload, legacyUserName) {
    const data = typeof payload === 'object' && payload !== null
      ? payload : { display_name: payload, username: legacyUserName };
    if (Caixa.syncSessionMetadata) Caixa.syncSessionMetadata(data);
    const name = data.display_name || stored(keys.name) || 'Operador';
    const unitName = data.store_name || data.unit_name || stored(keys.store) || 'Matriz';
    elements.sessionName.textContent = name;
    elements.operatorLabel.textContent = firstName(name);
    elements.profileInitials.textContent = Caixa.profileInitials(name);
    elements.profileUsername.textContent = data.username || stored(keys.user) || '—';
    const role = stored(keys.role); const courier = role === 'entregador';
    byId('profile-role-label').textContent = role === 'owner' ? 'Proprietário' : role === 'admin' ? 'Administrador' : courier ? 'Entregador da Matriz' : 'Operador de Caixa';
    byId('profile-sales-summary').classList.toggle('hidden', courier);
    elements.operationUnitLabel.textContent = unitName;
    elements.sessionView.dataset.scope = scope();
    if (Caixa.isPartner() && Caixa.partnerHome) Caixa.partnerHome.start(data);
    if (Caixa.bindCheckoutSession) Caixa.bindCheckoutSession(sessionFingerprint());
    elements.loginView.classList.add('hidden');
    elements.sessionView.classList.remove('hidden');
    elements.app.classList.add('is-authenticated');
    if (Caixa.canModule && !Caixa.canModule('vendas')) {
      if (Caixa.stopPhotoNotifications) Caixa.stopPhotoNotifications();
    } else if (Caixa.startPhotoNotifications) Caixa.startPhotoNotifications();
    if (Caixa.startSystemNotifications) Caixa.startSystemNotifications();
    if (Caixa.applyModuleNavigation) Caixa.applyModuleNavigation();
    const initialTab = Caixa.initialOperationTab ? Caixa.initialOperationTab() : 'cash';
    Caixa.showTab(initialTab);
    Caixa.mountUnitSwitcher?.();
    if (initialTab === 'sales') void Caixa.loadSales();
    else if (initialTab === 'catalog' && Caixa.loadOperationCatalog) void Caixa.loadOperationCatalog(); else if (initialTab === 'stock' && Caixa.loadStock) void Caixa.loadStock();
    else if (initialTab === 'pickups' && Caixa.loadPickups) void Caixa.loadPickups(); else if (initialTab === 'deliveries' && Caixa.loadDeliveries) void Caixa.loadDeliveries(); else if (initialTab === 'finance' && Caixa.loadFinance) void Caixa.loadFinance();
    else if (initialTab === 'cash') void Caixa.loadCatalog();
  }
  function showLogin(message) {
    window.FarejadorUnits?.unmount();
    if (Caixa.partnerHome) Caixa.partnerHome.reset();
    elements.sessionView.classList.add('hidden');
    elements.loginView.classList.remove('hidden');
    elements.receiptModal.classList.add('hidden');
    elements.customerModal.classList.add('hidden');
    elements.checkoutReviewModal.classList.add('hidden');
    elements.passwordModal.classList.add('hidden');
    elements.helpModal.classList.add('hidden');
    elements.app.classList.remove('is-authenticated');
    if (Caixa.stopPhotoNotifications) Caixa.stopPhotoNotifications();
    if (Caixa.stopSystemNotifications) Caixa.stopSystemNotifications();
    elements.error.textContent = message || '';
  }

  function errorMessage(code) {
    if (code === 'too_many_attempts') return 'Muitas tentativas. Aguarde alguns minutos.';
    if (code === 'invalid_credentials') return 'Usuário ou senha inválidos para a Operação da Loja.';
    if (code === 'ticket_invalid') return 'A escolha expirou. Entre novamente para continuar.';
    return 'Não foi possível entrar agora. Tente novamente.';
  }

  async function json(response) {
    return response.json().catch(function () { return {}; });
  }

  async function authenticatedFetch(url, options) {
    const headers = Object.assign({}, options && options.headers, {
      Authorization: 'Bearer ' + token(),
    });
    const response = await fetch(url, Object.assign({}, options, { headers: headers }));
    if (response.status === 401) {
      clearSession();
      showLogin('Sua sessão expirou. Entre novamente.');
      elements.username.focus({ preventScroll: true });
      throw new Error('invalid_session');
    }
    return response;
  }

  function setBusy(busy) {
    elements.submit.disabled = busy;
    elements.submit.querySelector('span').textContent = busy ? 'ENTRANDO…' : 'ENTRAR NA OPERAÇÃO';
  }

  function createSvg(paths, className) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.setAttribute('class', className);
    paths.forEach(function (definition) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', definition.tag || 'path');
      Object.keys(definition).forEach(function (key) {
        if (key !== 'tag') path.setAttribute(key, definition[key]);
      });
      svg.appendChild(path);
    });
    return svg;
  }

  function showToast(message) {
    window.clearTimeout(state.toastTimer);
    elements.toast.textContent = message;
    elements.toast.classList.remove('hidden');
    state.toastTimer = window.setTimeout(function () { elements.toast.classList.add('hidden'); }, 3200);
  }

  Object.assign(Caixa, {
    keys: keys,
    elements: elements,
    state: state,
    currency: currency,
    dateTime: dateTime,
    token: token,
    stored: stored,
    scope: scope,
    slug: slug,
    isPartner: isPartner,
    operationPath: operationPath,
    sessionFingerprint: sessionFingerprint,
    clearSession: clearSession,
    saveSession: saveSession,
    showSession: showSession,
    showLogin: showLogin,
    errorMessage: errorMessage,
    json: json,
    authenticatedFetch: authenticatedFetch,
    setBusy: setBusy,
    createSvg: createSvg,
    showToast: showToast,
  });
  let storageReloadTimer = 0;
  window.addEventListener('storage', function (event) {
    if (![keys.token, keys.user, keys.scope, keys.slug].includes(event.key)) return;
    window.clearTimeout(storageReloadTimer);
    storageReloadTimer = window.setTimeout(function () {
      if (Caixa.checkoutSessionChanged && Caixa.checkoutSessionChanged(sessionFingerprint())) {
        window.location.reload();
      }
    }, 80);
  });
}());
