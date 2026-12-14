// Convite presencial ou remoto. A pessoa só passa a entrar na outra loja após o aceite.
(function () {
  'use strict';
  const labels = {
    vendas: 'Balcão', minhas_vendas: 'Minhas vendas', pedidos: 'Pedidos', estoque: 'Estoque',
    atribuir_vendas: 'Atribuir vendas', clientes: 'Clientes', compras: 'Compras',
    retiradas: 'Retiradas', entregas: 'Entregas', catalogo: 'Catálogo',
    faturamento: 'Faturamento', resumo: 'Resumo', colaboradores: 'Equipe', financeiro: 'Financeiro',
    comissoes_equipe: 'Comissões da equipe', negociar_preco: 'Negociar preço',
    cancelar_vendas: 'Cancelar vendas', ver_margem: 'Custos e margem',
  };
  const roles = { vendedor: 'Vendedor', estoque: 'Estoque', entregador: 'Entregador', colaborador: 'Colaborador', gerente: 'Gerente' };
  const requires = { atribuir_vendas: 'vendas', negociar_preco: 'vendas', cancelar_vendas: 'vendas',
    resumo: 'faturamento', ver_margem: 'resumo' };
  let active = null;
  function close() {
    const dialog = active;
    active = null;
    if (dialog) { dialog.close(); dialog.remove(); }
  }
  function node(tag, text, parent, style) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (style) el.className = style;
    if (parent) parent.appendChild(el);
    return el;
  }
  function button(parent, label, click, style) {
    const el = node('button', label, parent, style);
    el.type = 'button';
    el.addEventListener('click', click);
    return el;
  }
  function select(parent, label, options) {
    const wrap = node('label', label, parent);
    const input = node('select', '', wrap);
    input.required = true;
    for (const [value, text] of options) node('option', text, input).value = value;
    return input;
  }
  function open(client, employee) {
    close();
    const target = employee?.id;
    if (employee && (!target || employee.revoked_at || employee.access_suspended_at)) return;
    const path = target ? 'funcionarios/' + encodeURIComponent(target) + '/convites' : 'operacao/perfil/convites';
    const current = () => active === dialog && client.current();
    const dialog = node('dialog', '', document.body, 'fj-invites' + (client.app ? ' fj-invites-app' : ''));
    active = dialog;
    const title = target ? 'Vincular a outra loja' : 'Convites de unidades';
    dialog.setAttribute('aria-label', title);
    dialog.addEventListener('close', () => { if (active === dialog) active = null; dialog.remove(); });
    const head = node('header', '', dialog);
    node('h2', title, head);
    button(head, 'Fechar', close);
    if (target) node('h3', employee.name || employee.label || employee.username, dialog);
    const notice = node('p', '', dialog, 'fj-invite-notice');
    notice.setAttribute('role', 'status');
    const box = node('div', '', dialog);
    let busy = false;
    dialog.showModal();

    function fail(error) {
      dialog.scrollTop = 0;
      notice.textContent = error.status === 403 ? 'Entre com sua conta pessoal para ver os convites.'
        : [404,409].includes(error.status) ? 'Este convite não está disponível. Atualize para conferir.'
        : 'Não foi possível concluir. Confira os convites antes de tentar outra vez.';
      box.replaceChildren();
      button(box, 'Atualizar convites', () => refresh());
    }
    async function refresh(message) {
      if (!current()) return;
      dialog.scrollTop = 0;
      notice.textContent = message || 'Consultando convites…';
      box.replaceChildren();
      try {
        const data = await client.request(path, 'GET');
        if (!current()) return;
        notice.textContent = message || '';
        for (const invite of data.invitations) {
          const item = node('article', '', box);
          node('h3', invite.name, item);
          node('p', (roles[invite.job_role] || 'Colaborador') + ' · até ' +
            new Date(invite.expires_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }), item);
          node('p', 'Acessos · ' + invite.permissions.map(key => labels[key] || key).join(', '), item);
          const invitation = path + '/' + encodeURIComponent(invite.id);
          if (target) {
            button(item, 'Cancelar convite', () => write(invitation, 'DELETE', undefined, 'Convite cancelado.'));
          } else {
            const respond = accept => write(invitation + '/responder', 'POST', { accept }, accept
              ? 'Convite aceito. Saia e entre novamente para acessar a nova loja em Minhas unidades.' : 'Convite recusado.');
            button(item, 'Aceitar convite', () => respond(true), 'fj-invite-submit');
            button(item, 'Recusar', () => respond(false));
          }
        }
        if (target && data.units.length) compose(data.units);
        else if (!data.invitations.length && !message) {
          node('p', target ? 'Nenhuma outra loja disponível para este vínculo.' : 'Nenhum convite pendente.', box);
        }
      } catch (error) { if (current()) fail(error); }
    }
    async function write(url, method, body, message) {
      if (!current() || busy) return;
      busy = true;
      box.querySelectorAll('button,select,input').forEach(el => { el.disabled = true; });
      notice.textContent = 'Aguarde…';
      try {
        await client.request(url, method, body);
        if (current()) await refresh(message);
      } catch (error) { if (current()) fail(error); }
      finally { busy = false; }
    }
    function compose(units) {
      const form = node('form', '', box);
      node('p', 'A pessoa precisa aceitar em até 48 horas. O convite preserva o salário e a senha atuais.', form);
      const unit = select(form, 'Unidade de destino', [['', 'Selecione uma loja'], ...units.map(u => [u.slug, u.name])]);
      const role = select(form, 'Função na nova loja', [['', 'Selecione a função'], ...Object.entries(roles)]);
      const group = node('fieldset', '', form);
      node('legend', 'Acessos na nova loja', group);
      const checks = new Map();
      for (const [key, description] of Object.entries(labels)) {
        const label = node('label', '', group);
        const check = node('input', '', label);
        check.type = 'checkbox';
        checks.set(key, check);
        node('span', description, label);
      }
      function sync() {
        for (const [key, parent] of Object.entries(requires)) {
          checks.get(key).disabled = !checks.get(parent).checked;
          if (checks.get(key).disabled) checks.get(key).checked = false;
        }
      }
      sync();
      group.addEventListener('change', sync);
      node('button', 'Enviar convite', form, 'fj-invite-submit').type = 'submit';
      form.addEventListener('submit', event => {
        event.preventDefault();
        const permissions = [...checks].filter(([, check]) => check.checked).map(([key]) => key);
        if (!permissions.length) { notice.textContent = 'Escolha ao menos um acesso.'; notice.scrollIntoView(); return; }
        void write(path, 'POST', { slug: unit.value, job_role: role.value, permissions }, 'Convite disponível no perfil da pessoa.');
      });
    }
    void refresh();
  }
  function mobile(row) {
    const c = window.Caixa;
    const key = c.sessionFingerprint();
    open({ app: true, current: () => key && key === c.sessionFingerprint() && c.isPartner(),
      request: (url, method, body) => c.partnerData.api(url, { method, ...(body && {
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }) }) }, row);
  }
  function panel(app, row) {
    const token = app.panelPartnerToken;
    open({ current: () => token && token === app.panelPartnerToken && app.isPartnerPanel(),
      request: (url, method, body) => method === 'GET' ? app.partnerApiGet(url) : app.partnerApiWrite(url, method, body) }, row);
  }
  window.FarejadorInvites = { mobile, panel, close };
}());
