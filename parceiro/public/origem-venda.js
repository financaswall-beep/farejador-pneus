// Marcação manual no painel do dono. O balcão não depende de consulta à Rede.
// O escopo e o resultado da conferência duram somente enquanto existir o formulário.
window.FarejadorOrigemVenda = (function () {
  'use strict';
  const checks = new WeakMap();
  const unavailable = 'Não foi possível confirmar a filial. Desmarque e marque a opção para tentar novamente.';
  function owner(app) {
    return app.isPartnerPanel?.() === true && app.panelWorkplace?.role === 'owner'
      && app.hasPanelModule?.('vendas') === true && !!app.panelPartnerSlug && !!app.panelPartnerToken;
  }
  function current(app, form, check) {
    return check && owner(app) && form === app.partnerVendas.form && checks.get(form) === check
      && check.slug === app.panelPartnerSlug && check.session === app.panelPartnerToken;
  }
  async function toggle(app, enabled) {
    const form = app.partnerVendas.form;
    if (!owner(app) || !form.open || form.saving || form.pendingBody) return;
    checks.delete(form);
    form.seller_token_id = form.source_reason = form.error = form.networkNote = '';
    form.source_tag = enabled ? '2w' : 'walkin_balcao';
    if (!enabled) return;
    // Bloquear o envio enquanto a verificação estiver em curso. Uma recusa da
    // Matriz não pode transformar uma indicação em venda local silenciosamente.
    const check = { slug: app.panelPartnerSlug, session: app.panelPartnerToken, approved: false };
    checks.set(form, check);
    form.networkNote = 'Conferindo a autorização da filial…';
    try {
      const result = await app.partnerApiGet('filiais');
      if (!current(app, form, check)) return;
      if (!Array.isArray(result?.rows) || !result.rows.every(row => typeof row?.slug === 'string' && row.slug)) {
        form.networkNote = unavailable;
        return;
      }
      // A 0317 só exige aprovação de unidades com solicitação de filial.
      // O servidor confere novamente no momento de registrar a venda.
      check.approved = result.rows.every(row => row.slug !== check.slug
        || (row.status === 'approved' && row.accepts_network_orders === true));
      form.networkNote = check.approved ? '' : 'Esta filial precisa da liberação da Matriz para vendas da Rede 2W.';
    } catch (_) {
      if (current(app, form, check)) form.networkNote = unavailable;
    }
  }
  function validation(app, form, payload = form) {
    const check = checks.get(form);
    if (!current(app, form, check)) return 'A indicação da Rede 2W é exclusiva do proprietário desta unidade.';
    if (!check.approved) return form.networkNote || unavailable;
    if (payload.seller_token_id) return 'A indicação da Rede 2W não permite atribuir a venda a outro vendedor.';
    const reason = String(payload.source_reason || '').trim();
    if (reason.length < 5 || reason.length > 240) return 'Informe o motivo da origem 2W com 5 a 240 caracteres.';
    return '';
  }
  return { owner, toggle, validation };
}());
