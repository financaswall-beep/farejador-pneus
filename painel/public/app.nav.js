// Obra 300 (2026-07-05): fatia do painel da MATRIZ — título/menu/badge + seleção de unidade (abrir/voltar).
// VERBATIM das linhas 208-262 do app.js pré-obra (commit dd64a35).
// Montado em app.js via getOwnPropertyDescriptors — NUNCA usar spread (congela getter).
window.PAINEL_MODULES = window.PAINEL_MODULES || {};

window.PAINEL_MENU_ITEMS = Object.freeze([
  { id: 'resumo', label: 'Resumo', icon: 'layout-dashboard', requires: 'resumo' },
  { id: 'bot', label: 'Bot', icon: 'bot', requires: 'bot' },
  { id: 'vendas', label: 'Vendas', icon: 'shopping-bag', requires: 'vendas' },
  { id: 'retiradas', label: 'Retiradas', icon: 'package-check', requires: 'retiradas' },
  { id: 'clientes', label: 'Clientes', icon: 'users', requires: 'clientes' },
  { id: 'compras', label: 'Compras', icon: 'shopping-cart', requires: 'compras' },
  { id: 'estoque', label: 'Estoque', icon: 'package', requires: 'estoque' },
  { id: 'logistica', label: 'Logística', icon: 'truck', requires: 'logistica' },
  { id: 'financeiro', label: 'Financeiro', icon: 'wallet', requires: 'financeiro' },
  { id: 'rede', label: 'Rede', icon: 'network', requires: 'rede' },
  { id: 'marketing', label: 'Marketing', icon: 'megaphone', requires: 'marketing' },
  { id: 'colaboradores', label: 'Colaboradores', icon: 'users', requires: 'colaboradores' },
  { id: 'catalogo', label: 'Catálogo', icon: 'tag', requires: 'catalogo' },
  { id: 'relatorios', label: 'Relatórios', icon: 'chart-no-axes-combined', requires: ['vendas','compras','estoque','logistica','financeiro','rede','bot'] },
  { id: 'config', label: 'Avisos do assistente', icon: 'bell-ring', requires: 'resumo' },
  // IDs próprios evitam carregar as telas e os eventos administrativos.
  { id: 'clientes-loja', label: 'Clientes', icon: 'users', requires: 'clientes' },
  { id: 'pedidos-loja', label: 'Pedidos', icon: 'clipboard-list', requires: 'pedidos' },
  { id: 'avisos-loja', label: 'Avisos', icon: 'bell-ring', requires: 'batepapo' },
]);

// Registro único do ciclo de vida das páginas. As telas do parceiro acrescentam
// seus handlers nos PRs próprios, sem criar outro watcher ou outro encanamento.
window.PAINEL_PAGES = {
  'clientes-loja': { scopes: ['partner'], requires: 'clientes' },
  'pedidos-loja': { scopes: ['partner'], requires: 'pedidos' },
  'avisos-loja': { scopes: ['partner'], requires: 'batepapo' },
  config: { scopes: ['matrix'], requires: 'resumo', ownerOnly: true, load: ['dotAlertsLoad'] },
  relatorios: { scopes: ['matrix'], requires: ['vendas','compras','estoque','logistica','financeiro','rede','bot'], load: ['rpOpen'] },
  resumo: { scopes: ['matrix', 'partner'], requires: 'resumo', matrixLoad: ['loadMatrizOverview'], partnerLoad: ['loadPartnerResumo'] },
  rede: { scopes: ['matrix'], requires: 'rede', load: ['loadComissoes'], render: [
    'renderRedeChart', 'renderRedeLucroChart', 'renderRedeComprasChart',
    'renderEstoqueParadoChart', 'renderMargemChart', 'renderVendaHojeChart',
    'renderPneusRedeChart', 'renderRedeOrigemChart', 'renderRedeSaudeChart',
    'renderParceiroChart',
  ] },
  unidade: { scopes: ['matrix'], requires: 'rede', render: ['renderParceiroChart'] },
  vendas: { scopes: ['matrix', 'partner'], requires: 'vendas', load: ['loadVendasData', 'loadLotSalesPage'], partnerLoad: ['loadPartnerVendas'] },
  retiradas: {
    scopes: ['matrix', 'partner'], requires: 'retiradas',
    load: ['loadPartnerRetiradas'], partnerLoad: ['loadPartnerRetiradas'],
  },
  clientes: { scopes: ['matrix'], requires: 'clientes', load: ['loadClientes'], enter: ['startClientesLive'] },
  compras: { scopes: ['matrix', 'partner'], requires: 'compras', load: ['loadCompras'], partnerLoad: ['loadPartnerCompras'] },
  estoque: {
    scopes: ['matrix', 'partner'], requires: 'estoque',
    load: ['loadAtacado', 'loadGalpaoFilme', 'loadStockReconciliation', 'loadTireLotsPage', 'loadStockCostsPage'],
    partnerLoad: ['loadPartnerEstoque'],
  },
  logistica: { scopes: ['matrix', 'partner'], requires: 'logistica', load: ['loadLogistica'], partnerLoad: ['loadPartnerLogistica'] },
  financeiro: { scopes: ['matrix', 'partner'], requires: 'financeiro', load: ['loadFinanceiro', 'loadFinExtrato'], partnerLoad: ['loadPartnerFinanceiro'] },
  bot: { scopes: ['matrix'], requires: 'bot', load: ['loadBotVisao', 'loadBotMovement'] },
  marketing: { scopes: ['matrix'], requires: 'marketing', load: ['loadMarketing'] },
  colaboradores: { scopes: ['matrix', 'partner'], requires: 'colaboradores', load: ['loadColaboradores'], partnerLoad: ['loadPartnerColaboradores'] },
  catalogo: { scopes: ['matrix', 'partner'], requires: 'catalogo', load: ['loadCatalogo'], partnerLoad: ['loadPartnerCatalogo'] },
};

window.PAINEL_MODULES.nav = function () {
  return {
    get liveMenu() {
      const enabled = new Set(this.panelModules || []);
      return window.PAINEL_MENU_ITEMS
        .filter((item) => (this.isPartnerPanel() || [item.requires].flat().some(module=>enabled.has(module)))
          && this.panelPageEnabled(item.id))
        .map((item) => ({ ...item, badge: this.menuBadges?.[item.id] || null,
          label: this.isPartnerPanel() && item.id === 'vendas' ? this.partnerSalesTitle() : item.label }));
    },

    partnerSalesTitle() {
      if (this.hasPanelModule('faturamento')) return 'Vendas da loja';
      if (this.hasPanelModule('minhas_vendas')) return 'Minhas vendas';
      return this.hasPanelModule('vendas') ? 'Balcão' : 'Comissões da equipe';
    },

    isMatrixPanel() {
      return this.panelScope === 'matrix';
    },

    isPartnerPanel() {
      return this.panelScope === 'partner';
    },

    hasPanelModule(module) {
      return Array.isArray(this.panelModules) && this.panelModules.includes(module);
    },

    panelPageEnabled(pageId) {
      const page = window.PAINEL_PAGES[pageId];
      if (this.isPartnerPanel() && pageId === 'resumo') {
        return this.hasPanelModule('resumo') && this.hasPanelModule('faturamento');
      }
      if (this.isPartnerPanel() && pageId === 'vendas') {
        return ['vendas', 'minhas_vendas', 'faturamento', 'comissoes_equipe'].some(key => this.hasPanelModule(key));
      }
      return !!page && (!page.ownerOnly || this.adminUser?.role === 'owner') && page.scopes.includes(this.panelScope) && [page.requires].flat().some(module=>this.hasPanelModule(module));
    },

    firstPanelPage() {
      return this.liveMenu[0]?.id || null;
    },

    currentPageTitle() {
      const all = [...this.liveMenu, ...this.futureMenu];
      return all.find(i => i.id === this.currentPage)?.label || '';
    },

    notifBadgeCount() {
      return this.notificacoes.filter(n => !n.read).length;
    },

    selectedParceiro() {
      return this.parceirosRede[this.selectedParceiroIndex] || this.parceirosRede[0] || null;
    },

    selectParceiro(index) {
      this.selectedParceiroIndex = index;
      this.$nextTick(() => {
        lucide.createIcons();
        this.renderParceiroChart();
      });
    },

    openParceiroDetalhe(index) {
      this.selectedParceiroIndex = index;
      this.unidadeTab = 'visao';
      this.currentPage = 'unidade';
      this.$nextTick(() => {
        document.querySelector('main')?.scrollTo(0, 0);
        lucide.createIcons();
        this.renderParceiroChart();
      });
    },

    setUnidadeTab(tab) {
      this.unidadeTab = tab;
      this.$nextTick(() => {
        lucide.createIcons();
        if (tab === 'visao') this.renderParceiroChart();
      });
    },

    setRedeSection(section) {
      this.redeSection = section;
      this.$nextTick(() => {
        lucide.createIcons();
        if (section === 'visao') {
          this.renderRedeChart();
          this.renderRedeOrigemChart();
        }
        if (section === 'operacao' && this.redeOperacaoLegadaAtiva()) {
          this.renderRedeComprasChart();
          this.renderPneusRedeChart();
          this.renderRedeSaudeChart();
          this.renderEstoqueParadoChart();
          this.renderMargemChart();
          this.renderVendaHojeChart();
        }
      });
    },

    voltarParaRede() {
      this.currentPage = 'rede';
      this.$nextTick(() => {
        document.querySelector('main')?.scrollTo(0, 0);
        lucide.createIcons();
        this.renderRedeChart();
        this.renderRedeLucroChart();
        this.renderRedeComprasChart();
        this.renderEstoqueParadoChart();
        this.renderMargemChart();
        this.renderVendaHojeChart();
        this.renderPneusRedeChart();
        this.renderRedeOrigemChart();
        this.renderRedeSaudeChart();
      });
    },

  };
};
