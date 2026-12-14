(function () {
  'use strict';
  const C = window.Caixa;
  const U = C.partnerUI;
  const S = () => C.partnerStore;
  const F = () => C.partnerStoreForm;
  let rows = [];
  let request = 0;
  const name = row => row.label || row.username || 'Funcionário';
  const path = row => 'funcionarios/' + encodeURIComponent(row.id);
  function notice(page) { const el = U.node('p', null, 'ps-error'); el.setAttribute('role', 'alert'); page.appendChild(el); return el; }
  function card(row) {
    const el = S().plate('button'); el.type = 'button'; el.classList.add('ps-team-card');
    el.setAttribute('aria-label', name(row));
    const avatar = U.node('span', name(row).trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase(), 'ps-team-avatar');
    const copy = U.node('span', null, 'ps-store-copy');
    copy.append(U.node('strong', name(row)), U.node('span', 'Login: ' + (row.username || 'Não definido')));
    const status = U.node('span', row.revoked_at ? 'Desligado' : row.access_suspended_at ? 'Suspenso' : 'Ativo', 'ps-team-status'); status.dataset.active = String(!row.revoked_at && !row.access_suspended_at);
    const head = U.node('span', null, 'ps-team-head'); head.append(avatar, copy, status);
    const footer = U.node('span', null, 'ps-team-footer'); footer.append(U.node('span', 'Ajustar acesso'), S().icon('arrow'));
    el.append(head, footer); el.addEventListener('click', () => detail(row)); return el;
  }
  function list(error) {
    if (!S().owner()) return;
    if (typeof error !== 'string') error = '';
    const page = S().screen('Funcionários', S().back);
    page.appendChild(U.node('p', rows.length + (rows.length === 1 ? ' funcionário cadastrado' : ' funcionários cadastrados'), 'ps-store-help'));
    page.appendChild(S().action('+ ADICIONAR FUNCIONÁRIO', create));
    page.appendChild(U.node('h4', 'Sua equipe', 'ps-team-title'));
    const group = U.node('div', null, 'ps-store-menu'); rows.forEach(row => group.appendChild(card(row))); page.appendChild(group);
    if (error) { page.appendChild(U.node('p', error, 'ps-error')); page.appendChild(S().action('TENTAR DE NOVO', open)); }
    else if (!rows.length) page.appendChild(U.node('p', 'Adicione quem trabalha com você.', 'ps-store-help'));
    page.appendChild(U.node('p', 'Você escolhe o acesso de cada um.', 'ps-store-help'));
    S().show('team', page);
  }
  async function open() {
    if (!S().owner() || S().busy()) return;
    const version = S().generation(); const session = C.sessionFingerprint(); const current = ++request;
    const page = S().screen('Funcionários', S().back); page.appendChild(U.node('p', 'Carregando sua equipe…', 'ps-store-help'));
    S().show('team', page);
    try {
      const data = await C.partnerData.api('funcionarios');
      if (version !== S().generation() || session !== C.sessionFingerprint() || current !== request) return;
      rows = data.rows || []; list();
    } catch (_) {
      if (version === S().generation() && session === C.sessionFingerprint() && current === request) list('Não consegui carregar sua equipe.');
    }
  }
  function create() {
    if (!S().owner()) return;
    request += 1;
    const { page, form, content, notice: error } = F().setup('Adicionar funcionário', list);
    const label = F().field(content, 'Nome', 'text', ''); label.required = true; label.maxLength = 120; label.autocomplete = 'off';
    const username = F().field(content, 'Login', 'text', ''); username.required = true; username.minLength = 3; username.maxLength = 60;
    username.pattern = '[a-zA-Z0-9._-]+'; username.autocomplete = 'off'; username.autocapitalize = 'none'; username.spellcheck = false;
    const password = F().field(content, 'Senha', 'password', ''); password.required = true; password.minLength = 12; password.maxLength = 200; password.autocomplete = 'new-password';
    content.appendChild(U.node('p', 'Senha com pelo menos 12 caracteres.', 'ps-store-help'));
    form.addEventListener('submit', event => {
      event.preventDefault(); if (!form.reportValidity()) return;
      if (!label.value.trim() || !/^[a-zA-Z0-9._-]{3,60}$/.test(username.value.trim()) || password.value.length < 12) {
        error.textContent = 'Preencha nome, login e uma senha com pelo menos 12 caracteres.'; return;
      }
      void S().run(page, () => C.partnerData.api('funcionarios', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: label.value.trim(), username: username.value.trim(), password: password.value }),
      }), async result => {
        password.value = ''; const row = { ...result, revoked_at: null }; rows.unshift(row);
        C.showToast('Funcionário criado. Escolha os acessos.'); await detail(row);
      }, error);
    });
    S().show('team-create', page);
  }
  async function detail(row) {
    if (!S().owner() || S().busy()) return;
    const current = ++request; const version = S().generation(); const session = C.sessionFingerprint();
    if (row.revoked_at) { inactive(row); return; }
    const page = S().screen('Permissões', () => { request += 1; list(); });
    page.classList.add('ps-access-page');
    const back = page.querySelector('button');
    back.setAttribute('aria-label', 'Voltar aos funcionários');
    back.querySelector('span').textContent = 'Funcionários';
    const error = notice(page);
    const loading = U.node('p', 'Carregando acessos…', 'ps-store-help'); page.appendChild(loading); S().show('team-detail', page);
    try {
      const data = await C.partnerData.api(path(row) + '/config');
      if (current !== request || version !== S().generation() || session !== C.sessionFingerprint()) return;
      if (!data?.permissions || typeof data.permissions.vendas !== 'boolean') throw Error('invalid_permissions');
      loading.remove();
      const form = C.partnerPermissionEditor(row, data, permissions => {
        if (current !== request || version !== S().generation() || session !== C.sessionFingerprint()) return;
        void S().run(page, () => C.partnerData.api(path(row) + '/permissoes', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(permissions),
        }), () => { if (permissions.job_role) row.job_role = permissions.job_role; C.showToast('Acessos salvos.'); list(); }, error);
      });
      const more = form.querySelector('details');
      more.appendChild(S().action('Redefinir senha', () => resetPassword(row), 'secondary'));
      const last = row.last_used_at && new Date(row.last_used_at);
      const date = last && Number.isFinite(last.getTime()) ? last.toLocaleString('pt-BR', {
        timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short',
      }) : 'Nenhum registro';
      more.appendChild(U.node('p', 'Último acesso · ' + date, 'ps-store-help'));
      if (!row.access_suspended_at) more.appendChild(S().action('Vincular a outra loja', () => window.FarejadorInvites.mobile(row), 'secondary'));
      more.appendChild(S().action('Encerrar sessões', () => confirmAccess(row, 'sessions'), 'secondary'));
      more.appendChild(S().action(row.access_suspended_at ? 'Liberar acesso' : 'Suspender acesso', () => confirmAccess(row, 'access'), 'secondary'));
      more.appendChild(S().action('Desligar da unidade', () => confirmAccess(row, 'end'), 'secondary'));
      page.appendChild(form);
    } catch (_) {
      if (current === request && version === S().generation() && session === C.sessionFingerprint()) {
        loading.remove();
        error.textContent = 'Não consegui carregar os acessos.'; page.appendChild(S().action('TENTAR DE NOVO', () => detail(row)));
      }
    }
  }
  function resetPassword(row) {
    const { page, form, content, notice: error } = F().setup('Redefinir senha', () => detail(row));
    content.appendChild(U.node('strong', name(row)));
    const password = F().field(content, 'Nova senha', 'password', ''); password.required = true;
    password.minLength = 12; password.maxLength = 200; password.autocomplete = 'new-password';
    content.appendChild(U.node('p', 'Mínimo de 12 caracteres. As sessões antigas serão encerradas.', 'ps-store-help'));
    form.addEventListener('submit', event => {
      event.preventDefault(); if (!form.reportValidity()) return;
      void S().run(page, () => C.partnerData.api(path(row) + '/reset-senha', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: password.value }) }),
        () => { password.value = ''; C.showToast('Senha redefinida.'); list(); }, error);
    });
    S().show('team-password', page);
  }
  function confirmAccess(row, action) {
    const suspended = !row.access_suspended_at;
    const [label, help, suffix, options] = {
      sessions: ['Encerrar sessões', 'Será necessário entrar novamente. As permissões ficam iguais.', '/encerrar-sessoes', { method: 'POST' }],
      access: [suspended ? 'Suspender acesso' : 'Liberar acesso', 'Só o acesso nesta loja muda. Contrato e salário ficam iguais.',
        '/acesso', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ suspended }) }],
      end: ['Desligar da unidade', 'Encerra o período de trabalho e o acesso nesta loja. Para uma pausa, escolha Suspender acesso. Se houver contrato compartilhado, a folha continua até o dono encerrá-lo na aba Contratos do painel moderno.', '', { method: 'DELETE' }],
    }[action];
    const page = S().screen(label + '?', () => detail(row));
    page.appendChild(U.node('h4', name(row)));
    page.appendChild(U.node('p', help, 'ps-store-help'));
    const error = notice(page);
    page.appendChild(S().action(label, () => S().run(page, () => C.partnerData.api(path(row) + suffix, options),
      async () => { C.showToast('Alteração concluída nesta loja.'); await open(); }, error), 'secondary'));
    page.appendChild(S().action('Cancelar', () => detail(row)));
    S().show('team-confirm', page);
  }
  function inactive(row) {
    const page = S().screen('Funcionário inativo', list);
    page.appendChild(U.node('h4', name(row))); page.appendChild(U.node('p', 'Login: ' + (row.username || 'Não definido'), 'ps-store-help'));
    const error = notice(page);
    page.appendChild(U.node('p', 'Recontratar cria um novo período de trabalho e libera o acesso à unidade.', 'ps-store-help'));
    page.appendChild(S().action('RECONTRATAR', () => S().run(page, () => C.partnerData.api(path(row) + '/reativar', { method: 'POST' }),
      async () => { C.showToast('Novo período de trabalho iniciado.'); await open(); }, error)));
    S().show('team-inactive', page);
  }
  C.partnerTeam = { open, reset: () => { request += 1; rows = []; } };
}());
