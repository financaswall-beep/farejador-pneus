// Equipe do parceiro. Somente o dono gerencia remuneração e acessos.
window.PAINEL_MODULES = window.PAINEL_MODULES || {};
window.PAINEL_MODULES.partnerColaboradores = function () {
  const permissions = () => ({
    vendas: false, atribuir_vendas: false, minhas_vendas: false, faturamento: false, comissoes_equipe: false,
    estoque: false, pedidos: false, clientes: false, entregas: false, retiradas: false, batepapo: false, resumo: false, financeiro: false,
    compras: false, colaboradores: false, catalogo: false,
  });
  const rules = () => ({
    tire: { kind: 'none', value: 0 }, service: { kind: 'none', value: 0 }, other: { kind: 'none', value: 0 },
  });
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const emptyDetail = () => ({
    permissions: permissions(), job_role: 'colaborador',
    compensation: {
      employment_type: 'outro', base_salary: 0, salary_frequency: 'monthly',
      payment_day: 5, payment_method: 'pix', starts_on: today(), benefits: [],
    },
    commission: {
      kind: 'percent', basis: 'revenue', value: 0, active: false, starts_on: today(),
      settlement_frequency: 'monthly', itemized: false, item_rules: rules(),
    },
  });
  function configuration(detail) {
    const { commission, compensation } = detail;
    return {
      job_role: detail.job_role,
      permissions: Object.fromEntries(Object.keys(permissions()).map((key) => [key, Boolean(detail.permissions[key])])),
      compensation: {
        ...compensation, base_salary: Number(compensation.base_salary || 0), payment_day: Number(compensation.payment_day || 5),
        benefits: compensation.benefits.filter((item) => String(item.name || '').trim())
          .map((item) => ({ name: String(item.name).trim(), amount: Number(item.amount || 0), active: item.active !== false })),
      },
      commission: {
        ...commission, kind: commission.kind === 'fixed' ? 'fixed' : 'percent',
        basis: commission.kind === 'fixed' ? 'sale' : 'revenue',
        value: commission.active ? Number(commission.value || 0) : 0,
      },
    };
  }
  const snapshot = (body) => ({
    access: JSON.stringify([body.job_role, body.permissions]),
    compensation: JSON.stringify(body.compensation),
    commission: JSON.stringify(body.commission),
  });
  function configurationError(error, fallback) {
    const code = error?.code || error?.message;
    if (code === 'payroll_payer_conflict') {
      return 'Outra unidade já tem salário ou benefícios para esta pessoa nesse período. Confira a unidade pagadora e as datas.';
    }
    return code === 'collaborator_not_found' ? 'Colaborador indisponível nesta unidade. Atualize a lista e tente novamente.' : fallback;
  }
  return {
    partnerColaboradores: {
      rows: [], activeCount: 0, loading: false, error: null, notice: '', request: 0,
      unitName: '', commissionTotal: 0, tab: 'equipe', q: '', filter: 'active', remunerationFilter: 'all',
      permissionModel: 'custom',
      selected: null, detail: emptyDetail(),
      detailRequest: 0, detailLoading: false, detailError: null, saving: false,
      create: { open: false, name: '', username: '', password: '', role: 'colaborador', error: '' },
      password: { open: false, value: '', error: '' },
    },
    partnerColaboradoresOwner() {
      return this.isPartnerPanel() && this.panelWorkplace?.role === 'owner';
    },
    partnerColaboradoresCanView() {
      return this.isPartnerPanel() && (this.partnerColaboradoresOwner()
        || this.hasPanelModule?.('colaboradores'));
    },
    async loadPartnerColaboradores() {
      if (!this.partnerColaboradoresCanView()) return;
      const state = this.partnerColaboradores;
      const request = ++state.request;
      state.loading = true;
      state.error = null;
      try {
        const [team, accounts] = await Promise.all([
          this.partnerApiGet('equipe'),
          this.partnerColaboradoresOwner() ? this.partnerApiGet('funcionarios') : Promise.resolve({ rows: [] }),
        ]);
        if (request !== state.request) return;
        const byId = new Map((accounts.rows || []).map((row) => [row.id, row]));
        state.rows = (team.members || []).map((member) => ({
          ...member, ...(byId.get(member.id) || {}), active: member.active !== false && !byId.get(member.id)?.revoked_at,
        }));
        state.unitName = team.unit_name || this.panelWorkplace?.unit_name || this.panelWorkplace?.name || 'Unidade';
        state.commissionTotal = Number(team.commission_total || 0);
        state.activeCount = state.rows.filter((row) => row.active).length;
        if (state.selected?.id) state.selected = state.rows.find((row) => row.id === state.selected.id) || null;
      } catch (_) {
        if (request === state.request) state.error = 'Não foi possível carregar os colaboradores.';
      } finally {
        if (request === state.request) state.loading = false;
        this.$nextTick(() => lucide.createIcons());
      }
    },
    partnerColaboradoresFiltered() {
      const state = this.partnerColaboradores;
      const query = String(state.q || '').trim().toLocaleLowerCase('pt-BR');
      return state.rows.filter((row) => {
        if (state.filter === 'active' && !row.active) return false;
        if (state.filter === 'inactive' && row.active) return false;
        if (!query) return true;
        return [row.name, row.label, row.username, row.role, row.job_role]
          .filter(Boolean).join(' ').toLocaleLowerCase('pt-BR').includes(query);
      });
    },
    partnerColaboradoresInitials(row) {
      return String(row.name || row.label || row.username || '?').trim().split(/\s+/)
        .slice(0, 2).map((part) => part[0]).join('').toUpperCase();
    },
    partnerColaboradoresAccessCount() {
      return this.partnerColaboradores.rows.filter((row) => row.active && !row.access_suspended_at && row.username).length;
    },
    partnerColaboradoresPermissionLabels(row) {
      return Object.entries(row.permissions || {}).filter(([, enabled]) => enabled)
        .map(([key]) => this.partnerColaboradoresPermissionMeta(key)[0]).slice(0, 3);
    },
    partnerColaboradoresPermissionCount() { return Object.values(this.partnerColaboradores.detail.permissions).filter(Boolean).length; },
    partnerTeamItem(key) {
      const rule = this.partnerColaboradores.detail.commission.item_rules[key];
      if (!rule || rule.kind === 'none') return 'Sem comissão';
      return rule.kind === 'fixed' ? this.formatCurrency(rule.value) + ' por pneu' : Number(rule.value).toLocaleString('pt-BR') + '%';
    },
    partnerTeamSchedule(key) {
      const detail = this.partnerColaboradores.detail, date = detail[key].starts_on;
      if (!detail.loadedFor || !date) return '';
      const day = window.FarejadorTime.formatDate(date);
      if (date <= this.businessTodaySaoPaulo()) return 'Início da vigência em ' + day + '.';
      if (key === 'commission') return 'A alteração da comissão vale a partir de ' + day + '.';
      const member = detail.currentPay;
      const current = member?.compensation_starts_on
        ? 'Salário vigente de ' + this.formatCurrency(member.base_salary) + (member.salary_frequency === 'weekly' ? ' por semana.' : ' por mês.')
        : 'Sem salário vigente.';
      return 'Você está editando a remuneração para ' + day + '. ' + current;
    },
    async partnerColaboradoresOpen(row) {
      const state = this.partnerColaboradores;
      if (!row?.id || state.saving) return;
      const request = ++state.detailRequest;
      const token = this.panelPartnerToken;
      const current = () => state.detailRequest === request && state.selected?.id === row.id && token === this.panelPartnerToken;
      state.selected = row;
      state.detail = emptyDetail();
      state.detailError = null;
      state.detailLoading = row.active !== false && !row.revoked_at;
      if (!state.detailLoading) return;
      try {
        const [access, compensation, commission] = await Promise.all([
          this.partnerApiGet(`equipe/${encodeURIComponent(row.id)}/permissoes`),
          this.partnerApiGet(`equipe/${encodeURIComponent(row.id)}/remuneracao`),
          this.partnerApiGet(`equipe/${encodeURIComponent(row.id)}/comissao`),
        ]);
        if (!current()) return;
        if (![access, compensation, commission].every((data) => data?.member?.id === row.id)
            || !access.permissions || access.locked) throw new Error('collaborator_not_found');
        const job = access.member.job_role || row.job_role || 'colaborador';
        state.detail = {
          loadedFor: row.id, currentPay: compensation.member,
          permissions: { ...permissions(), ...(access.permissions || {}) },
          job_role: job, originalJob: job,
          compensation: {
            employment_type: compensation.employment_type || 'outro',
            base_salary: Number(compensation.base_salary || 0),
            salary_frequency: compensation.salary_frequency || 'monthly',
            payment_day: Number(compensation.payment_day || 5),
            payment_method: compensation.payment_method || 'pix',
            starts_on: String(compensation.starts_on || today()).slice(0, 10),
            benefits: (compensation.benefits || []).map((item) => ({ ...item, amount: Number(item.amount || 0) })),
          },
          commission: {
            kind: commission.kind === 'fixed' ? 'fixed' : 'percent',
            basis: commission.kind === 'fixed' ? 'sale' : 'revenue',
            value: Number(commission.value || 0), active: Boolean(commission.active),
            starts_on: String(commission.starts_on || today()).slice(0, 10),
            settlement_frequency: commission.settlement_frequency || 'monthly',
            itemized: Boolean(commission.itemized),
            item_rules: { ...rules(), ...(commission.item_rules || {}) },
          },
        };
        state.detail.baseline = snapshot(configuration(state.detail));
      } catch (error) {
        if (current()) state.detailError = configurationError(error, 'Falha ao carregar a configuração. Selecione o colaborador novamente.');
      } finally {
        if (current()) state.detailLoading = false;
        this.$nextTick(() => lucide.createIcons());
      }
    },
    partnerColaboradoresClose() {
      if (!this.partnerColaboradores.saving) this.partnerColaboradores.selected = null;
    },
    async partnerColaboradoresSave() {
      const state = this.partnerColaboradores;
      const { selected, detail, detailRequest } = state;
      if (!selected?.id || selected.active === false || state.saving || state.detailLoading
          || !detail.baseline || detail.loadedFor !== selected.id) return;
      const token = this.panelPartnerToken;
      const current = () => state.detailRequest === detailRequest && state.selected?.id === selected.id && token === this.panelPartnerToken;
      const body = configuration(detail);
      const sent = snapshot(body);
      // A aba de remuneração não deve aplicar rascunhos de permissões.
      body.sections = Object.keys(sent).filter((key) => sent[key] !== detail.baseline[key]
        && (key !== 'access' || state.tab === 'equipe'));
      state.detailError = null;
      state.notice = '';
      if (!body.sections.length) { state.notice = 'Nenhuma alteração para salvar.'; return; }
      const commission = body.commission;
      if (body.sections.includes('commission') && commission.active && !commission.itemized && !(commission.value > 0)) {
        state.detailError = 'Informe o valor da comissão ou desative-a.';
        return;
      }
      state.saving = true;
      try {
        const saved = await this.partnerApiWrite(`equipe/${encodeURIComponent(selected.id)}/configuracao`, 'PUT', body);
        if (!current()) return;
        if (saved?.compensation?.member?.id === selected.id) detail.currentPay = saved.compensation.member;
        for (const key of body.sections) detail.baseline[key] = sent[key];
        state.notice = 'Configuração do colaborador salva.';
        await this.loadPartnerColaboradores();
      } catch (error) {
        if (current()) state.detailError = configurationError(error, 'Não foi possível salvar a configuração.');
      } finally { state.saving = false; }
    },
    partnerColaboradoresOpenCreate() {
      this.partnerColaboradores.create = {
        open: true, name: '', username: '', password: '', role: 'colaborador', error: '',
      };
    },
    partnerColaboradoresNormalizeUsername(value) {
      return String(value || '').trim().normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/\s+/g, '.').replace(/[^a-z0-9._-]+/g, '')
        .replace(/\.{2,}/g, '.').replace(/^[._-]+|[._-]+$/g, '')
        .slice(0, 60);
    },
    async partnerColaboradoresCreate() {
      const state = this.partnerColaboradores;
      const form = state.create;
      const username = this.partnerColaboradoresNormalizeUsername(form.username);
      form.username = username;
      if (String(form.name).trim().length < 2 || username.length < 3
          || String(form.password).length < 12) {
        form.error = 'Preencha nome, usuário e uma senha com pelo menos 12 caracteres.';
        return;
      }
      state.saving = true;
      form.error = '';
      try {
        await this.partnerApiWrite('equipe', 'POST', {
          name: String(form.name).trim(), username,
          password: form.password, role: form.role,
        });
        form.open = false;
        form.password = '';
        state.notice = 'Colaborador criado.';
        await this.loadPartnerColaboradores();
      } catch (error) {
        const code = error?.code || error?.message;
        form.error = code === 'username_taken' ? 'Este usuário já está em uso.'
          : code === 'usuario_invalido' ? 'Use letras, números, ponto, traço ou sublinhado no usuário.'
            : 'Não foi possível criar o colaborador.';
      } finally { state.saving = false; }
    },
    partnerColaboradoresOpenPassword() {
      this.partnerColaboradores.password = { open: true, value: '', error: '' };
    },
    async partnerColaboradoresResetPassword() {
      const state = this.partnerColaboradores;
      if (!state.selected?.id || String(state.password.value).length < 12) {
        state.password.error = 'A nova senha precisa ter pelo menos 12 caracteres.';
        return;
      }
      state.saving = true;
      try {
        const path = `funcionarios/${encodeURIComponent(state.selected.id)}/reset-senha`;
        await this.partnerApiWrite(path, 'POST', { password: state.password.value });
        state.password = { open: false, value: '', error: '' };
        state.notice = 'Senha redefinida e sessões antigas encerradas.';
      } catch (err) {
        state.password.error = (err?.code || err?.message) === 'personal_password_required'
          ? 'Esta senha é pessoal. A própria pessoa deve alterá-la no perfil com a senha atual.'
          : 'Não foi possível redefinir a senha.';
      } finally { state.saving = false; }
    },
    async partnerColaboradoresSetActive(row, active) {
      const state = this.partnerColaboradores;
      if (!row?.id || state.saving) return;
      state.saving = true;
      try {
        if (active) await this.partnerApiWrite(`funcionarios/${encodeURIComponent(row.id)}/reativar`, 'POST', {});
        else await this.partnerApiWrite(`funcionarios/${encodeURIComponent(row.id)}`, 'DELETE', {});
        state.notice = active ? 'Novo período de trabalho iniciado.' : 'Vínculo encerrado nesta unidade.';
        if (state.selected?.id === row.id) state.selected = null;
        await this.loadPartnerColaboradores();
      } catch (error) { state.error = configurationError(error, 'Não foi possível alterar o acesso.'); }
      finally { state.saving = false; }
    },
  };
};
