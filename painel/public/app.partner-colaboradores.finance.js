// Subaba financeira da equipe parceira. Os valores continuam vindo do mesmo
// contrato de equipe e a gravação usa o endpoint transacional de configuração.
window.PAINEL_MODULES = window.PAINEL_MODULES || {};
window.PAINEL_MODULES.partnerColaboradoresFinance = function () {
  return {
    partnerColaboradoresConfiguredCount() {
      return this.partnerColaboradores.rows.filter((row) => row.active
        && Boolean(row.compensation_starts_on)).length;
    },
    partnerColaboradoresSalaryTotal() {
      return this.partnerColaboradoresMonthlySalaryTotal();
    },
    partnerColaboradoresBenefitsTotal() {
      return this.partnerColaboradores.rows.filter((row) => row.active)
        .reduce((sum, row) => sum + Number(row.benefits_total || 0), 0);
    },
    partnerColaboradoresPredictedCost() {
      return this.partnerColaboradoresSalaryTotal() + this.partnerColaboradoresBenefitsTotal()
        + Number(this.partnerColaboradores.commissionTotal || 0);
    },
    partnerColaboradoresWithoutCompensation() {
      return this.partnerColaboradores.rows.filter((row) => row.active
        && !row.compensation_starts_on).length;
    },
    partnerColaboradoresWithoutCommission() {
      return this.partnerColaboradores.rows.filter((row) => row.active
        && row.job_role === 'vendedor' && !row.commission_active).length;
    },
    partnerColaboradoresResult(row) {
      const value = Number(row.commission_amount || 0);
      return value > 0 ? `${this.formatCurrency(value)} de comissão` : 'Sem comissão no mês';
    },
    partnerColaboradoresMonthLabel() {
      return new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'America/Sao_Paulo' }).format(new Date());
    },
    partnerColaboradoresAddBenefit() {
      const benefits = this.partnerColaboradores.detail.compensation.benefits;
      if (benefits.length < 12) benefits.push({ name: '', amount: 0, active: true });
    },
    partnerColaboradoresRemoveBenefit(index) {
      this.partnerColaboradores.detail.compensation.benefits.splice(index, 1);
    },
    partnerColaboradoresSetTab(tab, member = null) {
      const state = this.partnerColaboradores;
      if (state.saving || !['equipe', 'remuneracao', 'contratos', 'permissoes', 'desempenho'].includes(tab)) return;
      if (!this.partnerColaboradoresOwner() && tab !== 'equipe') return;
      state.tab = tab;
      state.notice = '';
      state.contractMemberId = tab === 'contratos' ? member?.id || '' : '';
      if (tab === 'equipe' || tab === 'contratos') state.selected = null;
      else if (tab === 'desempenho') {
        state.selected = null;
        void this.loadTeamPerformance();
      } else if (!state.selected) {
        const first = state.rows.find((row) => row.active);
        if (first) {
          if (tab === 'permissoes') this.partnerColaboradoresOpenPermissions(first);
          else this.partnerColaboradoresOpen(first);
        }
      }
      this.$nextTick(() => window.lucide && window.lucide.createIcons());
    },
    partnerColaboradoresRemunerationRows() {
      const state = this.partnerColaboradores;
      const query = String(state.q || '').trim().toLocaleLowerCase('pt-BR');
      return state.rows.filter((row) => {
        if (!row.active) return false;
        if (state.remunerationFilter === 'configured' && !row.compensation_starts_on) return false;
        if (state.remunerationFilter === 'pending' && row.compensation_starts_on) return false;
        return !query || [row.name, row.label, row.username, row.role]
          .filter(Boolean).join(' ').toLocaleLowerCase('pt-BR').includes(query);
      });
    },
    partnerColaboradoresMonthlyBase(row) {
      const base = Number(row?.base_salary || 0);
      return row?.salary_frequency === 'weekly' ? Math.round(base * 52 / 12 * 100) / 100 : base;
    },
    partnerColaboradoresMonthlySalaryTotal() {
      return this.partnerColaboradores.rows.filter((row) => row.active)
        .reduce((sum, row) => sum + this.partnerColaboradoresMonthlyBase(row), 0);
    },
    partnerColaboradoresFinancialTotal(row) {
      return this.partnerColaboradoresMonthlyBase(row) + Number(row?.benefits_total || 0)
        + Number(row?.commission_amount || 0);
    },
    partnerColaboradoresSelectedTotal() {
      const state = this.partnerColaboradores;
      const compensation = state.detail.compensation;
      const base = this.partnerColaboradoresMonthlyBase(compensation);
      const benefits = compensation.benefits.reduce((sum, item) => (
        item.active === false ? sum : sum + Number(item.amount || 0)
      ), 0);
      return base + benefits + Number(state.selected?.commission_amount || 0);
    },
    partnerColaboradoresCommissionLabel(row) {
      if (!row?.commission_active || !row.commission_kind) return 'Sem comissão';
      if (row.commission_itemized) return 'Por tipo de item';
      return row.commission_kind === 'fixed'
        ? `${this.formatCurrency(row.commission_value)} por venda`
        : `${Number(row.commission_value || 0).toLocaleString('pt-BR')}% sobre vendas`;
    },
    partnerColaboradoresEmploymentLabel(value) {
      return ({ clt: 'CLT', mei: 'MEI', autonomo: 'Autônomo', outro: 'Outro' })[value] || 'Não configurado';
    },
    partnerColaboradoresCancelFinancialEdit() {
      this.partnerColaboradores.selected = null;
      this.partnerColaboradores.detailError = null;
    },
  };
};
