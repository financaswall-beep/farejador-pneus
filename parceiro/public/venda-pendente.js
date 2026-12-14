// Compartilhado pelo Balcão e o painel moderno do parceiro. Nunca persiste a venda,
// o vendedor, o login ou o token da sessão. O escopo vem exclusivamente de /me.
(function () {
  'use strict';
  const valid = key => typeof key === 'string' && /^(caixa|panel-sale)-[a-z0-9-]{8,180}$/i.test(key);
  function confirmed(data) {
    return typeof data?.order_id === 'string' && Boolean(data.order_id.trim());
  }
  function found(data) {
    if (data?.found === true && confirmed(data)) return true;
    if (data?.found === false && Object.keys(data).length === 1) return false;
    throw new Error('verification_unavailable');
  }

  function bind(scope, legacy) {
    const slot = '2w_sale_v1:' + scope;
    function read() {
      if (!/^[0-9a-f]{64}$/.test(scope)) throw new Error('missing_sale_scope');
      const key = localStorage.getItem(slot);
      if (key !== null && !valid(key)) throw new Error('invalid_attempt');
      return key;
    }
    function reserve(key) {
      const other = read();
      if (!valid(key) || (other && other !== key)) throw new Error('other_attempt');
      localStorage.setItem(slot, key);
      if (read() !== key) throw new Error('save_failed');
    }
    const store = {
      key: null, blocked: false, missing: false, refilling: false,
      // Consulta também vendas iniciadas em outra aba.
      refresh() {
        try {
          this.key ||= read();
        } catch (_) { this.blocked = true; }
        return Boolean(this.blocked || this.key);
      },
      async start(key) {
        if (this.blocked) throw new Error('save_failed');
        // Trava curta de inclusão entre abas. O servidor trava a transação real.
        const locks = window.navigator?.locks;
        if (locks) await locks.request(slot, () => reserve(key));
        else reserve(key);
        this.key = key;
        this.refilling = false;
      },
      allows(key) {
        return !this.blocked && this.key === key && read() === key;
      },
      clear(key) {
        if (read() === key) localStorage.removeItem(slot);
        if (this.key === key) {
          this.key = null;
          this.missing = this.refilling = false;
        }
      },
    };
    try {
      // Versões antigas guardavam o carrinho inteiro na aba. Extraia só a chave.
      const previous = legacy && sessionStorage.getItem(legacy);
      if (previous) {
        reserve(JSON.parse(previous)?.body?.idempotency_key);
        sessionStorage.removeItem(legacy);
      }
      store.refresh();
    } catch (_) { store.blocked = true; }
    return store;
  }
  // O corpo da venda fica exclusivamente em memória. O marcador compartilhado com
  // o app contém somente a chave de idempotência deste operador nesta unidade.
  async function submitPanel(app, build, freshForm) {
    const sales = app.partnerVendas, form = sales.form, store = sales.recovery;
    const { panelPartnerSlug, panelPartnerToken } = app;
    const current = () => form === app.partnerVendas.form && store === app.partnerVendas.recovery
      && panelPartnerSlug === app.panelPartnerSlug && panelPartnerToken === app.panelPartnerToken;
    if (form.saving || !store || store.blocked) return;
    const checking = Boolean(store.key);
    if (checking && !store.refilling && !form.pendingBody) form.open = false;
    if (!checking || store.refilling) {
      form.error = app.partnerVendasValidation();
      if (form.error) return;
    }
    form.saving = true;
    sales.notice = '';
    store.error = '';
    let posting = false;
    try {
      if (!checking || store.refilling) {
        form.idempotency_key = store.key || form.idempotency_key || 'panel-sale-' + crypto.randomUUID();
        const payload = build();
        await store.start(form.idempotency_key);
        if (!current()) return;
        form.pendingBody = payload;
      }
      const key = store.key;
      let result;
      if (checking) {
        store.missing = false;
        const lookup = await app.partnerApiGet('vendas/por-chave/' + encodeURIComponent(key));
        if (!current()) return;
        if (found(lookup)) result = lookup;
        else if (!form.pendingBody) {
          store.missing = true;
          return;
        }
      }
      if (!result) {
        if (!store.allows(key) || form.pendingBody?.idempotency_key !== key) throw new Error('other_attempt');
        // A consulta por chave é preservada. Reenviar uma indicação manual
        // exige o mesmo dono, unidade e sessão da confirmação original.
        if (form.pendingBody.source_tag === '2w'
            && window.FarejadorOrigemVenda?.validation(app, form, form.pendingBody) !== '') {
          throw Object.assign(new Error('partner_sale_source_forbidden'), { code: 'partner_sale_source_forbidden' });
        }
        posting = true;
        result = await app.partnerApiWrite('vendas', 'POST', form.pendingBody);
        if (!current()) return;
        if (!confirmed(result)) throw new Error('confirmation_missing');
      }
      store.clear(key);
      sales.notice = result.status === 'cancelled' ? 'A venda já foi registrada e cancelada. Confira o histórico.'
        : result.found ? 'Venda localizada. Nenhum novo registro foi feito.'
          : 'Venda registrada com estoque e financeiro conciliados.';
      sales.form = freshForm();
      await app.loadPartnerVendas();
    } catch (error) {
      if (!current()) return;
      const messages = {
        partner_sale_source_forbidden: 'A venda da Rede 2W exige o proprietário e uma unidade autorizada pela Matriz.',
        partner_sale_source_reason_required: 'Informe o motivo da origem 2W com 5 a 240 caracteres.',
        partner_sale_price_forbidden: 'Seu acesso não permite negociar preços ou descontos. Refaça a venda pelo preço da loja.',
        partner_sale_price_changed: 'O preço da loja mudou. Remova o item e adicione de novo para revisar.',
        partner_sale_price_missing: 'Um item ficou sem preço oficial e não pode ser vendido.',
        partner_sale_seller_ineligible: 'Selecione um vendedor autorizado desta loja ou escolha seu próprio nome.',
        partner_sale_seller_forbidden: 'Seu acesso não permite atribuir esta venda.',
        partner_sale_seller_immutable: 'Esta venda já tem vendedor. Confira o histórico antes de tentar de novo.',
        partner_sale_conflict: 'Os dados desta venda mudaram. Confira o histórico antes de tentar de novo.',
      };
      const conflict = /idempotency|partner_sale_(conflict|seller_immutable)/.test(error?.code || '');
      if (posting && !conflict && [400, 403, 404, 409, 422].includes(error?.status)) {
        store.clear(form.idempotency_key);
        form.pendingBody = null;
        form.idempotency_key = null;
        form.open = true;
        form.error = messages[error.code] || 'A loja recusou o registro. Confira os dados da venda.';
        if (['partner_sale_price_changed', 'partner_sale_price_missing'].includes(error.code)) await app.loadPartnerVendas();
      } else if (store.refresh()) {
        form.open = false;
        store.error = messages[error?.code] || (checking && !posting
          ? 'Consulta indisponível. Confira com o responsável e tente verificar novamente.'
          : form.pendingBody ? 'A confirmação não chegou. Se a venda não constar, a verificação repetirá o mesmo envio.'
            : 'A confirmação não chegou. Verifique a venda antes de iniciar outra.');
      } else form.error = 'Não foi possível salvar a tentativa neste navegador. A venda não foi enviada.';
    } finally {
      form.saving = false;
    }
  }
  window.FarejadorSaleRecovery = { bind, confirmed, found, submitPanel };
}());
