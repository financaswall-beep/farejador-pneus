// A entrada e a ativação ficam em /login. Aqui o painel administra apenas a sessão da loja.
window.PARCEIRO_MODULES = window.PARCEIRO_MODULES || {};
window.PARCEIRO_MODULES.auth = () => ({
    applySession(token) {
      if (token !== this.apiToken) this.saleForm.resetAttribution(this);
      this.apiToken = token || '';
    },

    async logout() {
      window.FarejadorUnits?.unmount();
      sessionStorage.removeItem('farejador_unit_access');
      sessionStorage.removeItem('farejador_unified_entry');
      // Revoga a sessão no servidor (idempotente; código cru = no-op).
      try {
        await fetch(`/parceiro/${this.slug}/api/logout`, { method: 'POST', headers: this.apiHeaders(false) });
      } catch (e) { /* offline: o front limpa local mesmo assim */ }
      window.PARCEIRO_MODULES.auth.clearLocal(this);
      location.replace('/login');
    },
});

// A troca só limpa a unidade antiga depois da confirmação do servidor.
window.PARCEIRO_MODULES.auth.clearLocal = app => {
  app.stopPhotoGlobal();
  app.stopChatPolling?.();
  app.photoRequests = [];
  app.apiToken = '';
  app.saleForm.resetAttribution(app);
  localStorage.removeItem(app.tokenKey);
  sessionStorage.removeItem(app.tokenKey);
  app.authed = false;
  app.resumo = null;
  app.vendas = [];
  app.estoque = [];
  app.compras = [];
  app.despesas = [];
  app.produtos = [];
  app.payables = [];
  app.receivables = [];
};

window.PARCEIRO_MODULES.auth.mountUnits = (app, hasWrites) => {
  window.FarejadorUnits?.mount({
    anchor: document.getElementById('classic-unit-anchor'),
    id: 'partner:' + app.slug, channel: 'panel', token: app.apiToken,
    canSwitch: () => {
      if (hasWrites() || app.saving || app.chatSending || Object.values(app.photoSending).some(Boolean))
        return 'Aguarde a conclusão do envio antes de trocar de unidade.';
      if (app.posCart.length || app.posSaleIdempotencyKey || app.saleForm.partner_stock_id)
        return 'Conclua ou cancele a venda antes de trocar de unidade.';
      if (app.orderCart.length || app.chatOrderCart.length)
        return 'Conclua ou cancele o pedido antes de trocar de unidade.';
      if (app.stockModalOpen || app.stockEntryOpen || app.stockAdjustOpen || app.chatDraft.trim() || app.photoPreview?.blob)
        return 'Conclua ou cancele a edição antes de trocar de unidade.';
      return true;
    },
    clear: () => window.PARCEIRO_MODULES.auth.clearLocal(app),
  });
};
