/**
 * app.config.equipe.js — Bloco 2 (2026-06-12): ACESSO + COMISSÃO por PESSOA no drawer
 * do funcionário (aba Equipe). Carrega o config do funcionário selecionado e grava
 * permissões, remuneração e comissão nas mesmas APIs usadas pelo app Operação.
 * O ESTADO (funcConfigLoaded/funcPermForm/funcRemForm/funcCommForm) mora
 * na raiz (app.js). REGRA: teto 300 (npm run checar-tamanho); `this` é o objeto de app.js.
 */
window.PARCEIRO_MODULES = window.PARCEIRO_MODULES || {};
window.PARCEIRO_MODULES.configEquipe = () => ({
  funcConfigRequest: 0,
  funcConfigFor: null,
  funcConfigBaseline: null,
  funcConfigError: false,
  funcCurrentPay: null,

  funcScheduleNote(key) {
    const date = (key === 'commission' ? this.funcCommForm : this.funcRemForm).starts_on;
    if (!date || date <= this.businessTodaySaoPaulo()) return '';
    const day = this.formatDate(date);
    if (key === 'commission') return 'A alteração da comissão vale a partir de ' + day + '.';
    const member = this.funcCurrentPay;
    const current = member?.compensation_starts_on
      ? 'Salário vigente de ' + this.money(member.base_salary) + (member.salary_frequency === 'weekly' ? ' por semana.' : ' por mês.')
      : 'Sem salário vigente.';
    return 'Você está editando a remuneração para ' + day + '. ' + current;
  },

  get funcPermCount() {
    const keys = ['vendas', 'atribuir_vendas', 'negociar_preco', 'cancelar_vendas', 'ver_margem', 'minhas_vendas', 'faturamento', 'comissoes_equipe', 'estoque', 'pedidos', 'clientes', 'entregas', 'retiradas', 'batepapo', 'resumo', 'financeiro'];
    return keys.reduce((n, k) => n + (this.funcPermForm && this.funcPermForm[k] ? 1 : 0), 0);
  },

  funcConfigReady(f) {
    return !!f?.id && !!this.funcConfigBaseline && !f.revoked_at && !this.selectedFuncionario?.revoked_at
      && this.selectedFuncionario?.id === f.id && this.funcConfigLoaded && this.funcConfigFor === f.id;
  },

  // O contador também invalida a primeira resposta ao abrir A, depois B e voltar a A.
  async loadFuncConfig(f) {
    const request = ++this.funcConfigRequest;
    this.funcConfigLoaded = false;
    this.funcConfigFor = null;
    this.funcConfigBaseline = null;
    this.funcCurrentPay = null;
    this.funcConfigError = false;
    if (!f?.id || f.revoked_at || f.id !== this.selectedFuncionario?.id) return;
    const id = f.id;
    const session = this.apiToken;
    const current = () => request === this.funcConfigRequest && session === this.apiToken
      && this.selectedFuncionario?.id === id && !this.selectedFuncionario.revoked_at;
    try {
      const [perm, rem, comm] = await Promise.all([
        this.api(`equipe/${f.id}/permissoes`), this.api(`equipe/${f.id}/remuneracao`),
        this.api(`equipe/${f.id}/comissao`),
      ]);
      if (!current()) return;
      if (![perm, rem, comm].every((data) => data?.member?.id === id)
          || !perm.permissions || perm.locked) {
        this.funcConfigError = true;
        return;
      }
      const p = perm.permissions;
      this.funcPermForm = {
        negociar_preco: !!p.negociar_preco, cancelar_vendas: !!p.cancelar_vendas, ver_margem: !!p.ver_margem,
        atribuir_vendas: !!p.atribuir_vendas, minhas_vendas: p.minhas_vendas ?? !!p.vendas,
        faturamento: !!p.faturamento, comissoes_equipe: !!p.comissoes_equipe,
        compras: !!p.compras, catalogo: !!p.catalogo, colaboradores: !!p.colaboradores,
        vendas: !!p.vendas, estoque: !!p.estoque, pedidos: !!p.pedidos, clientes: !!p.clientes,
        entregas: !!p.entregas, retiradas: !!p.retiradas, batepapo: !!p.batepapo,
        resumo: !!p.resumo && !!p.faturamento, financeiro: !!p.financeiro,
      };
      this.funcPermLocked = !!perm.locked;
      this.funcJobRole = perm.member.job_role || f.job_role || 'colaborador';
      this.funcCurrentPay = rem.member;
      this.funcRemForm = {
        employment_type: rem.employment_type || 'clt', base_salary: Number(rem.base_salary || 0),
        salary_frequency: rem.salary_frequency || 'monthly', payment_day: Number(rem.payment_day || 5),
        payment_method: rem.payment_method || 'pix', starts_on: String(rem.starts_on || '').slice(0, 10),
        benefits: JSON.parse(JSON.stringify(rem.benefits || [])),
      };
      const c = comm || {};
      this.funcCommForm = {
        kind: c.kind === 'fixed' ? 'fixed' : 'percent',
        basis: c.kind === 'fixed' ? 'sale' : 'revenue',
        value: (c.value !== undefined && c.value !== null) ? Number(c.value) : 0,
        active: !!c.active, starts_on: String(c.starts_on || rem.starts_on || '').slice(0, 10),
        settlement_frequency: c.settlement_frequency || 'monthly',
        itemized: !!c.itemized,
        item_rules: JSON.parse(JSON.stringify(c.item_rules || { tire: { kind: 'none', value: 0 }, service: { kind: 'none', value: 0 }, other: { kind: 'none', value: 0 } })),
      };
      this.funcConfigBaseline = this.funcConfigSnapshot(this.funcConfigPayload());
      this.funcConfigFor = id;
      this.funcConfigLoaded = true;
      this.$nextTick(() => lucide.createIcons());
    } catch (err) {
      if (!current()) return;
      this.funcConfigError = true;
      console.warn('func_config_unavailable', err);
      this.flash(this.funcConfigMessage(err));
    }
  },

  addFuncBenefit() {
    if (this.funcRemForm.benefits.length < 12) this.funcRemForm.benefits.push({ name: '', amount: 0, active: true });
  },
  removeFuncBenefit(index) { this.funcRemForm.benefits.splice(index, 1); },

  funcConfigMessage(err) {
    const code = err?.payload?.error || err?.code || err?.message;
    if (code === 'payroll_payer_conflict') {
      return 'Outra unidade já tem salário ou benefícios para esta pessoa nesse período. Confira a unidade pagadora e as datas.';
    }
    if (code === 'collaborator_not_found') return 'Funcionário indisponível nesta unidade. Atualize a lista e tente novamente.';
    return this.errMessage(err);
  },

  funcConfigPayload() {
    return {
      job_role: this.funcJobRole || 'colaborador',
      permissions: {
        ...this.funcPermForm,
        negociar_preco: !!this.funcPermForm.vendas && !!this.funcPermForm.negociar_preco,
        cancelar_vendas: !!this.funcPermForm.vendas && !!this.funcPermForm.cancelar_vendas,
        ver_margem: !!this.funcPermForm.faturamento && !!this.funcPermForm.resumo && !!this.funcPermForm.ver_margem,
        atribuir_vendas: !!this.funcPermForm.vendas && !!this.funcPermForm.atribuir_vendas,
        vendas: !!this.funcPermForm.vendas, estoque: !!this.funcPermForm.estoque,
        pedidos: !!this.funcPermForm.pedidos, clientes: !!this.funcPermForm.clientes,
        entregas: !!this.funcPermForm.entregas, retiradas: !!this.funcPermForm.retiradas,
        batepapo: !!this.funcPermForm.batepapo, resumo: !!this.funcPermForm.faturamento && !!this.funcPermForm.resumo,
        financeiro: !!this.funcPermForm.financeiro,
      },
      compensation: {
        ...this.funcRemForm, base_salary: Number(this.funcRemForm.base_salary || 0),
        payment_day: Number(this.funcRemForm.payment_day || 5),
        benefits: this.funcRemForm.benefits.filter((item) => String(item.name || '').trim()).map((item) => ({
          name: String(item.name).trim(), amount: Number(item.amount || 0), active: item.active !== false,
        })),
      },
      commission: {
        kind: this.funcCommForm.kind === 'fixed' ? 'fixed' : 'percent',
        basis: this.funcCommForm.kind === 'fixed' ? 'sale' : 'revenue',
        value: this.funcCommForm.active ? Number(this.funcCommForm.value) : 0,
        active: !!this.funcCommForm.active, starts_on: this.funcCommForm.starts_on || this.funcRemForm.starts_on,
        settlement_frequency: this.funcCommForm.settlement_frequency,
        itemized: !!this.funcCommForm.itemized, item_rules: this.funcCommForm.item_rules,
      },
    };
  },

  // Compara os valores normalizados enviados, inclusive benefícios e regras por item.
  funcConfigSnapshot(body) {
    return {
      access: JSON.stringify([body.job_role, body.permissions]),
      compensation: JSON.stringify(body.compensation),
      commission: JSON.stringify(body.commission),
    };
  },

  async saveFuncConfig(f) {
    if (this.saving || !this.funcConfigReady(f)) return;
    const body = this.funcConfigPayload();
    const snapshot = this.funcConfigSnapshot(body);
    body.sections = Object.keys(snapshot).filter((key) => snapshot[key] !== this.funcConfigBaseline[key]);
    if (!body.sections.length) { this.flash('Nenhuma alteração para salvar.'); return; }
    // Comissão ligada exige valor > 0 (senão é "ativa" pagando zero — confunde).
    if (body.sections.includes('commission') && this.funcCommForm.active && !this.funcCommForm.itemized) {
      const v = Number(this.funcCommForm.value);
      if (!Number.isFinite(v) || v <= 0) { this.flash('Informe o valor da comissão (maior que zero) ou desligue a comissão.'); return; }
      if (this.funcCommForm.kind === 'percent' && v > 100) { this.flash('Comissão em % não pode passar de 100.'); return; }
    }
    const request = this.funcConfigRequest;
    const session = this.apiToken;
    const current = () => request === this.funcConfigRequest && session === this.apiToken
      && this.funcConfigReady(f);
    this.saving = true; this.savingAction = 'funcConfig';
    try {
      const saved = await this.api(`equipe/${f.id}/configuracao`, {
        method: 'PUT', body: JSON.stringify(body),
      });
      if (!current()) return;
      if (saved?.compensation?.member?.id === f.id) this.funcCurrentPay = saved.compensation.member;
      this.funcConfigBaseline = snapshot;
      if (body.sections.includes('access')) f.job_role = body.job_role;
      this.flash('Alterações salvas.', 'success');
    } catch (err) {
      if (current()) this.flash(this.funcConfigMessage(err));
    } finally {
      this.saving = false; this.savingAction = '';
    }
  },
});
