// Somente para a primeira configuração da Matriz. O servidor confere novamente se já há um dono.
(function () {
  'use strict';
  const bootstrapForm = document.getElementById('bootstrap-form');
  document.getElementById('loading').classList.add('hidden');
  bootstrapForm.classList.remove('hidden');

  function setButtonBusy(button, busy, busyLabel) {
    const label = button.querySelector('.button-label');
    if (label && !button.dataset.defaultLabel) button.dataset.defaultLabel = label.textContent;
    if (label) label.textContent = busy ? busyLabel : button.dataset.defaultLabel;
    button.disabled = busy;
  }

  document.querySelectorAll('[data-password-toggle]').forEach((button) => {
    const input = document.getElementById(button.dataset.passwordToggle);
    if (!input) return;
    button.addEventListener('click', () => {
      const visible = input.type === 'text';
      input.type = visible ? 'password' : 'text';
      button.setAttribute('aria-pressed', String(!visible));
      button.setAttribute('aria-label', visible ? 'Mostrar senha' : 'Ocultar senha');
      input.focus({ preventScroll: true });
    });
  });

  function message(error) {
    const labels = {
      too_many_attempts: 'Muitas tentativas. Aguarde alguns minutos.',
      invalid_emergency_token: 'O ADMIN_AUTH_TOKEN informado é inválido.',
      username_taken: 'Esse usuário já está em uso. Escolha outro.',
      owner_already_configured: 'A conta proprietária já foi criada. Entre normalmente.',
    };
    return labels[error] || 'Não foi possível concluir. Tente novamente.';
  }

  async function json(response) {
    return response.json().catch(() => ({}));
  }

  bootstrapForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = bootstrapForm.querySelector('button[type="submit"]');
    const error = document.getElementById('bootstrap-error');
    setButtonBusy(button, true, 'Criando conta…'); error.textContent = '';
    const data = new FormData(bootstrapForm);
    try {
      const response = await fetch('/admin/api/auth/bootstrap', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${data.get('token')}`,
        },
        body: JSON.stringify({
          display_name: data.get('display_name'),
          username: data.get('username'),
          password: data.get('password'),
        }),
      });
      const payload = await json(response);
      if (!response.ok) throw new Error(payload.error || `api_${response.status}`);
      bootstrapForm.reset();
      location.replace('/admin/painel');
    } catch (failure) {
      error.textContent = message(failure instanceof Error ? failure.message : 'unknown');
      setButtonBusy(button, false, 'Criando conta…');
    }
  });

}());
