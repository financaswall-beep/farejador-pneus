(function () {
  'use strict';
  const C = window.Caixa;
  const path = 'operacao/perfil';
  const roles = { vendedor: 'Vendedor', estoque: 'Estoquista', entregador: 'Entregador', colaborador: 'Colaborador' };
  let session, page, returningFromStore = false, previous = 'partner-home';

  function current(owner) {
    return owner === session && owner?.key && owner.key === C.sessionFingerprint() && C.isPartner();
  }
  function userError(userMessage) {
    return Object.assign(new Error('profile_failed'), { userMessage });
  }
  async function requestPhoto(owner, body) {
    const options = body ? { method: 'PUT', body, headers: { 'Content-Type': body.type } } : { cache: 'no-store' };
    const response = await C.authenticatedFetch(C.operationPath(path + '/foto'), { ...options, signal: owner.abort.signal });
    if (!body && (response.status === 204 || response.status === 403)) return null;
    if (!response.ok) throw Object.assign(new Error('photo_failed'), { status: response.status });
    const blob = await response.blob();
    if (!blob.size || blob.type !== 'image/webp') throw new Error('photo_failed');
    return blob;
  }
  function setPhoto(owner, blob) {
    if (owner.photoUrl) URL.revokeObjectURL(owner.photoUrl);
    owner.photoUrl = URL.createObjectURL(blob);
    C.partnerHome.paintAvatar(owner.photoUrl);
  }
  async function loadPhoto(owner) {
    try {
      const photo = await requestPhoto(owner);
      // A pessoa pode ter salvo outra foto enquanto a leitura inicial estava pendente.
      if (!photo || !current(owner) || owner.photoUrl) return;
      setPhoto(owner, photo);
      if (page?.view && page.personal) {
        page.model.photoUrl = owner.photoUrl;
        C.partnerProfileView.updatePhoto(page.view, page.model, page.actions);
      }
    } catch (_) {
      if (!current(owner) || owner.photoUrl) return;
      owner.photoFailed = true;
      if (page?.personal) C.showToast('Não foi possível carregar sua foto.');
    }
  }
  function reset() {
    session?.abort.abort();
    if (session?.photoUrl) URL.revokeObjectURL(session.photoUrl);
    session = page = null;
    previous = 'partner-home';
    returningFromStore = false;
  }
  function start(data) {
    reset();
    session = {
      key: C.sessionFingerprint(), abort: new AbortController(),
      fallback: {
        display_name: data.display_name || C.stored(C.keys.name), username: data.username || C.stored(C.keys.user),
        unit_name: data.store_name || data.unit_name || C.stored(C.keys.store),
        role: data.role || C.stored(C.keys.role), job_role: data.job_role,
      },
    };
    void loadPhoto(session);
  }
  function enter(from) {
    if (from !== 'partner-profile' || !returningFromStore) {
      previous = ({ 'partner-pickup': 'partner-pickups', 'partner-delivery': 'partner-deliveries',
        'partner-photo': 'partner-photos', 'partner-profile': 'partner-home' })[from] || from;
    }
    returningFromStore = false;
    page = null;
  }
  function leave(next) {
    page = null;
    returningFromStore = next === 'partner-profile';
  }
  function back() { C.partnerHome.open(previous); }
  function logout() { C.elements.logout.click(); }
  function mount(view) {
    C.partnerUI.mount(view, 'partner-account');
    C.partnerUI.root.scrollTop = 0;
  }
  function display(owner, screen) {
    const profile = screen.profile;
    screen.model = {
      displayName: profile.display_name?.trim() || profile.username || 'Colaborador',
      username: profile.username, unitName: profile.unit_name || owner.fallback.unit_name,
      roleLabel: profile.role === 'owner' ? 'Proprietário' : roles[profile.job_role] || 'Colaborador',
      phone: profile.phone, photoUrl: owner.photoUrl, personal: screen.personal,
    };
    screen.actions = {
      back, logout, store: () => C.partnerHome.open('partner-profile'), preparePhoto,
      savePhone: phone => save(owner, screen, 'phone', { phone }),
      savePhoto: blob => save(owner, screen, 'photo', blob),
      savePassword: (current_password, new_password) => save(owner, screen, 'password', { current_password, new_password }),
    };
    screen.view = C.partnerProfileView.create(screen.model, screen.actions);
    mount(screen.view);
  }
  function status(text, retry) {
    const view = C.partnerUI.section('Meu perfil', back);
    view.appendChild(C.partnerUI.node('p', text, 'ps-copy'));
    if (retry) {
      view.appendChild(C.partnerUI.button('Tentar novamente', retry));
      view.appendChild(C.partnerUI.button('Minha loja', () => C.partnerHome.open('partner-profile'), 'secondary'));
      view.appendChild(C.partnerUI.button('Sair da conta', logout, 'secondary'));
    }
    mount(view);
  }
  async function load(owner, screen) {
    try {
      screen.profile = await C.partnerData.api(path, { cache: 'no-store', signal: owner.abort.signal });
      screen.personal = true;
    } catch (error) {
      if (!current(owner) || screen !== page) return;
      if (error.status !== 403 || error.message !== 'personal_session_required') {
        status('Não foi possível carregar seu perfil.', () => { page = null; render(); });
        return;
      }
      screen.profile = owner.fallback;
      screen.personal = false;
    }
    if (!current(owner) || screen !== page) return;
    display(owner, screen);
    if (owner.photoFailed && screen.personal) C.showToast('Não foi possível carregar sua foto.');
  }
  function render() {
    // A atualização periódica dos pedidos não deve substituir um formulário em uso.
    if (page || !current(session)) return;
    page = {};
    status('Carregando perfil…');
    if (session.photoFailed) {
      session.photoFailed = false;
      void loadPhoto(session);
    }
    void load(session, page);
  }
  async function preparePhoto(file) {
    if (!file?.size || !/^image\/(jpeg|png|webp)$/.test(file.type)) {
      throw userError('Escolha uma foto JPG, PNG ou WebP.');
    }
    if (file.size > 12 * 1024 * 1024) throw userError('Escolha uma foto de até 12 MB.');
    const image = new Image();
    const url = URL.createObjectURL(file);
    try {
      image.src = url;
      await image.decode();
      const width = image.naturalWidth, height = image.naturalHeight;
      const side = Math.min(width, height);
      if (!side) throw new Error('invalid_photo');
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = Math.min(side, 768);
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, (width - side) / 2, (height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
      if (!blob?.size) throw new Error('invalid_photo');
      return blob;
    } finally { URL.revokeObjectURL(url); }
  }
  async function save(owner, screen, field, data) {
    if (!current(owner) || page !== screen || !screen.personal || owner.saving) throw userError('Entre novamente.');
    owner.saving = true;
    try {
      const password = field === 'password';
      const result = field === 'photo' ? await requestPhoto(owner, data) : await C.partnerData.api(path + (password ? '/senha' : ''), {
        method: password ? 'POST' : 'PATCH', signal: owner.abort.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      });
      if (!current(owner)) return;
      if (password) {
        C.clearSession();
        C.elements.form.reset();
        C.showLogin('Senha alterada. Entre novamente com a nova senha.');
        C.elements.username.focus({ preventScroll: true });
        return;
      }
      if (field === 'phone') screen.profile.phone = result.phone;
      else { setPhoto(owner, result); owner.photoFailed = false; }
      if (screen === page) {
        display(owner, screen);
        C.showToast(field === 'photo' ? 'Foto atualizada.' : 'Celular atualizado.');
      }
    } catch (error) {
      if (error.message === 'invalid_current_password') throw userError('Senha atual incorreta.');
      if (error.message === 'same_password') throw userError('Escolha uma senha diferente da atual.');
      if (error.status === 429) throw userError('Muitas tentativas. Aguarde alguns minutos.');
      if (field === 'photo' && error.status === 503) throw userError('Fotos indisponíveis no momento. Tente novamente mais tarde.');
      if (field === 'phone' && error.status === 400) throw userError('Confira o DDD e o número de celular.');
      throw userError('Não foi possível salvar. Tente novamente.');
    } finally { owner.saving = false; }
  }

  C.partnerProfile = { start, enter, leave, render, reset, busy: () => Boolean(session?.saving),
    storeBack: () => returningFromStore ? 'partner-account' : 'partner-home' };
}());
