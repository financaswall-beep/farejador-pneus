// Componente local da aba Contratos. O servidor decide a visibilidade das unidades,
// calcula e fecha a folha. A tela somente apresenta os demonstrativos devolvidos.
window.FarejadorTeamContract = function () {
  const jobs = { gerente: 'Gerente', vendedor: 'Vendedor', estoque: 'Estoque', entregador: 'Entregador', colaborador: 'Colaborador' };
  const labels = { active: 'Vigente', scheduled: 'Agendado', ended: 'Encerrado', cancelled: 'Cancelado',
    open: 'Em aberto', paid: 'Pago', partial: 'Pago em parte' };
  const messages = {
    invalid_contract: 'Confira o cargo, as unidades e os meses informados.',
    personal_session_required: 'Entre com seu usuário pessoal de proprietário para consultar contratos.',
    partner_forbidden_owner_only: 'Apenas o proprietário pode gerenciar os contratos.',
    contract_unavailable: 'Contrato ou colaborador indisponível para esta unidade.',
    contract_conflict: 'Já existe um contrato para esse período. Consulte as datas antes de tentar de novo.',
    payroll_payer_conflict: 'Confira os salários e benefícios. Apenas a unidade pagadora pode ter valores fixos no período.',
    payroll_period_closed: 'Já existe um fechamento para esse período. Confira os demonstrativos.',
    contract_weekly: 'A folha compartilhada exige salário mensal. Pagamentos semanais seguem separados.',
    payroll_changed: 'Os valores da pagadora mudaram. Atualize e confira a remuneração. Se houver reajuste futuro, revise o contrato no mês de início.',
  };
  const validMonth = value => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
  const numeric = value => typeof value === 'number' && Number.isFinite(value);
  const lastDay = value => {
    const [year, month] = value.split('-').map(Number);
    return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  };
  const blank = () => ({ mode: '', id: '', month: '', job: '', slugs: [], payer: '', review: null, agreed: false });
  const accepts = unit => unit?.active === true && unit.salary_frequency === 'monthly'
    && numeric(unit.base_salary) && unit.base_salary > 0 && numeric(unit.benefits) && unit.benefits >= 0
    && Number.isInteger(unit.payment_day) && unit.payment_day > 0 && unit.payment_day <= 28;
  const valid = data => typeof data?.employer === 'string' && /^\d{4}-(0[1-9]|1[0-2])-01$/.test(data.month)
    && Array.isArray(data.units) && Array.isArray(data.contracts)
    && data.units.every(u => u?.slug && u.name && typeof u.active === 'boolean')
    && new Set(data.units.map(u => u.slug)).size === data.units.length
    && data.contracts.every(c => c?.id && c.payer_slug && c.starts_on && Array.isArray(c.unit_slugs)
      && Array.isArray(c.statements) && c.statements.every(s => s?.month && Array.isArray(s.origins)));
  let serial = 0, disposed = false, loaded = null;

  return {
    ct: { member: '', data: null, loading: false, busy: false, error: '', notice: '', edit: blank() },
    ctJobs: Object.entries(jobs),
    init() {
      this.$nextTick(() => this.$refs?.teamContractsTab?.scrollIntoView({ block: 'nearest', inline: 'center' }));
      const id = this.partnerColaboradores.contractMemberId;
      if (id && this.partnerColaboradores.rows.some(row => row.id === id)) {
        this.ct.member = id;
        void this.ctLoad();
      }
    },
    destroy() { disposed = true; serial++; },
    ctAllowed() {
      return !disposed && this.currentPage === 'colaboradores' && this.partnerColaboradoresOwner()
        && this.partnerColaboradores.tab === 'contratos' && !!this.panelPartnerSlug && !!this.panelPartnerToken
        && this.partnerColaboradores.rows.some(row => row.id === this.ct.member);
    },
    ctMatches() {
      return !!this.ct.data && this.ctAllowed() && loaded?.member === this.ct.member
        && loaded.slug === this.panelPartnerSlug && loaded.token === this.panelPartnerToken;
    },
    ctTicket() {
      const request = ++serial, member = this.ct.member;
      const slug = this.panelPartnerSlug, token = this.panelPartnerToken;
      return () => request === serial && member === this.ct.member && slug === this.panelPartnerSlug
        && token === this.panelPartnerToken && this.ctAllowed();
    },
    ctPath() { return 'funcionarios/' + encodeURIComponent(this.ct.member) + '/contratos'; },
    ctEmployee() {
      const row = this.partnerColaboradores.rows.find(item => item.id === this.ct.member);
      return row?.name || row?.label || row?.username || 'Colaborador';
    },
    ctUnit(slug) { return this.ct.data?.units.find(unit => unit.slug === slug); },
    ctNames(slugs) { return slugs.map(slug => this.ctUnit(slug)?.name || 'Unidade indisponível').join(' · '); },
    ctLabel(key) { return labels[key] || jobs[key] || 'A confirmar'; },
    ctMoney(value) { return numeric(value) ? this.formatCurrency(value) : 'Indisponível'; },
    ctMonth(date) {
      if (!validMonth(date?.slice(0, 7))) return 'Mês indisponível';
      const label = new Date(date.slice(0, 7) + '-01T12:00:00Z').toLocaleDateString('pt-BR',
        { month: 'long', year: 'numeric', timeZone: 'America/Sao_Paulo' });
      return label[0].toUpperCase() + label.slice(1);
    },
    ctDate(day) { return day ? window.FarejadorTime.formatDate(day) : 'Sem data'; },
    ctPayers() { return this.ct.data.units.filter(unit => this.ct.edit.slugs.includes(unit.slug) && accepts(unit)); },
    ctCanCancel(c) {
      return !c.ends_on && ['active', 'scheduled'].includes(c.status)
        && c.starts_on >= this.ct.data.month && !c.statements.length;
    },
    ctMinMonth() {
      const { edit, data } = this.ct;
      const start = data.contracts.find(c => c.id === edit.id)?.starts_on;
      return (start > data.month ? start : data.month).slice(0, 7);
    },
    ctMayStart() {
      const data = this.ct.data;
      return this.ctUnit(this.panelPartnerSlug)?.active && data.units.filter(u => u.active).length >= 2
        && !data.contracts.some(c => !c.ends_on && ['scheduled', 'active'].includes(c.status));
    },
    async ctLoad(notice = '') {
      const state = this.ct;
      if (state.busy) return;
      serial++;
      Object.assign(state, { data: null, loading: false, error: '', notice, edit: blank() });
      if (!this.ctAllowed()) return;
      const current = this.ctTicket();
      state.loading = true;
      try {
        const data = await this.partnerApiGet(this.ctPath());
        if (!current()) return;
        if (!valid(data)) throw new Error('invalid_response');
        loaded = { member: state.member, slug: this.panelPartnerSlug, token: this.panelPartnerToken };
        state.data = data;
      } catch (error) {
        if (current()) state.error = messages[error?.code] || 'Não foi possível consultar os contratos. Atualize para conferir.';
      } finally { if (current()) state.loading = false; }
    },
    ctStart(mode, contract) {
      const state = this.ct, data = state.data;
      if (!this.ctMatches() || state.busy) return;
      state.error = state.notice = '';
      const unit = this.ctUnit(this.panelPartnerSlug);
      if (mode === 'create' && this.ctMayStart()) {
        state.edit = { ...blank(), mode, month: data.month.slice(0, 7), job: unit.job_role,
          slugs: [unit.slug], payer: accepts(unit) ? unit.slug : '' };
      } else if (contract) {
        const c = data.contracts.find(row => row.id === contract.id);
        if (!c || c.ends_on || !['active', 'scheduled'].includes(c.status)) return;
        state.edit = { ...blank(), mode, id: c.id, month: data.month.slice(0, 7),
          job: c.job_role, slugs: [...c.unit_slugs], payer: c.payer_slug };
        if (mode === 'cancelar') this.ctReview();
        else state.edit.month = this.ctMinMonth();
      }
    },
    ctReset() {
      if (!this.ct.busy) { this.ct.edit = blank(); this.ct.error = ''; }
    },
    ctProblem() {
      const { edit, data } = this.ct;
      if (!this.ctMatches() || !edit.mode) return messages.contract_unavailable;
      if (edit.mode !== 'cancelar' && (!validMonth(edit.month) || edit.month < this.ctMinMonth())) {
        return 'Escolha o mês atual ou um mês futuro dentro da vigência do contrato.';
      }
      if (edit.mode !== 'create') {
        const c = data.contracts.find(row => row.id === edit.id);
        if (!c || c.ends_on || !['active', 'scheduled'].includes(c.status)) return messages.contract_unavailable;
        if (edit.mode === 'cancelar') return this.ctCanCancel(c) ? '' : messages.payroll_period_closed;
        if (edit.mode !== 'encerrar') return messages.contract_unavailable;
        if (c.statements.some(s => s.month.slice(0, 7) > edit.month)) return messages.payroll_period_closed;
        return '';
      }
      if (!this.ctMayStart() || !Object.hasOwn(jobs, edit.job)) return messages.invalid_contract;
      if (edit.slugs.length < 2 || !edit.slugs.includes(this.panelPartnerSlug)) return 'Inclua a unidade atual e pelo menos mais uma loja.';
      if (edit.slugs.length > 100) return 'Escolha no máximo 100 lojas para este contrato.';
      if (new Set(edit.slugs).size !== edit.slugs.length || !edit.slugs.every(slug => this.ctUnit(slug)?.active)) {
        return messages.contract_unavailable;
      }
      if (data.contracts.some(c => c.status !== 'cancelled' && (!c.ends_on || c.ends_on >= edit.month + '-01'))) {
        return messages.contract_conflict;
      }
      const units = edit.slugs.map(slug => this.ctUnit(slug));
      if (units.some(u => u.salary_frequency === 'weekly' && u.base_salary > 0)) return messages.contract_weekly;
      if (!this.ctPayers().length) return 'Configure um salário mensal na unidade pagadora antes de criar o contrato.';
      if (!this.ctPayers().some(u => u.slug === edit.payer)) return 'Escolha uma unidade pagadora entre as lojas participantes.';
      if (units.some(u => u.slug !== edit.payer && (u.base_salary !== 0 || u.benefits !== 0))) return messages.payroll_payer_conflict;
      return '';
    },
    ctProposal() {
      const edit = this.ct.edit;
      if (this.ctProblem()) return null;
      if (edit.mode === 'create') {
        const { base_salary, benefits, payment_day } = this.ctUnit(edit.payer);
        return { path: this.ctPath(), body: {
          starts_on: edit.month + '-01', payer_slug: edit.payer, unit_slugs: [...edit.slugs], job_role: edit.job,
          expected: { base_salary, benefits, payment_day }, confirm: true,
        } };
      }
      const path = this.ctPath() + '/' + encodeURIComponent(edit.id) + '/' + edit.mode;
      return { path, body: edit.mode === 'encerrar' ? { ends_on: lastDay(edit.month), confirm: true } : { confirm: true } };
    },
    ctReview() {
      if (this.ct.busy) return;
      this.ct.edit.review = this.ctProposal();
      this.ct.edit.agreed = false;
    },
    async ctSave() {
      const state = this.ct, edit = state.edit, team = this.partnerColaboradores;
      if (state.busy || team.saving || !this.ctMatches() || !edit.agreed || !edit.review) return;
      const proposal = this.ctProposal();
      if (!proposal || JSON.stringify(edit.review) !== JSON.stringify(proposal)) {
        edit.review = null;
        edit.agreed = false;
        state.error = 'Confira os dados novamente antes de confirmar.';
        return;
      }
      const current = this.ctTicket();
      state.error = state.notice = '';
      state.busy = team.saving = true;
      let notice = '';
      try {
        const saved = await this.partnerApiWrite(proposal.path, 'POST', proposal.body);
        if (!current()) return;
        if (saved?.ok !== true || (edit.mode === 'create' && !saved.id)) throw new Error('confirmation_missing');
        notice = edit.mode === 'create' ? 'Contrato compartilhado registrado.'
          : edit.mode === 'encerrar' ? 'Encerramento do contrato registrado.' : 'Contrato cancelado.';
      } catch (error) {
        if (!current()) return;
        // Falha de rede pode ter ocorrido depois da escrita. Sempre consultar antes de repetir.
        state.edit = blank();
        state.data = null;
        state.error = messages[error?.code] || 'A confirmação não chegou. Atualize os contratos e confira antes de tentar de novo.';
      } finally { state.busy = team.saving = false; }
      if (notice && current()) await this.ctLoad(notice);
    },
  };
};
