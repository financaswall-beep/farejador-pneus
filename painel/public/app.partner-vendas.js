// Vendas da unidade no painel moderno. Este adaptador usa apenas o cliente
// autenticado do parceiro e o mesmo motor escopado usado pelo /operacao.
window.PAINEL_MODULES = window.PAINEL_MODULES || {};
window.PAINEL_MODULES.partnerVendas = function () {
  const cents = (value) => {
    let text = String(value ?? '').trim().replace(/R\$|\s/g, '');
    if (text.includes(',') && text.includes('.')) text = text.replace(/\./g, '');
    text = text.replace(',', '.');
    const number = Number(text);
    if (!Number.isFinite(number) || number < 0
      || Math.abs(number * 100 - Math.round(number * 100)) >= 1e-7) return null;
    return Math.round(number * 100);
  };
  const canAct = (app, action) => app.panelWorkplace?.role === 'owner'
    || (app.hasPanelModule?.('vendas') === true && app.hasPanelModule?.(action) === true);
  const freshForm = () => ({
    open: false, customer_name: '', customer_phone: '', customerLink: null, fulfillment_mode: 'pickup',
    delivery_address: '', payment_status: 'received', payment_method: 'Pix',
    receivable_due_date: '', discount_amount: 0, freight_amount: 0,
    received_amount: '', notes: '', source_tag: 'walkin_balcao', source_reason: '', networkNote: '', items: [],
    idempotency_key: null, saving: false, error: '',
    sellers: [], seller_token_id: '', sellerError: false,
    get canChooseSeller() {
      return this.fulfillment_mode === 'pickup' && this.payment_status === 'received'
        && this.source_tag !== '2w' && this.sellers.length > 0;
    },
  });
  return {
    partnerVendas: {
      rows: [], products: [], loading: false, error: '', notice: '', request: 0, actionError: '',
      busca: '', filtro: 'todos', period: 'month', page: 1, pageSize: 10,
      form: freshForm(), recovery: null, commissions: [], commissionError: '',
      returnRequired(row) {
        return row.status !== 'cancelled' && row.fulfillment_mode === 'delivery'
          && ['dispatched', 'failed'].includes(row.delivery_status);
      },
    },

    partnerVendasCanRead() {
      return this.hasPanelModule('minhas_vendas') || this.hasPanelModule('faturamento');
    },

    async loadPartnerVendas() {
      if (!this.isPartnerPanel()) return;
      const request = ++this.partnerVendas.request;
      this.partnerVendas.loading = true;
      this.partnerVendas.error = '';
      this.partnerVendas.actionError = '';
      try {
        const [sales, products, team] = await Promise.allSettled([
          this.partnerVendasCanRead() ? this.partnerApiGet('vendas') : null,
          this.hasPanelModule('vendas') ? this.partnerApiGet('produtos') : null,
          this.hasPanelModule('comissoes_equipe') ? this.partnerApiGet('comissao/equipe') : null,
        ]);
        if (request !== this.partnerVendas.request) return;
        const rows = result => Array.isArray(result.value?.rows) ? result.value.rows : [];
        this.partnerVendas.rows = rows(sales);
        this.partnerVendas.products = rows(products);
        this.partnerVendas.commissions = rows(team);
        this.partnerVendas.commissionError = team.status === 'rejected' ? 'Não foi possível carregar as comissões.' : '';
        if (sales.status === 'rejected') this.partnerVendas.error = 'Não foi possível carregar o histórico de vendas.';
        if (products.status === 'rejected') this.partnerVendas.actionError = 'Não foi possível carregar os produtos.';
        this.partnerVendas.page = 1;
      } catch (_) {
        if (request === this.partnerVendas.request) {
          this.partnerVendas.error = 'Não foi possível carregar as vendas.';
        }
      } finally {
        if (request === this.partnerVendas.request) this.partnerVendas.loading = false;
        this.$nextTick(() => {
          lucide.createIcons();
          if (this.partnerVendasCanRead()) this.renderPartnerVendasChart();
        });
      }
    },

    partnerVendasIsPending(row) {
      return Boolean(row.awaiting_pickup
        || (row.fulfillment_mode === 'delivery' && row.delivery_status !== 'delivered'));
    },

    partnerVendasIsRealized(row) {
      return row.status !== 'cancelled' && !this.partnerVendasIsPending(row);
    },

    partnerVendasFiltered() {
      const search = String(this.partnerVendas.busca || '').trim().toLocaleLowerCase('pt-BR');
      return this.partnerVendasRowsInPeriod().filter((row) => {
        const filter = this.partnerVendas.filtro;
        const pending = this.partnerVendasIsPending(row);
        if (filter === 'confirmadas' && (row.status === 'cancelled' || pending)) return false;
        if (filter === 'pendentes' && !pending) return false;
        if (filter === 'canceladas' && row.status !== 'cancelled') return false;
        if (!search) return true;
        return [row.customer_name, row.customer_phone, row.order_id,
          ...(row.items || []).flatMap((item) => [item.item_name, item.tire_size, item.brand])]
          .filter(Boolean).join(' ').toLocaleLowerCase('pt-BR').includes(search);
      });
    },

    partnerVendasPages() {
      return Math.max(1, Math.ceil(this.partnerVendasFiltered().length / this.partnerVendas.pageSize));
    },

    partnerVendasPaged() {
      const pages = this.partnerVendasPages();
      if (this.partnerVendas.page > pages) this.partnerVendas.page = pages;
      const start = (this.partnerVendas.page - 1) * this.partnerVendas.pageSize;
      return this.partnerVendasFiltered().slice(start, start + this.partnerVendas.pageSize);
    },

    partnerVendasSetPage(page) {
      this.partnerVendas.page = Math.min(this.partnerVendasPages(), Math.max(1, Number(page) || 1));
    },

    partnerVendasStatus(row) {
      if (row.status === 'cancelled') return 'Cancelada';
      if (row.awaiting_pickup) return 'Aguardando retirada';
      if (row.fulfillment_mode === 'delivery' && row.delivery_status === 'failed') return 'Aguarda retorno';
      if (row.fulfillment_mode === 'delivery' && row.delivery_status !== 'delivered') return 'Em entrega';
      return 'Confirmada';
    },

    partnerVendasAvailable(product) {
      if (product.item_type === 'servico' || product.is_tracked === false) return 999999;
      return Math.max(0, Number(product.quantity_on_hand || 0)
        - Number(product.quantity_reserved || 0));
    },

    async partnerVendasNew(refill = false) {
      if (this.hasPanelModule?.('vendas') === false || this.partnerVendas.form.saving) return;
      const store = this.partnerVendas.recovery;
      if (store?.refresh()) {
        if (!store.missing || !refill || store.blocked) return;
        store.refilling = true;
      }
      this.partnerVendas.form = freshForm();
      const form = this.partnerVendas.form;
      form.open = true;
      const { panelPartnerSlug, panelPartnerToken } = this;
      const current = () => form === this.partnerVendas.form && form.open
        && panelPartnerSlug === this.panelPartnerSlug && panelPartnerToken === this.panelPartnerToken;
      try {
        const data = await this.partnerApiGet('vendas/vendedores');
        if (current() && data?.can_assign === true && Array.isArray(data.sellers)) form.sellers = data.sellers;
      } catch {
        if (current()) form.sellerError = true;
      }
    },

    partnerVendasClose(resetSession = false) {
      if (!resetSession && this.partnerVendas.form.saving) return;
      if (resetSession) this.partnerVendas.recovery = null;
      else if (this.partnerVendas.recovery) this.partnerVendas.recovery.refilling = false;
      this.partnerVendas.form = freshForm();
    },

    partnerVendasAdd(product) {
      const form = this.partnerVendas.form;
      const existing = form.items.find((item) => item.partner_stock_id === product.stock_id);
      const available = this.partnerVendasAvailable(product);
      if (existing) existing.quantity = Math.min(available, existing.quantity + 1);
      else if (available > 0 && cents(product.sale_price) > 0) form.items.push({
        partner_stock_id: product.stock_id, item_name: product.item_name,
        tire_size: product.tire_size, brand: product.brand, quantity: 1,
        available, unit_price: Number(product.sale_price),
        reference_unit_price: Number(product.sale_price), discount_amount: 0,
      });
    },

    partnerVendasRemove(index) {
      this.partnerVendas.form.items.splice(index, 1);
    },

    partnerVendasTotalCents() {
      let total = 0;
      for (const item of this.partnerVendas.form.items) {
        const price = cents(item.unit_price);
        const discount = cents(item.discount_amount || 0);
        if (price === null || price <= 0 || discount === null
          || !Number.isInteger(Number(item.quantity)) || Number(item.quantity) <= 0
          || discount > price * Number(item.quantity)) return null;
        total += price * Number(item.quantity) - discount;
      }
      const orderDiscount = cents(this.partnerVendas.form.discount_amount || 0);
      const freight = cents(this.partnerVendas.form.freight_amount || 0);
      if (orderDiscount === null || freight === null) return null;
      total = total - orderDiscount + freight;
      return Number.isSafeInteger(total) && total > 0 && total <= 9_999_999_999
        ? total : null;
    },

    partnerVendasSetFulfillment(mode) {
      const form = this.partnerVendas.form;
      if (form.fulfillment_mode !== mode) form.seller_token_id = '';
      form.fulfillment_mode = mode;
      if (mode === 'delivery') {
        form.payment_status = 'receivable'; form.payment_method = null;
        form.receivable_due_date = '';
      } else if (!form.payment_method) {
        form.payment_status = 'received'; form.payment_method = 'Pix';
      }
    },

    partnerVendasValidation() {
      const form = this.partnerVendas.form;
      if (form.source_tag === '2w') {
        const issue = window.FarejadorOrigemVenda?.validation(this, form) ?? 'Não foi possível conferir a origem da Rede.';
        if (issue) return issue;
      }
      const customer = form.customerLink;
      if (customer && (!this.hasPanelModule('clientes') || customer.slug !== this.panelPartnerSlug
        || customer.name !== form.customer_name || customer.phone !== form.customer_phone)) {
        return 'Desvincule o cliente e escolha o cadastro desta unidade novamente.';
      }
      if (!form.items.length) return 'Adicione pelo menos um item.';
      if (!canAct(this, 'negociar_preco')
        && (cents(form.discount_amount || 0) !== 0 || form.items.some(item =>
          cents(item.unit_price) !== cents(item.reference_unit_price) || cents(item.discount_amount || 0) !== 0))) {
        return 'Seu acesso não permite negociar preços ou descontos. Refaça a venda pelo preço da loja.';
      }
      if (form.seller_token_id && (!form.canChooseSeller || !form.sellers.some(s => s.id === form.seller_token_id))) {
        return 'Selecione um vendedor autorizado desta loja ou escolha seu próprio nome.';
      }
      for (const item of form.items) {
        if (!Number.isInteger(Number(item.quantity)) || Number(item.quantity) <= 0
          || Number(item.quantity) > Number(item.available)) return 'Revise a quantidade disponível.';
      }
      const total = this.partnerVendasTotalCents();
      if (total === null) return 'Revise preços, descontos e total da venda.';
      if (form.fulfillment_mode === 'delivery' && !String(form.delivery_address).trim()) {
        return 'Informe o endereço da entrega.';
      }
      if (form.payment_status === 'receivable' && form.fulfillment_mode !== 'delivery'
        && !form.receivable_due_date) return 'Informe o vencimento da venda fiada.';
      if (form.payment_status !== 'receivable' && !String(form.payment_method || '').trim()) {
        return 'Escolha a forma de pagamento.';
      }
      if (form.payment_status !== 'receivable' && form.received_amount !== ''
        && (cents(form.received_amount) ?? -1) < total) return 'O valor recebido é menor que o total.';
      return '';
    },

    async partnerVendasSubmit() {
      if (this.hasPanelModule?.('vendas') === false) return;
      const form = this.partnerVendas.form;
      const total = this.partnerVendasTotalCents();
      return window.FarejadorSaleRecovery?.submitPanel(this, () => ({
        ...(form.customerLink ? { customer_id: form.customerLink.id } : {}),
        customer_name: String(form.customer_name || '').trim() || null,
        customer_phone: String(form.customer_phone || '').trim() || null,
        items: form.items.map((item) => ({
          partner_stock_id: item.partner_stock_id, quantity: Number(item.quantity),
          unit_price: cents(item.unit_price) / 100,
          reference_unit_price: cents(item.reference_unit_price) / 100,
          discount_amount: cents(item.discount_amount || 0) / 100,
        })),
        payment_method: form.payment_status === 'receivable' ? null : form.payment_method,
        payment_status: form.payment_status, receivable_installments: 1,
        receivable_due_date: form.payment_status === 'receivable'
          && form.fulfillment_mode !== 'delivery' ? form.receivable_due_date : null,
        fulfillment_mode: form.fulfillment_mode,
        delivery_address: form.fulfillment_mode === 'delivery'
          ? String(form.delivery_address).trim() : null,
        notes: String(form.notes || '').trim() || null,
        received_amount: form.payment_status === 'receivable' ? null
          : (form.received_amount === '' ? total / 100 : cents(form.received_amount) / 100),
        discount_amount: cents(form.discount_amount || 0) / 100,
        freight_amount: cents(form.freight_amount || 0) / 100,
        source_tag: form.source_tag || 'walkin_balcao', idempotency_key: form.idempotency_key,
        ...(form.source_tag === '2w' ? { source_reason: form.source_reason.trim() } : {}),
        ...(form.seller_token_id ? { seller_token_id: form.seller_token_id } : {}),
      }), freshForm);
    },

    async partnerVendasCancel(row, reason) {
      if (!canAct(this, 'cancelar_vendas')) return;
      if (reason === null || row.status === 'cancelled' || this.partnerVendas.returnRequired(row)) return;
      const state = this.partnerVendas;
      state.notice = ''; state.actionError = '';
      try {
        await this.partnerApiWrite(`vendas/${encodeURIComponent(row.order_id)}`, 'DELETE', {
          reason: String(reason || '').trim() || null,
        });
        state.notice = 'Venda cancelada e efeitos causais revertidos.';
        await this.loadPartnerVendas();
      } catch (error) {
        if (error?.code === 'partner_sale_cancel_forbidden') {
          state.actionError = 'Seu acesso não permite cancelar vendas nesta loja.';
        } else if (error?.code === 'delivery_return_required') {
          await this.loadPartnerVendas();
          state.actionError = 'A entrega já saiu. A Logística precisa confirmar o retorno dos pneus à loja antes do cancelamento.';
        } else {
          state.actionError = 'Não foi possível confirmar o cancelamento. Atualize as vendas antes de tentar novamente.';
        }
      }
    },
  };
};
