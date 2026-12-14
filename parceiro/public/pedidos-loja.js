// Somente a fila operacional da loja. Ações continuam nas telas que já
// verificam venda, retirada ou logística. Não consulta faturamento nem clientes.
window.partnerStoreOrders = function () {
  const stages = {
    waiting: 'Aguardando retirada', ready: 'Pronto para retirar', arrived: 'Cliente chegou',
    installing: 'Em instalação', retrieved: 'Retirado', pending: 'Aguardando saída',
    dispatched: 'Em rota', failed: 'Aguardando retorno', delivered: 'Entregue',
  };
  let office, poll, request = 0;
  const valid = app => office && app.adminAuthenticated && office === app.panelWorkplace
    && office.slug === app.panelPartnerSlug && app.panelPageEnabled('pedidos-loja');
  return {
    queue: [], orderView: 'all', orderQuery: '', orderPage: 1, hasMore: false,
    orderBusy: false, orderError: '', refreshed: '',
    init() {
      office = this.panelWorkplace;
      if (!valid(this)) return;
      poll = setInterval(() => {
        if (!document.hidden && !this.orderBusy && !this.orderQuery && this.orderPage === 1) void this.loadQueue();
      }, 30000);
      return this.loadQueue();
    },
    destroy() {
      clearInterval(poll);
      office = null;
      this.queue = [];
    },
    async loadQueue(page = this.orderPage) {
      if (!valid(this) || this.orderBusy || page < 1) return;
      const seq = ++request;
      this.orderBusy = true;
      this.orderError = '';
      try {
        const data = await this.partnerApiGet('pedidos?page=' + page + '&limit=100');
        if (!valid(this) || request !== seq) return;
        if (!Array.isArray(data?.rows)) throw Error('invalid_response');
        this.queue = data.rows;
        this.hasMore = data.has_more === true;
        this.orderPage = page;
        this.refreshed = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
        this.$nextTick(() => lucide.createIcons());
      } catch {
        if (!valid(this) || request !== seq) return;
        this.queue = [];
        this.hasMore = false;
        this.refreshed = '';
        this.orderError = 'Não foi possível consultar os pedidos desta unidade. Tente atualizar.';
      } finally {
        if (request === seq) this.orderBusy = false;
      }
    },
    stageLabel(row) { return stages[row.status] || 'Verificar situação'; },
    finished(row) { return ['retrieved', 'delivered'].includes(row.status); },
    get orderMatches() {
      const query = this.orderQuery.trim().replace(/^#/, '').toLowerCase();
      return this.queue.filter(row =>
        (this.orderView === 'all' || this.orderView === row.fulfillment_mode
          || (this.orderView === 'open' && !this.finished(row)) || (this.orderView === 'done' && this.finished(row)))
        && (!query || [row.code, ...(row.items || []).flatMap(item => [item.item_name, item.tire_size, item.brand])]
          .some(value => String(value || '').toLowerCase().includes(query))));
    },
    createDelivery() {
      if (!valid(this) || !this.hasPanelModule('vendas')) return;
      this.currentPage = 'vendas';
      if (this.partnerVendas.form.open || this.partnerVendas.form.saving) return;
      void this.partnerVendasNew();
      if (this.partnerVendas.form.open) this.partnerVendasSetFulfillment('delivery');
    },
  };
};
