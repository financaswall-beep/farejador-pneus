/**
 * app.comissao.js — Bloco 2, telas #2 e #3 (2026-06-12):
 *   #2 "Comissão da equipe" (permissão específica do dono) — GET comissao/equipe.
 *   #3 "Meu desempenho" (modal pelo chip do topo) — GET meu-desempenho (self, ctx.tokenId).
 * Backend já no ar (commit 0474e03). O ESTADO (selfName/commissionTeam/perfOpen/perf)
 * mora na raiz (app.js). REGRA: teto 300 (npm run checar-tamanho); `this` é o app.js.
 */
window.PARCEIRO_MODULES = window.PARCEIRO_MODULES || {};
window.PARCEIRO_MODULES.comissao = () => ({
  faturamentoMes: null,
  async loadCommissionTeam() {
    this.commissionTeam = { rows: [], total_commission: 0 };
    if (!this.canSee('comissoes_equipe')) return;
    try {
      const res = await this.api('comissao/equipe');
      this.commissionTeam = { rows: res.rows || [], total_commission: res.total_commission || 0 };
    } catch (err) {
      console.warn('comissao_equipe_unavailable', err);
    }
  },

  // Rótulo da config de comissão de uma linha (% ou R$ por venda; ou "sem comissão").
  commLabel(r) {
    if (!r || !r.commission_active || !Number(r.commission_value)) return 'sem comissão';
    return r.commission_kind === 'fixed'
      ? ('R$ ' + Number(r.commission_value).toFixed(2).replace('.', ',') + '/venda')
      : (String(Number(r.commission_value)).replace('.', ',') + '% por venda');
  },

  get podeConsultar() {
    return this.canSee('minhas_vendas') || this.canSee('faturamento') || this.canSee('comissoes_equipe');
  },
  async openMeuDesempenho() {
    if (!this.podeConsultar) return;
    this.faturamentoMes = null;
    this.perfOpen = true;
    this.perf = null; // estado de carregando
    try {
      if (this.canSee('minhas_vendas')) this.perf = await this.api('meu-desempenho');
      if (!this.isOwner && this.canSee('faturamento')) {
        this.faturamentoMes = (await this.api('faturamento')).sales_month;
      }
      if (!this.isOwner && this.canSee('comissoes_equipe')) await this.loadCommissionTeam();
    } catch (err) {
      this.flash(this.errMessage(err));
      this.perfOpen = false;
      return;
    }
    this.$nextTick(() => lucide.createIcons());
  },
  closeMeuDesempenho() { this.perfOpen = false; },

  // Canal da venda (balcão x robô) e status legível, pra lista do desempenho.
  perfCanal(s) {
    if (s && s.canal === 'ajuste') return 'Ajuste';
    return s && s.canal === '2w' ? 'Robô (2W)' : 'Balcão';
  },
  perfStatus(s) {
    if (!s) return '';
    if (s.fulfillment_mode === 'adjustment') return 'Estorno de comissão';
    if (s.fulfillment_mode === 'delivery') return s.status === 'paid' ? 'Entregue' : 'A confirmar';
    if (s.fulfillment_mode === 'pickup') {
      // Meu desempenho só traz vendas efetivadas. No balcão imediato, o pedido mantém 'confirmed'.
      if (s.awaiting_pickup) return 'A confirmar';
      if (s.status === 'confirmed') return 'Concluída';
      return s.status === 'paid' ? 'Retirado' : 'A confirmar';
    }
    return 'Concluída';
  },
});
