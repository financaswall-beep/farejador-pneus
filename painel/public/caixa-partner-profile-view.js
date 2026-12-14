(function () {
  'use strict';
  const C = window.Caixa;
  const U = C.partnerUI;
  const { node } = U;
  const paths = {
    arrow: 'M21 12H3m8-8-8 8 8 8',
    next: 'm9 5 7 7-7 7',
    account: 'M10 6H3v15h18V6h-7M10 2h4v6h-4ZM7.5 11a1 1 0 1 0 .01 0M5.5 17q2-4 4 0Zm8-5h4m-4 4h4',
    phone: 'M7 2h10q1 0 1 1v18q0 1-1 1H7q-1 0-1-1V3q0-1 1-1ZM6 18h12M6 3h12m-6 17h.01',
    lock: 'M4 10h16v12H4ZM7 10V7a5 5 0 0 1 10 0v3m-5 5v2',
    exit: 'M13 6V3H3v18h10v-3m-3-6h12m-6-6 6 6-6 6',
    gallery: 'M2 3h20v18H2Zm0 15 6-6 4 4 3-3 7 7M16 8h.01',
  };

  function icon(name) {
    return paths[name] ? C.createSvg([{ d: paths[name] }]) : U.icon(name);
  }
  function button(style, label, onClick, symbol, text) {
    const el = node('button', null, style);
    el.type = 'button';
    el.setAttribute('aria-label', label);
    if (symbol) el.append(icon(symbol));
    if (text) el.append(node('span', text));
    if (onClick) el.addEventListener('click', onClick);
    return el;
  }
  function phoneDigits(value) {
    return String(value || '').replace(/\D/g, '').replace(/^55(?=\d{11}$)/, '');
  }
  function phoneMask(value) {
    const digits = phoneDigits(value);
    if (!digits) return '';
    return '(' + digits.slice(0, 2) + (digits.length > 2 ? ') ' + digits.slice(2, 7) : '')
      + (digits.length > 7 ? '-' + digits.slice(7) : '');
  }
  function portrait(profile) {
    const parts = (profile.displayName?.trim() || profile.username || '?').split(/\s+/);
    const letters = parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '');
    const ring = node('span', letters.toUpperCase(), 'pf-portrait');
    if (profile.photoUrl) {
      const photo = node('img');
      photo.alt = '';
      photo.addEventListener('error', () => photo.remove(), { once: true });
      photo.src = profile.photoUrl;
      ring.append(photo);
    }
    return ring;
  }
  function identity(screen, profile, actions) {
    const edit = profile.personal !== false ? () => editPhoto(screen, profile, actions) : null;
    const card = node('div', null, 'pf-plate pf-identity');
    const photo = edit ? button('pf-photo', 'Escolher foto de perfil', edit) : node('div', null, 'pf-photo');
    photo.append(portrait(profile));
    const info = node('div', null, 'pf-summary');
    info.append(node('strong', profile.displayName), node('span', profile.roleLabel));
    if (edit) {
      const camera = node('span', null, 'pf-green pf-camera');
      camera.append(icon('camera-solid'));
      photo.append(camera);
      const label = profile.photoUrl ? 'Alterar foto' : 'Adicionar foto';
      info.append(button('pf-green', label, edit, 'camera', label));
    }
    card.append(photo, info);
    return card;
  }
  function row(symbol, label, value, action) {
    const line = node('div', null, 'pf-row pf-row--' + symbol);
    const text = node('div');
    text.append(node('span', label), node('strong', value));
    line.append(icon(symbol), text);
    if (action) line.append(action);
    return line;
  }

  function editor(screen, title, saveLabel, setup) {
    const dialog = node('dialog', null, 'pf-dialog');
    dialog.setAttribute('aria-labelledby', 'pf-dialog-title');
    const form = node('form');
    form.noValidate = true;
    const heading = node('h4', title);
    heading.id = 'pf-dialog-title';
    form.append(heading);
    const error = node('p', null, 'pf-error');
    error.id = 'pf-editor-error';
    error.setAttribute('role', 'alert');
    form.addEventListener('input', () => {
      error.textContent = '';
      form.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid');
    });
    const footer = node('div', null, 'pf-buttons');
    const cancel = button('pf-metal', 'Cancelar', () => dialog.close(), null, 'Cancelar');
    const save = button('pf-green', saveLabel, null, null, saveLabel);
    save.type = 'submit';
    const submit = setup(form, error, save);
    footer.append(cancel, save);
    form.append(error, footer);
    dialog.append(form);
    screen.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.addEventListener('cancel', event => { if (cancel.disabled) event.preventDefault(); });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (save.disabled) return;
      error.textContent = '';
      const task = submit();
      if (!task) return;
      const controls = form.querySelectorAll('button, input');
      controls.forEach(control => { control.disabled = true; });
      save.textContent = 'Salvando…';
      try {
        await task;
        dialog.close();
      } catch (reason) {
        controls.forEach(control => { control.disabled = false; });
        save.textContent = saveLabel;
        error.textContent = reason?.userMessage || 'Não foi possível salvar. Tente novamente.';
        save.focus();
      }
    });
    dialog.showModal();
  }
  function field(form, title, type, autocomplete) {
    const label = node('label', title);
    const input = node('input');
    input.type = type;
    input.autocomplete = autocomplete;
    input.setAttribute('aria-describedby', 'pf-editor-error');
    label.append(input);
    form.append(label);
    return input;
  }
  function invalid(input, error, text) {
    input.setAttribute('aria-invalid', 'true');
    error.textContent = text;
    input.focus();
  }
  function editPhone(screen, profile, actions) {
    editor(screen, 'Editar celular', 'Salvar celular', (form, error) => {
      const phone = field(form, 'Celular', 'tel', 'tel-national');
      phone.placeholder = '(XX) 99999-9999';
      phone.value = phoneMask(profile.phone);
      phone.addEventListener('beforeinput', event => {
        if (event.data && /[^\d()+.\s-]/.test(event.data)) event.preventDefault();
      });
      phone.addEventListener('input', () => {
        const before = phone.value.slice(0, phone.selectionStart).replace(/\D/g, '').length;
        phone.value = phoneMask(phone.value);
        let pos = 0, left = before;
        while (pos < phone.value.length && left) {
          if (/\d/.test(phone.value[pos++])) left--;
        }
        phone.setSelectionRange(pos, pos);
      });
      if (profile.phone) form.append(node('p', 'Para remover o celular, apague o número e salve.'));
      return () => {
        const digits = phoneDigits(phone.value);
        if (!digits && profile.phone) return actions.savePhone(null);
        const mobile = /^(?:1[1-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])9\d{8}$/;
        if (!mobile.test(digits)) return invalid(phone, error, 'Informe um DDD válido e os 9 dígitos do celular.');
        return actions.savePhone(digits);
      };
    });
  }
  function editPassword(screen, actions) {
    editor(screen, 'Alterar senha', 'Salvar senha', (form, error) => {
      const current = field(form, 'Senha atual', 'password', 'current-password');
      const next = field(form, 'Nova senha', 'password', 'new-password');
      next.placeholder = 'De 12 a 200 caracteres';
      const repeat = field(form, 'Repetir nova senha', 'password', 'new-password');
      form.append(node('p', 'Depois de salvar, entre novamente com a nova senha.'));
      return () => {
        if (!current.value || current.value.length > 200) return invalid(current, error, 'Informe a senha atual.');
        if (next.value.length < 12 || next.value.length > 200) return invalid(next, error, 'Use de 12 a 200 caracteres na nova senha.');
        if (next.value === current.value) return invalid(next, error, 'Escolha uma senha diferente da atual.');
        if (next.value !== repeat.value) return invalid(repeat, error, 'As senhas não coincidem.');
        return actions.savePassword(current.value, next.value);
      };
    });
  }
  function editPhoto(screen, profile, actions) {
    editor(screen, 'Foto de perfil', 'Salvar foto', (form, error, save) => {
      const preview = portrait(profile);
      const choices = node('div', null, 'pf-buttons');
      let photo;
      save.disabled = true;
      form.append(preview, choices, node('p', 'JPG, PNG ou WebP de até 12 MB.'));
      for (const camera of [true, false]) {
        const input = node('input');
        input.type = 'file';
        input.accept = camera ? 'image/*' : 'image/jpeg,image/png,image/webp';
        input.hidden = true;
        if (camera) input.setAttribute('capture', 'user');
        const title = camera ? 'Tirar foto' : 'Galeria';
        choices.append(input, button('pf-metal', title, () => input.click(), camera ? 'camera' : 'gallery', title));
        input.addEventListener('change', async () => {
          const file = input.files[0];
          if (!file) return;
          input.value = '';
          save.disabled = true;
          choices.inert = true;
          error.textContent = 'Preparando foto…';
          try {
            photo = await actions.preparePhoto(file);
            if (!form.isConnected) return;
            const reader = new FileReader();
            reader.readAsDataURL(photo);
            reader.onloadend = () => {
              choices.inert = false;
              if (reader.error) {
                error.textContent = 'Não foi possível ler a foto.';
                return;
              }
              const image = node('img');
              image.alt = 'Prévia da foto';
              image.src = reader.result;
              preview.replaceChildren(image);
              error.textContent = '';
              save.disabled = false;
            };
          } catch (reason) {
            choices.inert = false;
            error.textContent = reason?.userMessage || 'Selecione uma imagem válida.';
          }
        });
      }
      return () => actions.savePhoto(photo);
    });
  }

  function create(profile, actions) {
    const personal = profile.personal !== false;
    const screen = node('section', null, 'pf-screen');
    const heading = node('header');
    heading.append(button('pf-metal pf-back', 'Voltar', actions.back, 'arrow'), node('h3', 'Meu perfil'));
    const card = identity(screen, profile, actions);
    const data = node('div', null, 'pf-plate pf-account');
    const store = button('pf-store', 'Minha loja', actions.store, 'next');
    data.append(row('account', 'Usuário', profile.username), row('pickup-solid', 'Unidade', profile.unitName, store));
    screen.append(heading, card, node('h4', 'Minha conta'), data);
    if (personal) {
      const edit = button('pf-metal pf-edit', 'Editar celular', () => editPhone(screen, profile, actions), null, 'Editar');
      edit.append(icon('next'));
      data.append(row('phone', 'Celular', phoneMask(profile.phone) || 'Não informado', edit));
      const password = button('pf-plate pf-action', 'Alterar senha', () => editPassword(screen, actions), 'lock', 'Alterar senha');
      password.append(icon('next'));
      screen.append(password);
      if (actions.invitations) screen.append(button('pf-plate pf-action', 'Convites de unidades', actions.invitations, 'pickup-solid', 'Convites de unidades'));
    }
    screen.append(button('pf-plate pf-action pf-exit', 'Sair da conta', actions.logout, 'exit', 'Sair da conta'));
    const title = heading.querySelector('h3');
    title.tabIndex = -1;
    queueMicrotask(() => {
      if (screen.isConnected && !screen.querySelector('dialog[open]')) title.focus({ preventScroll: true });
    });
    return screen;
  }
  function updatePhoto(screen, profile, actions) {
    const card = screen.querySelector('.pf-identity');
    if (!card) return;
    const restoreFocus = card.contains(document.activeElement);
    const next = identity(screen, profile, actions);
    card.replaceWith(next);
    if (restoreFocus) next.querySelector('button')?.focus({ preventScroll: true });
  }

  C.partnerProfileView = { create, updatePhoto };
}());
