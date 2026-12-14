(function () {
  'use strict';

  const Caixa = window.Caixa;

  function modules() {
    try {
      return JSON.parse(Caixa.stored(Caixa.keys.modules) || '{}');
    } catch {
      return {};
    }
  }

  function canModule(name) {
    if (name === 'marketing') return Caixa.scope() === 'matrix' && Caixa.stored(Caixa.keys.role) === 'owner';
    if (name === 'conversas') return !Caixa.isPartner() && (modules().conversas === true || (modules().conversas == null && Caixa.stored(Caixa.keys.role) === 'owner'));
    if (name === 'purchases') return Caixa.scope() === 'matrix' && Caixa.stored(Caixa.keys.role) === 'owner' && modules().estoque === true;
    if (name === 'team') return Caixa.stored(Caixa.keys.role) === 'owner';
    if (name === 'profile') return true;
    if (name === 'partnerBuy') {
      return Caixa.isPartner() && canModule('estoque')
        && (Caixa.stored(Caixa.keys.role) === 'owner' || canModule('compras'));
    }
    if (name === 'partnerOwner') {
      return Caixa.isPartner() && Boolean(Caixa.token()) && Caixa.stored(Caixa.keys.role) === 'owner'
        && canModule('resumo') && canModule('faturamento');
    }
    if (name === 'partnerSales') {
      return Caixa.isPartner() && (canModule('minhas_vendas') ||
        ((canModule('partnerOwner') || Caixa.stored(Caixa.keys.role) === 'funcionario') && (canModule('faturamento') || canModule('comissoes_equipe'))));
    }
    if (name === 'minhas_vendas' && Caixa.isPartner()) {
      // Sessões anteriores à separação traziam somente vendas. Respeita o bloqueio explícito.
      const permissions = modules();
      return permissions.minhas_vendas === undefined ? permissions.vendas === true : permissions.minhas_vendas === true;
    }
    return modules()[name] === true;
  }

  const tabModules = Object.freeze({
    conversations: 'conversas',
    waitlist: 'conversas',
    cash: 'vendas',
    sales: 'vendas',
    pickups: 'retiradas',
    catalog: 'estoque',
    stock: 'estoque',
    purchases: 'purchases',
    'stock-detail': 'estoque',
    'stock-receipts': 'estoque',
    deliveries: 'entregas',
    finance: 'financeiro',
    marketing: 'marketing',
    'finance-in': 'financeiro',
    'finance-out': 'financeiro',
    'finance-statement': 'financeiro',
    'finance-accounts': 'financeiro',
    'finance-expense': 'financeiro',
    'finance-reports': 'financeiro',
    'finance-commissions': 'financeiro',
    'finance-commission-detail': 'financeiro',
    team: 'team',
    'team-remuneration': 'team',
    'team-commission': 'team',
    'team-permissions': 'team',
  });

  function firstAllowedTab() {
    if (Caixa.isPartner()) return 'partner-home';
    if (canModule('vendas')) return 'cash';
    if (canModule('estoque')) return 'stock';
    if (canModule('entregas')) return 'deliveries';
    if (canModule('retiradas')) return 'pickups';
    if (canModule('financeiro')) return 'finance';
    if (canModule('team')) return 'team';
    return 'profile';
  }

  function authorizedOperationTab(tab) {
    if (Caixa.isPartner()) {
      const mapped = ({ sales: 'partner-sales', stock: 'partner-stock', catalog: 'partner-stock',
        pickups: 'partner-pickups', deliveries: 'partner-deliveries', profile: 'partner-profile',
        notifications: 'partner-home' })[tab] || tab;
      if (mapped === 'partner-units') return Caixa.partnerUnits?.allowed() ? mapped : 'partner-home';
      const ownerPermission = ({ 'partner-summary': 'resumo', 'partner-management': 'resumo',
        'partner-finance': 'financeiro', 'partner-performance': 'comissoes_equipe',
        'partner-customers': 'clientes' })[mapped];
      if (ownerPermission) return canModule('partnerOwner') && canModule(ownerPermission) ? mapped : 'partner-home';
      const permission = ({ 'partner-cash': 'vendas', 'partner-sales': 'partnerSales', 'partner-stock': 'estoque',
        'partner-replenishment': 'partnerBuy',
        'partner-buy': 'partnerBuy', 'partner-cart': 'partnerBuy',
        'partner-photos': 'vendas', 'partner-photo': 'vendas', 'partner-waiting': 'vendas', 'partner-pickups': 'retiradas',
        'partner-pickup': 'retiradas', 'partner-deliveries': 'entregas', 'partner-delivery': 'entregas' })[mapped];
      return ['partner-home', 'partner-profile', 'partner-account'].includes(mapped) || (permission && canModule(permission)) ? mapped : 'partner-home';
    }
    if (tab === 'partner-home') return Caixa.isPartner() ? tab : firstAllowedTab();
    if (tab === 'profile' || tab === 'profile-camera' || tab === 'notifications') return tab;
    if (['finance-expense', 'finance-reports'].includes(tab) && Caixa.isPartner()) return firstAllowedTab();
    if (tab === 'finance-expense' && Caixa.stored(Caixa.keys.role) !== 'owner') return firstAllowedTab();
    if (tab === 'finance-accounts' && Caixa.isPartner()) return firstAllowedTab();
    if (tab.startsWith('finance-commission') && Caixa.stored(Caixa.keys.role) !== 'owner') return firstAllowedTab();
    const requiredModule = tabModules[tab];
    return requiredModule && canModule(requiredModule) ? tab : firstAllowedTab();
  }

  function syncSessionMetadata(data) {
    if (!data || typeof data !== 'object') return;
    const keys = Caixa.keys;
    const storage = sessionStorage.getItem(keys.token) ? sessionStorage : localStorage;
    const effective = data.modules || (data.permissions ? {
      vendas: !!data.permissions.vendas, estoque: !!data.permissions.estoque,
      minhas_vendas: data.permissions.minhas_vendas,
      negociar_preco: data.permissions.negociar_preco === true,
      cancelar_vendas: data.permissions.cancelar_vendas === true,
      ver_margem: data.permissions.ver_margem === true,
      compras: data.permissions.compras === true,
      resumo: data.permissions.resumo === true, clientes: data.permissions.clientes === true,
      colaboradores: data.permissions.colaboradores === true,
      faturamento: data.permissions.faturamento === true,
      comissoes_equipe: data.permissions.comissoes_equipe === true,
      entregas: !!data.permissions.entregas, financeiro: !!data.permissions.financeiro,
      retiradas: !!data.permissions.retiradas,
    } : null);
    if (data.display_name) storage.setItem(keys.name, data.display_name);
    if (data.username) storage.setItem(keys.user, data.username);
    if (data.role) storage.setItem(keys.role, data.role);
    if (data.unit_name || data.store_name) storage.setItem(keys.store, data.unit_name || data.store_name);
    if (data.slug) storage.setItem(keys.slug, data.slug);
    if (effective) storage.setItem(keys.modules, JSON.stringify(effective));
  }

  function setNavigationVisibility(id, visible) {
    const button = document.getElementById(id);
    if (button) button.classList.toggle('hidden', !visible);
  }

  function applyModuleNavigation() {
    setNavigationVisibility('nav-partner-home', Caixa.isPartner());
    setNavigationVisibility('nav-conversations', canModule('conversas'));
    setNavigationVisibility('nav-cash', canModule('vendas'));
    setNavigationVisibility('nav-sales', canModule(Caixa.isPartner() ? 'partnerSales' : 'vendas'));
    setNavigationVisibility('nav-pickups', canModule('retiradas'));
    setNavigationVisibility('nav-catalog', canModule('estoque'));
    setNavigationVisibility('nav-stock', canModule('estoque'));
    setNavigationVisibility('nav-purchases', canModule('purchases'));
    setNavigationVisibility('nav-deliveries', canModule('entregas'));
    setNavigationVisibility('nav-finance', canModule('financeiro'));
    setNavigationVisibility('nav-marketing', canModule('marketing'));
    setNavigationVisibility('nav-team', canModule('team'));
    setNavigationVisibility('nav-profile', !canModule('financeiro'));
    const nav = document.querySelector('.bottom-nav');
    if (nav) nav.style.removeProperty('grid-template-columns');
  }

  function initialOperationTab() {
    if (Caixa.isPartner()) {
      const tab = ({ '#resumo': 'partner-summary', '#gestao': 'partner-management', '#unidades': 'partner-units', '#pedidos': 'partner-home',
        '#financeiro': 'partner-finance', '#desempenho': 'partner-performance', '#clientes': 'partner-customers',
        '#balcao': 'partner-cash', '#nova-venda': 'partner-cash', '#vendas': 'sales', '#catalogo': 'stock', '#meus-pneus': 'stock',
        '#retiradas': 'pickups', '#entregas': 'deliveries', '#minha-loja': 'profile', '#meu-perfil': 'partner-account',
        '#fotos': 'partner-photos', '#reposicao': 'partner-replenishment', '#comprar': 'partner-buy', '#carrinho': 'partner-cart' })[window.location.hash] || (canModule('partnerOwner') ? 'partner-summary' : 'partner-home');
      return authorizedOperationTab(tab);
    }
    if (window.location.hash === '#lista-de-espera') return authorizedOperationTab('waitlist');
    if (window.location.hash.startsWith('#marketing')) return authorizedOperationTab('marketing');
    if (window.location.hash === '#conversas') return authorizedOperationTab('conversations');
    if (location.hash === '#financeiro/despesa') return authorizedOperationTab('finance-expense');
    if (location.hash === '#financeiro/relatorios') return authorizedOperationTab('finance-reports');
    if (!Caixa.isPartner() && canModule('financeiro') && location.hash === '#financeiro/contas') return 'finance-accounts';
    if (!Caixa.isPartner() && canModule('financeiro') && window.location.hash === '#financeiro/extrato') return 'finance-statement';
    if (canModule('purchases') && window.location.hash === '#compras') return 'purchases';
    if (window.location.hash === '#notificacoes') return 'notifications';
    if (canModule('financeiro') && window.location.hash === '#financeiro/entradas') return 'finance-in';
    if (canModule('financeiro') && window.location.hash === '#financeiro/saidas') return 'finance-out';
    if (canModule('financeiro') && window.location.hash === '#financeiro/comissoes') return 'finance-commissions';
    if (canModule('financeiro') && window.location.hash.startsWith('#financeiro/comissoes/')) return 'finance-commission-detail';
    if (canModule('team') && window.location.hash === '#equipe') return 'team';
    if (canModule('team') && window.location.hash.startsWith('#equipe/remuneracao/')) return 'team-remuneration';
    if (canModule('team') && window.location.hash.startsWith('#equipe/comissao/')) return 'team-commission';
    if (canModule('team') && window.location.hash.startsWith('#equipe/permissoes/')) return 'team-permissions';
    if (canModule('vendas') && window.location.hash === '#vendas') return 'sales';
    if (canModule('entregas') && window.location.hash === '#entregas') return 'deliveries';
    if (canModule('retiradas') && window.location.hash === '#retiradas') return 'pickups';
    if (canModule('estoque') && window.location.hash === '#catalogo') return 'catalog';
    if (canModule('financeiro') && window.location.hash === '#financeiro') return 'finance';
    return Caixa.isPartner() ? 'partner-home' : firstAllowedTab();
  }

  Object.assign(Caixa, {
    operationModules: modules,
    syncSessionMetadata: syncSessionMetadata,
    canModule: canModule,
    applyModuleNavigation: applyModuleNavigation,
    initialOperationTab: initialOperationTab,
    authorizedOperationTab: authorizedOperationTab,
  });
}());
