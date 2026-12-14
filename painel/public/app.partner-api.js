// Encanamento compartilhado das telas modernas do parceiro. O token ps_ nunca
// entra em apiGet/admin: ele só é anexado a URLs /parceiro/:slug/api/*.
window.PAINEL_MODULES = window.PAINEL_MODULES || {};
window.PAINEL_MODULES.partnerColaboradoresAccess = function () {
  return {
    partnerPermissionPreview() {
      const permissions = this.partnerColaboradores.detail.permissions;
      const names = this.partnerColaboradoresVisiblePermissionKeys().filter(key => permissions?.[key]).map(key => this.partnerColaboradoresPermissionMeta(key)[0]);
      return 'Acessos após salvar nesta unidade — ' + (names.join(', ') || 'Nenhum');
    },
    async partnerStaffAccess(action) {
      const state = this.partnerColaboradores;
      const row = state.selected;
      if (!row?.id || !this.partnerColaboradoresOwner() || state.saving || state.detailLoading) return;
      const name = row.name || row.label || row.username || 'este funcionário';
      const unit = state.unitName || 'esta unidade';
      if (!row.active) {
        if (action === 'hire' && window.confirm('Iniciar um novo período de trabalho para ' + name + ' em ' + unit + '?')) {
          await this.partnerColaboradoresSetActive(row, true);
        }
        return;
      }
      if (action === 'end') {
        if (window.confirm('Desligar ' + name + ' de ' + unit + '? Isso encerra o período de trabalho e o acesso nesta loja. Para uma pausa, use Suspender acesso. Se houver contrato compartilhado, a folha continua até o dono encerrá-lo na aba Contratos do painel moderno.')) {
          await this.partnerColaboradoresSetActive(row, false);
        }
        return;
      }
      if (action !== 'pause') return;
      const suspended = !row.access_suspended_at;
      if (!window.confirm((suspended ? 'Suspender' : 'Liberar') + ' o acesso de ' + name + ' em ' + unit + '? O contrato, a remuneração e as outras lojas serão preservados.')) return;
      state.saving = true;
      state.detailError = null;
      try {
        await this.partnerApiWrite('funcionarios/' + encodeURIComponent(row.id) + '/acesso', 'PUT', { suspended });
        state.notice = suspended ? 'Acesso suspenso só nesta loja. Contrato mantido.' : 'Acesso liberado com as mesmas permissões.';
        await this.loadPartnerColaboradores();
      } catch (_) {
        state.detailError = 'Não foi possível alterar o acesso. Atualize os dados e tente novamente.';
      } finally { state.saving = false; }
    },
  };
};

window.PAINEL_MODULES.partnerApi = function () {
  let writes = 0;
  function clearPartnerSession(app, slug) {
    window.FarejadorInvites?.close();
    app.partnerVendasClose?.(true);
    app.partnerVendasResetScope?.();
    if (slug) {
      sessionStorage.removeItem(`farejador_partner_token_${slug}`);
      localStorage.removeItem(`farejador_partner_token_${slug}`);
    }
    sessionStorage.removeItem('farejador_panel_workplace');
    app.adminAuthenticated = false;
    app.panelPartnerToken = '';
  }
  return {
    panelSelectedPartner() {
      try {
        const selected = JSON.parse(sessionStorage.getItem('farejador_panel_workplace') || 'null');
        return selected?.kind === 'partner' && selected?.modern_panel_enabled === true
          ? selected : null;
      } catch (_) {
        return null;
      }
    },

    async ensurePartnerPanelCredentials(selected) {
      const slug = String(selected.slug || '');
      const tokenKey = `farejador_partner_token_${slug}`;
      const token = sessionStorage.getItem(tokenKey) || localStorage.getItem(tokenKey) || '';
      if (!slug || !/^ps_[a-f0-9]{64}$/.test(token)) {
        this.partnerPanelUnauthorized(slug);
        return false;
      }
      const response = await fetch(`/parceiro/${encodeURIComponent(slug)}/api/me`, {
        credentials: 'same-origin', cache: 'no-store', headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        this.partnerPanelUnauthorized(slug);
        return false;
      }
      const me = await response.json();
      if (me.slug !== slug || !me.permissions || typeof me.permissions !== 'object') {
        this.partnerPanelUnauthorized(slug);
        return false;
      }
      if (me.modern_panel_enabled !== true) {
        sessionStorage.removeItem('farejador_panel_workplace');
        location.replace(`/parceiro/${encodeURIComponent(slug)}/`);
        return false;
      }
      if (this.panelPartnerToken !== token || this.panelPartnerSlug !== slug) {
        this.partnerVendasClose?.(true);
        this.partnerVendasResetScope?.();
      }
      if (this.partnerVendas) {
        if (!me.permissions.vendas) this.partnerVendasClose?.(true);
        else {
          const legacy = me.username && '2w_checkout_attempt:' + JSON.stringify(['partner', slug, me.username]);
          this.partnerVendas.recovery ||= window.FarejadorSaleRecovery?.bind(me.sale_recovery_scope, legacy)
            || { blocked: true, refresh: () => true };
        }
      }
      this.panelScope = 'partner';
      this.panelPartnerSlug = slug;
      this.panelPartnerToken = token;
      this.panelWorkplace = {
        id: selected.id, kind: 'partner', slug, name: me.unit_name || selected.name || slug,
        role: me.role, can_compare_units: me.can_compare_units === true,
      };
      this.panelModules = Object.entries(me.permissions)
        .filter(([, allowed]) => allowed === true).map(([module]) => module);
      const partnerOnlyModules = me.permissions.entregas === true ? ['logistica'] : [];
      this.panelModules = [...new Set([...this.panelModules, ...partnerOnlyModules])];
      // Marketing, Bot e Rede não entram: não existem na projeção da unidade.
      this.adminUser = null;
      this.operatorLabel = me.display_name || me.username || 'Operador';
      this.adminAuthenticated = true;
      if (!this.panelPageEnabled(this.currentPage)) {
        this.currentPage = this.firstPanelPage() || 'resumo';
      }
      window.FarejadorUnits?.mount({
        anchor: document.getElementById('panel-unit-anchor'),
        id: 'partner:' + slug, channel: 'panel', token,
        canSwitch: () => {
          const sale = this.partnerVendas?.form;
          if (writes || sale?.saving || this.partnerColaboradores?.saving)
            return 'Aguarde a conclusão do envio antes de trocar de unidade.';
          if (this.panelWorkplace?.editingCustomer)
            return 'Salve ou cancele a edição do cliente antes de trocar de unidade.';
          if (this.panelWorkplace?.preparingPhoto)
            return 'Conclua o envio ou descarte a foto antes de trocar de unidade.';
          if (this.partnerVendas?.recovery?.refresh())
            return 'Verifique a venda pendente em Vendas antes de trocar de unidade.';
          if (sale?.open || sale?.items?.length || sale?.idempotency_key)
            return 'Conclua ou cancele a venda antes de trocar de unidade.';
          const forms = [
            this.partnerCompras?.form, this.partnerComprasReceipt, this.partnerEstoque?.count,
            this.partnerEstoqueNew, this.partnerEstoqueBalance, this.partnerEstoquePrice,
            this.partnerColaboradores?.create, this.partnerColaboradores?.password,
          ];
          if (forms.some(form => form?.open || form?.saving))
            return 'Conclua ou cancele a edição antes de trocar de unidade.';
          return true;
        },
        clear: () => clearPartnerSession(this, slug),
      });
      return true;
    },

    partnerApiResourceUrl(resource) {
      if (!this.adminAuthenticated || !this.isPartnerPanel()) {
        throw new Error('missing_partner_session');
      }
      if (!/^[a-z0-9][a-z0-9/_?=&.-]*$/i.test(resource) || resource.includes('..')) {
        throw new Error('invalid_partner_resource');
      }
      return `/parceiro/${encodeURIComponent(this.panelPartnerSlug)}/api/${resource}`;
    },

    async partnerApiFetch(resource, options = {}) {
      const method = String(options.method || 'GET').toUpperCase();
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
        throw new Error('invalid_partner_method');
      }
      const { customerQuery, ...init } = options;
      const url = this.partnerApiResourceUrl(resource);
      const search = resource === 'clientes/buscar' && customerQuery
        ? '?q=' + encodeURIComponent(customerQuery) : '';
      const response = await fetch(url + search, {
        ...init,
        method,
        credentials: 'same-origin',
        headers: { ...(options.headers || {}), Authorization: `Bearer ${this.panelPartnerToken}` },
      });
      if (response.status === 401) this.partnerPanelUnauthorized(this.panelPartnerSlug);
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        const error = new Error(payload.message || payload.error || `api_${response.status}`);
        error.code = payload.error || `api_${response.status}`;
        error.status = response.status;
        throw error;
      }
      return response;
    },

    async partnerApiGet(resource) {
      const response = await this.partnerApiFetch(resource, { cache: 'no-store' });
      return response.json();
    },

    async partnerApiWrite(resource, method, body) {
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new Error('invalid_partner_write_method');
      writes++;
      try {
        const response = await this.partnerApiFetch(resource, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body ?? {}),
        });
        return await response.json();
      } finally { writes--; }
    },

    async partnerApiBlob(resource) {
      const response = await this.partnerApiFetch(resource);
      return response.blob();
    },

    partnerPanelErrorCode(error) {
      const raw = String(error?.code || error?.message || 'unknown_error');
      return raw.replace(/[^a-zA-Z0-9_.:-]+/g, '_').slice(0, 80) || 'unknown_error';
    },

    async partnerPanelTelemetry(event) {
      if (!this.adminAuthenticated || !this.isPartnerPanel()) return;
      try {
        const response = await fetch(this.partnerApiResourceUrl('panel-canary-events'), {
          method: 'POST', credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.panelPartnerToken}`,
          },
          body: JSON.stringify(event),
        });
        if (response.status === 409) {
          sessionStorage.removeItem('farejador_panel_workplace');
          location.replace(`/parceiro/${encodeURIComponent(this.panelPartnerSlug)}/`);
        }
      } catch (_) {
        // Telemetria nunca bloqueia leitura, retirada, estoque ou caixa.
      }
    },

    partnerPanelUnauthorized(slug) {
      window.FarejadorUnits?.unmount();
      clearPartnerSession(this, slug);
      location.replace('/login');
    },

    async logoutPartnerPanel() {
      window.FarejadorUnits?.unmount();
      sessionStorage.removeItem('farejador_unit_access');
      sessionStorage.removeItem('farejador_unified_entry');
      try {
        await fetch(`/parceiro/${encodeURIComponent(this.panelPartnerSlug)}/api/logout`, {
          method: 'POST', credentials: 'same-origin',
          headers: { Authorization: `Bearer ${this.panelPartnerToken}` },
        });
      } finally {
        this.partnerPanelUnauthorized(this.panelPartnerSlug);
      }
    },
  };
};
