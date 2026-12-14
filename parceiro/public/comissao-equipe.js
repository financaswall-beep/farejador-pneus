// Componente das duas entradas de Colaboradores. A leitura, a gravação por
// seção e o descarte de respostas tardias continuam no módulo da equipe.
window.FarejadorComissao = function (tab) {
  const groups = [
    { id: 'tire', label: 'Pneus' },
    { id: 'service', label: 'Serviços' },
    { id: 'other', label: 'Outros' },
  ];
  let scope;
  const original = detail => JSON.parse(detail.baseline.commission);
  const empty = () => ({ kind: 'none', value: 0 });
  function validAmount(rule, fixed) {
    return (rule.kind === 'percent' || (fixed && rule.kind === 'fixed'))
      && Number.isFinite(rule.value) && rule.value > 0
      && rule.value <= (rule.kind === 'percent' ? 100 : 10_000_000)
      && Math.abs(rule.value * 100 - Math.round(rule.value * 100)) < 1e-7;
  }
  return {
    ccGrupos: groups,
    ccDisponivel() {
      const { selected, detail, detailLoading, detailRequest, tab: current } = this.partnerColaboradores;
      if (!this.partnerColaboradoresOwner() || this.currentPage !== 'colaboradores' || current !== tab
        || !selected?.active || selected.revoked_at || !this.panelPartnerSlug || !this.panelPartnerToken
        || detailLoading || !detail.baseline || detail.loadedFor !== selected.id) return false;
      // O formulário inline sobrevive à troca de colaborador. Só um novo
      // detalhe carregado pode estabelecer outra unidade ou sessão.
      if (scope?.detail !== detail) {
        scope = { detail, detailRequest, unit: this.panelPartnerSlug, token: this.panelPartnerToken };
      }
      return scope.detailRequest === detailRequest && scope.unit === this.panelPartnerSlug
        && scope.token === this.panelPartnerToken;
    },
    ccPorItem(enabled) {
      if (!this.ccDisponivel() || this.partnerColaboradores.saving) return;
      const { detail } = this.partnerColaboradores;
      const rule = detail.commission;
      if (!enabled && rule.itemized && original(detail).itemized) {
        // A API mantém um valor representativo por compatibilidade. Ele
        // nunca deve virar automaticamente uma comissão sobre a venda toda.
        rule.kind = 'percent';
        rule.value = null;
      }
      rule.itemized = enabled;
    },
    ccAvisoData() {
      const { detail } = this.partnerColaboradores;
      if (!detail.baseline) return '';
      const saved = original(detail), date = detail.commission.starts_on;
      if (!date) return 'Informe a data de início.';
      if (saved.starts_on > date) {
        return 'A regra de ' + window.FarejadorTime.formatDate(saved.starts_on) + ' continua cadastrada.';
      }
      return saved.starts_on === date && saved.active
        ? 'Salvar nessa data substitui a regra da mesma vigência.'
        : 'A data de efetivação da venda define qual regra será usada.';
    },
    ccPrevia() {
      const rule = this.partnerColaboradores.detail.commission;
      if (!rule.active) return 'Comissão desativada a partir da data escolhida.';
      const frequency = rule.settlement_frequency === 'weekly' ? 'semanal' : 'mensal';
      if (rule.itemized) return 'Por tipo de item · Acerto ' + frequency;
      if (!validAmount(rule, true)) return 'Informe o valor da comissão geral.';
      const amount = rule.kind === 'fixed' ? this.formatCurrency(rule.value) + ' por venda'
        : rule.value.toLocaleString('pt-BR') + '% sobre vendas';
      return amount + ' · Acerto ' + frequency;
    },
    ccValidar() {
      const state = this.partnerColaboradores;
      if (!this.ccDisponivel() || state.saving) return false;
      const { commission: rule, baseline } = state.detail;
      const fail = message => { state.detailError = message; return false; };
      // Uma alteração de salário ou de acesso não edita a comissão já carregada.
      const body = { ...rule, basis: rule.kind === 'fixed' ? 'sale' : 'revenue',
        value: rule.active ? Number(rule.value || 0) : 0 };
      if (JSON.stringify(body) === baseline.commission) return true;
      const date = new Date(rule.starts_on + 'T00:00:00Z');
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== rule.starts_on) {
        return fail('Informe uma data de vigência válida.');
      }
      if (!rule.active) {
        // Encerrar preserva a configuração salva, inclusive as regras por item.
        Object.assign(rule, original(state.detail), { active: false, starts_on: rule.starts_on });
        return true;
      }
      if (!rule.itemized) {
        if (!validAmount(rule, true)) return fail('Informe uma comissão positiva com até duas casas decimais e percentual de até 100%.');
        for (const group of groups) rule.item_rules[group.id] = empty();
        return true;
      }
      let chosen = false;
      for (const { id, label } of groups) {
        const item = rule.item_rules[id];
        if (item.kind === 'none') { item.value = 0; continue; }
        if (!validAmount(item, id === 'tire')) return fail('Confira o valor em ' + label + '. Use até duas casas decimais e percentual de até 100%.');
        chosen = true;
      }
      if (!chosen) return fail('Escolha pelo menos um tipo de item ou desative a comissão.');
      // A regra geral oculta não participa do cálculo. O servidor escolhe
      // o valor representativo para clientes anteriores.
      if (!validAmount(rule, true)) { rule.value = 0; rule.kind = 'percent'; }
      return true;
    },
  };
};
