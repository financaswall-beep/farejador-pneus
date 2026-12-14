// Os modelos preenchem o formulário. A autorização permanece no servidor.
window.PAINEL_MODULES = window.PAINEL_MODULES || {};
window.PAINEL_MODULES.partnerColaboradoresPermissions = function () {
  const groups = [
    { title: 'Balcão', keys: ['vendas', 'atribuir_vendas', 'negociar_preco', 'cancelar_vendas'] },
    { title: 'Consultas', keys: ['minhas_vendas', 'faturamento', 'comissoes_equipe', 'ver_margem'] },
    { title: 'Demais módulos', keys: ['resumo', 'estoque', 'pedidos', 'clientes', 'entregas',
      'retiradas', 'batepapo', 'financeiro', 'compras', 'colaboradores', 'catalogo'] },
  ];
  const keys = groups.flatMap(group => group.keys);
  return {
    partnerColaboradoresVisiblePermissionKeys() { return keys; },
    partnerColaboradoresPermissionGroups() { return groups; },
    partnerPermissionDisabled(key) {
      const state = this.partnerColaboradores;
      const access = state.detail.permissions;
      return !state.selected?.active || state.saving
        || (['atribuir_vendas', 'negociar_preco', 'cancelar_vendas'].includes(key) && !access.vendas)
        || (key === 'ver_margem' && (!access.resumo || !access.faturamento))
        || (key === 'resumo' && !access.faturamento);
    },
    partnerPermissionChange(key, enabled) {
      const state = this.partnerColaboradores;
      state.permissionModel = 'custom';
      if (!enabled && key === 'vendas') Object.assign(state.detail.permissions, {
        atribuir_vendas: false, negociar_preco: false, cancelar_vendas: false,
      });
      if (!enabled && (key === 'resumo' || key === 'faturamento')) state.detail.permissions.ver_margem = false;
      if (key === 'faturamento' && !enabled) state.detail.permissions.resumo = false;
    },
    partnerColaboradoresPermissionRows() { return this.partnerColaboradoresFiltered(); },
    partnerColaboradoresPermissionCountLabel(row) {
      if (row?.access_suspended_at && row.active) return 'Acesso suspenso';
      return `${keys.filter(key => row?.permissions?.[key]).length} módulos`;
    },
    partnerColaboradoresWithoutPanelAccess() {
      return this.partnerColaboradores.rows.filter((row) => !row.active || row.access_suspended_at).length;
    },
    partnerColaboradoresUnusedAccessCount() {
      const limit = Date.now() - (30 * 24 * 60 * 60 * 1000);
      return this.partnerColaboradores.rows.filter((row) => row.active && !row.access_suspended_at && row.last_used_at
        && new Date(row.last_used_at).getTime() < limit).length;
    },
    partnerColaboradoresLastAccess(row) {
      if (!row?.last_used_at) return 'Nunca acessou';
      const date = new Date(row.last_used_at);
      if (Number.isNaN(date.getTime())) return 'Nunca acessou';
      const opts = { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' };
      return new Intl.DateTimeFormat('pt-BR', opts).format(date);
    },
    partnerColaboradoresPermissionMeta(key) {
      return ({
        vendas: ['Registrar vendas', 'Abrir e concluir vendas no balcão', 'shopping-cart'],
        atribuir_vendas: ['Atribuir vendas', 'Exige permissão para registrar vendas', 'user-round-check'],
        negociar_preco: ['Negociar preço', 'Editar valores e aplicar descontos no Balcão', 'tag'],
        cancelar_vendas: ['Cancelar vendas', 'Cancelar vendas concluídas da unidade', 'receipt'],
        ver_margem: ['Custos e margem', 'Exige Resumo e Faturamento da loja', 'chart-column'],
        minhas_vendas: ['Próprias vendas', 'Ver suas vendas e comissões', 'receipt'],
        faturamento: ['Faturamento da loja', 'Ver vendas e total da unidade', 'chart-column'],
        comissoes_equipe: ['Comissões da equipe', 'Ver comissões de outros vendedores', 'users'],
        resumo: ['Resumo da loja', 'Exige acesso ao faturamento da loja', 'gauge'],
        retiradas: ['Retiradas', 'Atender pedidos reservados pelo Bot', 'package-check'],
        clientes: ['Clientes', 'Consultar e acompanhar clientes', 'users'],
        pedidos: ['Pedidos', 'Consultar pedidos da unidade', 'clipboard-list'],
        compras: ['Compras', 'Registrar compras e recebimentos', 'shopping-cart'],
        estoque: ['Estoque', 'Consultar e movimentar estoque', 'package'],
        entregas: ['Logística', 'Rotas e entregas locais', 'truck'],
        financeiro: ['Financeiro', 'Caixa, cobranças e despesas', 'circle-dollar-sign'],
        batepapo: ['Avisos', 'Pedidos de foto da unidade', 'bell'],
        colaboradores: ['Colaboradores', 'Consultar a equipe local', 'users-round'],
        catalogo: ['Catálogo', 'Produtos e preços da unidade', 'tag'],
      })[key] || [key, '', 'shield-check'];
    },
    partnerColaboradoresApplyPermissionModel() {
      const presets = {
        vendedor: ['vendas', 'minhas_vendas', 'retiradas', 'clientes', 'pedidos', 'catalogo'],
        caixa: ['vendas', 'minhas_vendas', 'retiradas', 'clientes', 'pedidos', 'financeiro'],
        estoque: ['compras', 'estoque', 'pedidos', 'retiradas', 'catalogo'],
        entregador: ['entregas', 'pedidos'],
        gerente: ['vendas', 'atribuir_vendas', 'minhas_vendas', 'faturamento', 'comissoes_equipe',
          'resumo', 'estoque', 'pedidos', 'clientes', 'entregas', 'retiradas', 'compras', 'colaboradores', 'catalogo'],
      };
      const selected = presets[this.partnerColaboradores.permissionModel];
      if (!selected) return;
      if (this.partnerColaboradores.permissionModel === 'gerente') this.partnerColaboradores.detail.job_role = 'gerente';
      this.partnerColaboradores.detail.permissions = Object.fromEntries(keys.map(key => [key, selected.includes(key)]));
    },
    async partnerColaboradoresOpenPermissions(row) {
      if (this.partnerColaboradores.saving) return;
      this.partnerColaboradores.permissionModel = 'custom';
      await this.partnerColaboradoresOpen(row);
    },
    async partnerColaboradoresSavePermissions() {
      const state = this.partnerColaboradores;
      if (!state.selected?.id || state.selected.active === false || state.saving || state.detailLoading
        || state.detail.loadedFor !== state.selected.id) return;
      state.saving = true; state.detailError = null;
      try {
        const { job_role, originalJob, permissions } = state.detail;
        const body = Object.fromEntries(keys.map(key => [key, Boolean(permissions[key])]));
        if (job_role && job_role !== originalJob) body.job_role = job_role;
        await this.partnerApiWrite(`equipe/${encodeURIComponent(state.selected.id)}/permissoes`, 'PUT', body);
        state.notice = `Permissões de ${state.selected.name || state.selected.username} atualizadas. A sessão anterior foi encerrada.`;
        await this.loadPartnerColaboradores();
      } catch (_) { state.detailError = 'Não foi possível salvar as permissões.'; }
      finally { state.saving = false; }
    },
    async partnerColaboradoresEndSessions() {
      const state = this.partnerColaboradores;
      if (!state.selected?.id || state.saving) return;
      state.saving = true;
      try {
        await this.partnerApiWrite(`funcionarios/${encodeURIComponent(state.selected.id)}/encerrar-sessoes`, 'POST', {});
        state.notice = `Sessões de ${state.selected.name || state.selected.username} encerradas.`;
      } catch (_) { state.detailError = 'Não foi possível encerrar as sessões.'; }
      finally { state.saving = false; }
    },
  };
};
