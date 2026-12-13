// Seletor comum aos painéis e à Operação. Os vínculos vêm da sessão pessoal da aba.
(function () {
  'use strict';
  const accessKey = 'farejador_unit_access';
  const route = '/admin/api/auth/unidades';
  let active;
  const roles = { owner: 'Proprietário', funcionario: 'Funcionário', admin: 'Administrador',
    colaborador: 'Colaborador', vendedor: 'Vendedor', entregador: 'Entregador' };

  function enter(payload, matrixUrl = '/admin/painel', operationTab = '') {
    if (payload?.mode !== 'direct' || !['partner', 'matrix'].includes(payload.scope) ||
        !['panel', 'operation'].includes(payload.channel)) throw new Error('invalid_response');
    const { slug, session_token: token, unit_access: access, ...rest } = payload;
    if (payload.scope === 'partner' && (typeof slug !== 'string' || !/^[a-z0-9-]{2,80}$/.test(slug) ||
        !/^ps_[0-9a-f]{64}$/.test(token))) throw new Error('invalid_response');
    if (payload.scope === 'matrix' && payload.channel === 'operation' && !/^cs_[0-9a-f]{64}$/.test(token)) {
      throw new Error('invalid_response');
    }
    try {
      sessionStorage.removeItem('farejador_panel_workplace');
      sessionStorage.removeItem('farejador_operation_entry');
      sessionStorage.removeItem(accessKey);
      if (access) sessionStorage.setItem(accessKey, access);
      sessionStorage.setItem('farejador_unified_entry', '1');
      if (payload.channel === 'operation') {
        sessionStorage.setItem('farejador_operation_entry', JSON.stringify({ ...rest, slug, session_token: token }));
        const tab = ['#entregas', '#vendas'].includes(operationTab) ? operationTab : '';
        return location.replace('/operacao' + tab);
      }
      if (payload.scope === 'matrix') return location.replace(matrixUrl);
      const key = 'farejador_partner_token_' + slug;
      sessionStorage.setItem(key, token);
      localStorage.removeItem(key);
      if (payload.modern_panel_enabled === true) {
        sessionStorage.setItem('farejador_panel_workplace', JSON.stringify({
          id: 'partner:' + slug, kind: 'partner', slug, name: payload.store_name, modern_panel_enabled: true,
        }));
        return location.replace('/admin/painel');
      }
      location.replace('/parceiro/' + encodeURIComponent(slug) + '/');
    } catch { throw new Error('storage_unavailable'); }
  }

  function element(tag, cls, text = '') {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  }

  function unmount() {
    if (!active) return;
    const { anchor, dialog, listeners } = active;
    active = null;
    listeners.abort();
    dialog?.remove();
    anchor.classList.remove('fj-unit-trigger');
    for (const name of ['role','tabindex','aria-label','aria-expanded','aria-haspopup']) anchor.removeAttribute(name);
  }

  function mount({ anchor, id, channel, token, clear, canSwitch }) {
    if (!anchor) return;
    let access;
    try { access = sessionStorage.getItem(accessKey); } catch { return; }
    if (!access) { unmount(); return; }
    if (active?.anchor === anchor && active.access === access && active.id === id) return;
    unmount();
    const listeners = new AbortController();
    const state = { anchor, id, access, listeners };
    active = state;
    const signal = listeners.signal;
    const current = () => active === state && sessionStorage.getItem(accessKey) === access;
    let revision = 0;
    let changing = false;
    async function request(place) {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = 'Bearer ' + token;
      const response = await fetch(route + (place ? '/trocar' : ''), {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', headers, signal,
        body: JSON.stringify({ current_id: id, unit_access: access,
          ...(place && { workplace_id: place.id, choice: place.choice }) }),
      });
      if (!response.ok) throw new Error(response.status === 403 ? 'denied' : response.status === 401 ? 'expired' : 'failed');
      return response.json();
    }

    const dialog = element('dialog', 'fj-unit-picker' + (channel === 'operation' ? ' fj-unit-metal' : ''));
    state.dialog = dialog;
    dialog.setAttribute('aria-label', 'Minhas unidades');
    const heading = element('header', 'fj-unit-head');
    const close = element('button', 'fj-unit-close', '×');
    close.setAttribute('aria-label', 'Fechar');
    heading.append(element('strong', '', 'Minhas unidades'), close);
    const rows = element('div', 'fj-unit-list');
    const notice = element('p', 'fj-unit-info');
    notice.setAttribute('role', 'status');
    dialog.append(heading, rows, notice);

    function position() {
      if (!dialog.open) return;
      const rect = anchor.getBoundingClientRect();
      const left = Math.max(10, Math.min(rect.left, innerWidth - dialog.offsetWidth - 10));
      const top = Math.max(10, Math.min(rect.bottom + 12, innerHeight - dialog.offsetHeight - 10));
      dialog.style.left = left + 'px';
      dialog.style.top = top + 'px';
      dialog.style.setProperty('--fj-pointer', Math.max(30, Math.min(rect.left + rect.width / 2 - left, dialog.offsetWidth - 30)) + 'px');
      dialog.classList.toggle('fj-unit-below', top >= rect.bottom);
    }

    function showError(error) {
      if (!current()) return;
      notice.textContent = error.message === 'denied'
        ? 'O acesso mudou. Feche e abra a lista novamente.'
        : error.message === 'expired' ? 'A sessão mudou ou expirou. Entre novamente para trocar de unidade.'
        : 'Não foi possível confirmar a troca. Atualize a página antes de continuar.';
      position();
    }

    async function switchTo(place) {
      if (changing || !current() || place.id === id) return;
      changing = true;
      close.disabled = true;
      rows.inert = true;
      let committed = false;
      try {
        const allowed = await canSwitch();
        if (!current()) return;
        if (allowed !== true) {
          notice.textContent = typeof allowed === 'string' ? allowed : 'Conclua a operação antes de trocar.';
          position();
          return;
        }
        notice.textContent = 'Abrindo ' + place.name + '…';
        const next = await request(place);
        if (!current()) return;
        committed = true;
        if ((next.scope === 'matrix' ? 'matrix' : 'partner:' + next.slug) !== place.id) throw new Error('wrong_unit');
        clear({ store_name: next.store_name || place.name });
        unmount();
        enter(next);
      } catch (error) {
        if (committed) location.replace('/login?sessao=expirada');
        else showError(error);
      } finally {
        changing = false;
        close.disabled = false;
        rows.inert = false;
      }
    }

    async function open() {
      if (!current() || dialog.open) return;
      const opened = ++revision;
      rows.replaceChildren();
      notice.textContent = 'Consultando unidades…';
      anchor.setAttribute('aria-expanded', 'true');
      dialog.showModal();
      position();
      try {
        const { workplaces } = await request();
        if (!current() || !dialog.open || opened !== revision) return;
        notice.textContent = workplaces.length < 2 ? 'Só há uma unidade disponível para esta conta.' : '';
        for (const place of workplaces) {
          const selected = place.id === id;
          const row = element('button', 'fj-unit-row');
          const label = element('span', 'fj-unit-copy');
          const sameName = workplaces.some(item => item.id !== place.id && item.name === place.name);
          label.append(element('strong', '', place.name), element('small', '',
            (roles[place.role] || 'Equipe') + (sameName && place.kind === 'partner' ? ' · ' + place.id.slice(8) : '')));
          const mark = element('span', 'fj-unit-check', selected ? '✓' : '›');
          mark.setAttribute('aria-hidden', 'true');
          row.append(element('span', 'fj-store'), label, mark);
          if (selected) row.setAttribute('aria-current', 'true');
          row.addEventListener('click', () => selected ? dialog.close() : switchTo(place));
          rows.appendChild(row);
        }
        position();
      } catch (error) { if (revision === opened && dialog.open) showError(error); }
    }

    document.body.appendChild(dialog);
    anchor.setAttribute('role', 'button');
    anchor.setAttribute('tabindex', '0');
    anchor.setAttribute('aria-label', 'Trocar unidade. ' + anchor.textContent.trim());
    anchor.setAttribute('aria-haspopup', 'dialog');
    anchor.setAttribute('aria-expanded', 'false');
    anchor.classList.add('fj-unit-trigger');
    anchor.addEventListener('click', open, { signal });
    anchor.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
    }, { signal });
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('cancel', event => { if (changing) event.preventDefault(); });
    dialog.addEventListener('close', () => { if (current()) anchor.setAttribute('aria-expanded', 'false'); });
    dialog.addEventListener('click', event => {
      if (changing || event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
    close.addEventListener('click', () => dialog.close());
    window.addEventListener('resize', position, { signal });
    window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); }, { signal });
  }
  window.FarejadorUnits = { mount, unmount, enter };
})();
