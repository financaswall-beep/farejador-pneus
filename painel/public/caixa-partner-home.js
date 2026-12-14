(function () {
  'use strict';
  const C = window.Caixa;
  const id = name => document.getElementById('partner-home-' + name);
  const panel = id('panel');
  let active = false;
  let tab = 'partner-home';
  let viewportLocked = false;
  function updateViewport() {
    const viewport = window.visualViewport;
    // O zoom continua sob controle do navegador; não encolha o layout durante o gesto.
    if (!viewportLocked || (viewport && viewport.scale !== 1)) return;
    const height = viewport?.height || window.innerHeight;
    if (!Number.isFinite(height) || height <= 0) return;
    document.documentElement.style.setProperty('--partner-ios-height', height + 'px');
    document.documentElement.style.setProperty('--partner-ios-top', Math.max(0, viewport?.offsetTop || 0) + 'px');
  }
  function syncViewport(enabled) {
    const nav = window.navigator;
    const ios = /iPhone|iPad|iPod/.test(nav?.userAgent || '')
      || (nav?.platform === 'MacIntel' && nav.maxTouchPoints > 1);
    const locked = enabled && ios;
    if (locked === viewportLocked) return;
    viewportLocked = locked;
    document.documentElement.classList.toggle('partner-ios-locked', locked);
    const listener = locked ? 'addEventListener' : 'removeEventListener';
    window[listener]('resize', updateViewport);
    window.visualViewport?.[listener]('resize', updateViewport);
    window.visualViewport?.[listener]('scroll', updateViewport);
    if (locked) { window.scrollTo(0, 0); updateViewport(); }
    else {
      document.documentElement.style.removeProperty('--partner-ios-height');
      document.documentElement.style.removeProperty('--partner-ios-top');
    }
  }
  // Monta os mesmos elementos e listeners do caixa, devolvendo-os quando o parceiro sai.
  let cashSlots = null;
  function renderCash() {
    if (cashSlots || !C.canModule('vendas')) return;
    const page = C.partnerUI.section('Balcão');
    page.children[0].appendChild(C.partnerUI.node('p', 'Nova venda', 'ph-counter-subtitle'));
    const cashPanel = C.elements.cashPanel;
    const bar = document.querySelector('.co-checkout-bar');
    const seller = document.getElementById('checkout-seller-field');
    cashSlots = [cashPanel, bar, seller].map(element => {
      const slot = document.createComment('caixa');
      element.before(slot);
      (element === seller ? page.children[0] : page).appendChild(element);
      return { slot, element };
    });
    cashPanel.classList.remove('hidden');
    C.partnerUI.mount(page, 'partner-cash');
    C.partnerUI.root.scrollTop = 0;
    void C.checkoutSellers?.open();
  }
  function leaveCash() {
    if (!cashSlots) return;
    C.checkoutSellers?.close();
    cashSlots.forEach(({ slot, element }) => slot.replaceWith(element));
    cashSlots = null;
    C.elements.cashPanel.classList.add('hidden');
    C.elements.customerModal.classList.add('hidden');
    C.elements.checkoutReviewModal.classList.add('hidden');
  }
  function busy() { return C.checkoutRuntime?.state?.busy || C.partnerPhoto.busy() || C.partnerPickups.busy() || C.partnerDeliveries.busy() || C.partnerWaiting.busy() || C.partnerStock.busy() || C.partnerProfile?.busy() || C.partnerStore.busy() || C.partnerBuy.busy(); }
  function renderConnection() {
    const online = window.navigator?.onLine !== false;
    id('connection').dataset.state = online ? 'online' : 'offline';
    id('connection').setAttribute('aria-label', online ? 'Dispositivo online' : 'Dispositivo offline');
    id('connection').title = online ? 'Dispositivo online' : 'Dispositivo offline';
  }
  function clearAvatar() {
    id('avatar').removeAttribute('src'); id('avatar').classList.add('hidden');
    id('profile').classList.remove('has-avatar');
  }
  function paintAvatar(src) {
    if (!src) { clearAvatar(); return; }
    id('avatar').setAttribute('src', src);
    id('avatar').classList.remove('hidden');
    id('profile').classList.add('has-avatar');
  }
  function render() {
    if (!active || !C.isPartner() || !C.token()) return;
    const total = (C.canModule('vendas') ? C.state.photoRequests?.length || 0 : 0)
      + C.partnerData.pendingPickups().length + C.partnerData.pendingDeliveries().length
      + C.partnerWaiting.count();
    id('badge').textContent = String(total);
    id('badge').classList.toggle('hidden', total === 0);
    id('notifications').setAttribute('aria-label', total ? 'Ver avisos: ' + total : 'Ver avisos');
    panel.setAttribute('aria-busy', String(!C.partnerData.state.ready));
    if (C.partnerOwner?.handles(tab)) C.partnerOwner.render(tab);
    else if (tab === 'partner-home') C.partnerOrders.home();
    else if (tab === 'partner-waiting') C.partnerWaiting.render();
    else if (tab === 'partner-photos') C.partnerPhoto.list();
    else if (tab === 'partner-photo') C.partnerPhoto.render();
    else if (tab === 'partner-pickups') C.partnerPickups.list();
    else if (tab === 'partner-pickup') C.partnerPickups.render();
    else if (tab === 'partner-deliveries') C.partnerDeliveries.list();
    else if (tab === 'partner-delivery') C.partnerDeliveries.render();
    else if (tab === 'partner-replenishment') C.partnerReplenishment.render();
    else if (tab === 'partner-buy') C.partnerBuy.render('catalog');
    else if (tab === 'partner-cart') C.partnerBuy.render('cart');
    else if (tab === 'partner-cash') renderCash();
    else if (tab === 'partner-sales') C.partnerSales.render();
    else if (tab === 'partner-account') C.partnerProfile.render();
    else C.partnerExtras.render(tab);
  }
  function operationRole(data) {
    return data.role === 'owner' ? 'owner' : data.operation_role || data.job_role || 'colaborador';
  }
  function roleLabel(data) {
    switch (operationRole(data)) {
      case 'owner': return 'Proprietário';
      case 'gerente': return 'Gerente';
      case 'vendedor': return 'Vendedor';
      case 'estoque': return 'Estoquista';
      case 'entregador': return 'Entregador';
      default: return 'Colaborador';
    }
  }
  function start(data) {
    renderConnection();
    C.partnerOrientation?.start();
    const name = data.display_name || C.stored(C.keys.name) || data.username;
    id('operator').dataset.operationRole = operationRole(data);
    id('operator').dataset.canCompareUnits = String(data.can_compare_units !== false);
    id('operator').textContent = name ? roleLabel(data) + ': ' + name : '';
    id('store').textContent = data.store_name || data.unit_name || C.stored(C.keys.store) || 'Minha loja';
    id('store').title = id('store').textContent;
    id('profile').setAttribute('aria-label', 'Meu perfil — ' + (data.display_name || C.stored(C.keys.name) || 'Operador'));
    clearAvatar();
    if (typeof data.avatar_url === 'string' && /^(https?:\/\/|\/(?!\/))/.test(data.avatar_url)) {
      paintAvatar(data.avatar_url);
    }
    C.partnerProfile?.start(data);
    const owner = C.canModule('partnerOwner');
    ['summary', 'management'].forEach(name => { id(name).hidden = !owner; });
    ['stock', 'buy'].forEach(name => { id(name).hidden = owner; });
    ['stock', 'cash', 'sales', 'buy'].forEach(name => {
      const allowed = C.canModule(name === 'cash' ? 'vendas' : name === 'sales' ? 'partnerSales' : name === 'buy' ? 'partnerBuy' : 'estoque');
      id(name).disabled = !allowed;
      id(name).title = allowed ? '' : 'Indisponível para este acesso';
    });
    C.partnerData.start();
  }
  function sync(next) {
    C.partnerOrders.stop();
    C.partnerPhoto.leave();
    if (next !== 'partner-pickup') C.partnerPickups.leave();
    if (next !== 'partner-delivery') C.partnerDeliveries.leave();
    C.partnerReplenishment.reset();
    active = C.isPartner() && Boolean(C.token());
    const account = active && next === 'partner-account';
    if (account && tab !== next) C.partnerProfile.enter(tab);
    if (!account && tab === 'partner-account') C.partnerProfile.leave(next);
    if (account) id('profile').setAttribute('aria-current', 'page');
    else id('profile').removeAttribute('aria-current');
    tab = next;
    const ownerView = active && C.partnerOwner?.handles(next);
    if (!ownerView) C.partnerOwner?.leave();
    const managed = active && C.canModule('partnerOwner') && (ownerView
      || ['partner-stock', 'partner-profile', 'partner-buy', 'partner-cart', 'partner-replenishment'].includes(next));
    const current = next === 'partner-units' && !managed ? 'sales'
      : next === 'partner-summary' ? 'summary' : managed ? 'management'
      : next === 'partner-sales' ? 'sales' : next === 'partner-cash' ? 'cash' : next === 'partner-stock' ? 'stock'
        : ['partner-profile', 'partner-account'].includes(next) ? ''
          : ['partner-buy', 'partner-cart', 'partner-replenishment'].includes(next) ? 'buy' : 'orders';
    const orders = active && current === 'orders';
    const cash = active && next === 'partner-cash' && C.canModule('vendas');
    if (!cash) leaveCash();
    C.elements.app.classList.toggle('is-partner-checkout', cash);
    const commerce = cash || (active && next === 'partner-sales');
    C.elements.app.classList.toggle('is-partner-commerce', commerce);
    C.elements.app.classList.toggle('is-partner-orders', orders);
    C.elements.app.classList.toggle('is-partner-operator', Boolean(commerce || orders || account || ownerView));
    C.elements.app.classList.toggle('is-partner-account', account);
    if (!active || next !== 'partner-sales') C.partnerSales.leave();
    if (next !== 'partner-stock') C.partnerStockForm.reset();
    if (next !== 'partner-profile') C.partnerStore.leave();
    C.elements.app.classList.toggle('is-partner-home', active);
    syncViewport(active);
    panel.classList.toggle('hidden', !active);
    if (!active) return;
    ['summary', 'orders', 'cash', 'sales', 'stock', 'buy', 'management'].forEach(name => {
      if (name === current) id(name).setAttribute('aria-current', 'page');
      else id(name).removeAttribute('aria-current');
    });
    render();
    if (next === 'partner-sales') void C.partnerSales.load();
    else if (next === 'partner-replenishment') void C.partnerReplenishment.refresh();
    else if (['partner-buy', 'partner-cart'].includes(next)) void C.partnerBuy.load();
    else if (next === 'partner-stock' || next === 'partner-profile') void C.partnerExtras.load(next);
  }
  function reset() {
    active = false; tab = 'partner-home';
    leaveCash();
    C.elements.app.classList.remove('is-partner-checkout');
    C.elements.app.classList.remove('is-partner-commerce', 'is-partner-orders', 'is-partner-operator', 'is-partner-account');
    C.partnerProfile?.reset();
    C.partnerOwner?.leave();
    id('profile').removeAttribute('aria-current');
    delete id('operator').dataset.operationRole;
    delete id('operator').dataset.canCompareUnits;
    id('operator').textContent = '';
    C.partnerOrientation?.reset();
    syncViewport(false);
    C.partnerOrders.stop();
    C.partnerReplenishment.reset();
    C.partnerSales.leave();
    C.partnerReceipt?.close();
    C.partnerBuy.reset();
    C.partnerData.reset(); C.partnerPhoto.reset(); C.partnerPickups.reset(); C.partnerDeliveries.reset(); C.partnerExtras.reset(); C.partnerWaiting.reset();
    panel.classList.add('hidden'); C.elements.app.classList.remove('is-partner-home');
    id('badge').classList.add('hidden'); id('store').textContent = 'Minha loja';
    id('store').title = ''; clearAvatar();
    id('profile').setAttribute('aria-label', 'Meu perfil');
    C.partnerUI.root.replaceChildren();
  }
  const hashes = { 'partner-summary': '#resumo', 'partner-management': '#gestao', 'partner-units': '#unidades', 'partner-finance': '#financeiro',
    'partner-performance': '#desempenho', 'partner-customers': '#clientes', 'partner-home': '#pedidos', 'partner-cash': '#balcao', 'partner-sales': '#vendas', 'partner-stock': '#meus-pneus', 'partner-pickups': '#retiradas', 'partner-deliveries': '#entregas', 'partner-profile': '#minha-loja', 'partner-account': '#meu-perfil', 'partner-photos': '#fotos', 'partner-replenishment': '#reposicao', 'partner-buy': '#comprar', 'partner-cart': '#carrinho' };
  function open(next, afterSave) {
    if (!C.isPartner() || !C.token()) return;
    if (next === 'partner-cash' && !C.canModule('vendas')) return;
    if (busy() && !afterSave && next !== tab) { C.showToast('Aguarde a conclusão.'); return; }
    history.replaceState(null, '', location.pathname + location.search + (hashes[next] || '#pedidos'));
    C.showTab(next);
  }
  async function refresh() {
    await Promise.allSettled([C.partnerData.load(), C.canModule('vendas') ? C.loadPhotoRequests() : Promise.resolve()]);
  }
  id('summary').addEventListener('click', () => open('partner-summary'));
  id('management').addEventListener('click', () => open('partner-management'));
  id('orders').addEventListener('click', () => open('partner-home'));
  id('cash').addEventListener('click', () => open('partner-cash'));
  id('sales').addEventListener('click', () => open('partner-sales'));
  id('stock').addEventListener('click', () => open('partner-stock'));
  id('buy').addEventListener('click', () => open('partner-buy'));
  id('profile').addEventListener('click', () => open('partner-account'));
  id('notifications').addEventListener('click', () => open('partner-home'));
  id('avatar').addEventListener('error', clearAvatar);
  window.addEventListener?.('online', renderConnection);
  window.addEventListener?.('offline', renderConnection);
  document.getElementById('nav-partner-home').addEventListener('click', () => open('partner-home'));
  C.partnerHome = { paintAvatar, roleLabel, start, sync, reset, render, open, refresh, busy, currentTab: () => tab };
}());
