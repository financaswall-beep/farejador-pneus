// A conta é conferida uma vez. O servidor oferece somente os destinos do vínculo ativo.
(function () {
  'use strict';
  const byId = id => document.getElementById(id);
  const form = byId('form-login');
  const activation = byId('form-primeiro');
  const title = byId('titulo-acesso');
  const subtitle = byId('subtitulo-acesso');
  const error = byId('erro');
  const params = new URLSearchParams(location.search);
  const validSlug = slug => typeof slug === 'string' && /^[a-z0-9-]{2,80}$/.test(slug);
  const endpoint = '/admin/api/auth/login';
  let busy = false;

  function matrixDestination() {
    const target = params.get('dot_return');
    if (target && target.length < 6000) {
      try {
        const url = new URL(target, location.origin);
        if (url.origin === location.origin && !url.hash &&
          ['/admin/dot/authorize', '/admin/dot/connections'].includes(url.pathname)) {
          return url.pathname + url.search;
        }
      } catch { /* Retorno inválido. Usar o painel da Matriz. */ }
    }
    return '/admin/painel';
  }

  // O aparelho só indica a preferência. O servidor confere cada vínculo e decide o acesso.
  function preferredChannel() {
    if (matrixDestination() !== '/admin/painel') return 'panel'; // Retorno autorizado do Dot
    const nav = navigator;
    const mobile = nav.userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(nav.userAgent);
    const iPad = nav.platform === 'MacIntel' && nav.maxTouchPoints > 1;
    const touch = nav.maxTouchPoints > 0 && window.matchMedia('(pointer: coarse) and (hover: none)').matches;
    return mobile || iPad || touch ? 'operation' : 'panel';
  }

  function show(section, heading, description) {
    form.style.display = section === form ? 'grid' : 'none';
    activation.style.display = section === activation ? 'grid' : 'none';
    document.body.classList.toggle('first-access-active', section === activation);
    title.textContent = heading;
    subtitle.textContent = description;
    error.textContent = '';
    byId('password').value = '';
    if (section !== activation) activation.reset();
    document.querySelectorAll('[data-password-toggle]').forEach(button => togglePassword(button, false));
    title.focus();
  }

  function back(message = '') {
    show(form, 'Entrar na rede', 'Use sua conta para acessar a Matriz ou sua loja.');
    error.textContent = message;
  }

  function setBusy(value) {
    busy = value;
    document.querySelectorAll('.card button').forEach(button => { button.disabled = value; });
    byId('btn-entrar').querySelector('span').textContent = value ? 'Entrando…' : 'Entrar';
    byId('btn-criar').querySelector('span').textContent = value ? 'Criando…' : 'Criar meu acesso';
    if (value) error.textContent = '';
  }

  function enter(payload) {
    window.FarejadorUnits.enter(payload, matrixDestination());
  }

  async function post(url, body, code) {
    const headers = { 'Content-Type': 'application/json' };
    if (code) headers.Authorization = 'Bearer ' + code;
    const response = await fetch(url, { method: 'POST', credentials: 'same-origin', headers, body: JSON.stringify(body) });
    const payload = await response.json().catch(() => null);
    if (response.status === 429) throw new Error('too_many_attempts');
    if (code && (response.status === 401 || response.status === 403)) throw new Error('invalid_code');
    if (code && response.status === 400) throw new Error('invalid_signup');
    if (!response.ok) throw new Error(payload?.error || 'failed');
    if (!payload) throw new Error('invalid_response');
    return payload;
  }

  function message(failure) {
    const messages = {
      personal_password_required: 'Essa conta precisa de uma troca de senha pessoal. Entre com a senha atual para alterá-la no perfil.',
      invalid_code: 'Confira o código de acesso e o endereço da loja.',
      invalid_signup: 'Confira o usuário e escolha uma senha mais forte, com pelo menos 12 caracteres.',
      invalid_credentials: 'Usuário ou senha inválidos.',
      too_many_attempts: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.',
      storage_unavailable: 'Seu navegador bloqueou o armazenamento. Libere e tente novamente.',
      username_taken: 'Esse usuário já existe. Escolha outro.',
      credentials_already_set: 'Esse acesso já foi configurado. Entre com usuário e senha.',
    };
    return messages[failure.message] || 'Não foi possível entrar agora. Tente novamente.';
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const username = byId('username').value.trim();
    const password = byId('password').value;
    if (!username || !password) { error.textContent = 'Informe usuário e senha.'; return; }
    setBusy(true);
    try {
      const payload = await post(endpoint, {
        username, password, entry: 'unified', preferred_channel: preferredChannel(),
        ...(matrixDestination() !== '/admin/painel' && { matrix_return: true }),
      });
      byId('password').value = '';
      enter(payload);
    } catch (failure) { error.textContent = message(failure); }
    finally { setBusy(false); }
  });

  activation.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const slug = byId('first-slug').value.trim().toLowerCase();
    const code = byId('first-code').value.trim();
    const username = byId('first-username').value.trim();
    const password = byId('first-password').value;
    if (!validSlug(slug) || !code || !username || password.length < 12) {
      error.textContent = 'Confira o endereço da loja, o código, o usuário e a senha de pelo menos 12 caracteres.';
      return;
    }
    setBusy(true);
    const base = '/parceiro/' + encodeURIComponent(slug) + '/api/';
    let created = false;
    try {
      const session = await post(base + 'set-credentials', { username, password }, code);
      created = true;
      activation.reset();
      byId('username').value = username;
      const response = await fetch(base + 'me', { headers: { Authorization: 'Bearer ' + session.session_token } });
      const me = await response.json();
      if (!response.ok || me.slug !== slug) throw new Error('invalid_response');
      const app = me.role === 'owner' && session.operation_enabled === true && preferredChannel() === 'operation';
      enter({
        mode: 'direct', scope: 'partner', slug, store_name: me.unit_name, session_token: session.session_token,
        ...(app ? {
          channel: 'operation', workplace_id: 'partner:' + slug, expires_at: session.expires_at,
          role: me.role, modules: me.permissions, display_name: me.display_name, username: me.username,
        } : { channel: 'panel', modern_panel_enabled: me.modern_panel_enabled }),
      });
    } catch (failure) {
      if (created) back('Acesso criado. Entre com seu novo usuário e senha.');
      else error.textContent = message(failure);
    } finally { setBusy(false); }
  });

  function showActivation() {
    show(activation, 'Primeiro acesso', 'Use o código da sua loja para criar seu usuário e senha.');
    const slug = (params.get('loja') || '').trim().toLowerCase();
    if (validSlug(slug)) byId('first-slug').value = slug;
  }

  function togglePassword(button, visible) {
    const input = byId(button.dataset.passwordToggle);
    input.type = visible ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(visible));
    const label = input.id === 'first-code' ? 'código' : 'senha';
    button.setAttribute('aria-label', (visible ? 'Ocultar ' : 'Mostrar ') + label);
  }

  document.querySelectorAll('[data-password-toggle]').forEach(button => {
    button.addEventListener('click', () => togglePassword(button, byId(button.dataset.passwordToggle).type === 'password'));
  });
  byId('btn-primeiro').addEventListener('click', showActivation);
  byId('btn-ja-tenho').addEventListener('click', () => back());
  if (params.get('primeiro') === '1') showActivation();
  else if (params.get('sessao') === 'expirada') error.textContent = 'Sua sessão terminou. Entre novamente.';
})();
