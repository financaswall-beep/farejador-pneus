(function () {
  'use strict';
  const C = window.Caixa;
  const U = C.partnerUI;
  const key = 'farejador.partner.device.orientation';
  const names = { auto: 'Automática', portrait: 'Em pé', landscape: 'Deitado' };
  const currentSession = () => C.isPartner() && Boolean(C.token());
  const api = () => window.screen?.orientation;
  const standalone = () => window.navigator?.standalone === true ||
    Boolean(window.matchMedia?.('(display-mode: standalone), (display-mode: fullscreen)').matches);
  let choice = 'auto', active = '', note = '', busy = false, version = 0;
  let ownFullscreen = false, fullscreenLock = false, controls = null;
  function read() {
    try { const pref = localStorage.getItem(key); return pref === 'portrait' || pref === 'landscape' ? pref : 'auto'; }
    catch (_) { return 'auto'; }
  }
  function save(value) {
    choice = value;
    try { localStorage.setItem(key, value); }
    catch (_) { /* Ainda vale para a sessão deste aparelho. */ }
  }
  function status() {
    if (busy) return 'Aplicando a orientação…';
    if (active) return 'Tela fixada ' + (active === 'portrait' ? 'em pé' : 'na horizontal') + ' pelo app.';
    if (note) return note;
    return choice === 'auto' ? 'O app acompanha a orientação permitida pelo aparelho.'
      : 'Preferência: ' + names[choice] + '. Toque em Aplicar orientação para tentar fixar a tela.';
  }
  function paint() {
    if (!controls) return;
    controls.select.disabled = busy;
    controls.apply.disabled = busy;
    controls.message.textContent = status();
    controls.message.dataset.state = active ? 'locked' : busy ? 'pending' : choice === 'auto' ? 'auto' : 'unlocked';
  }
  function unlock() {
    if (active) { try { api()?.unlock?.(); } catch (_) { /* O navegador pode já ter liberado. */ } }
    active = ''; fullscreenLock = false;
  }
  async function exitOwned() {
    if (!ownFullscreen) return;
    ownFullscreen = false;
    if (document.fullscreenElement === document.documentElement) {
      try { await document.exitFullscreen(); } catch (_) { /* A saída também pode ser feita pelo navegador. */ }
    }
  }
  async function apply(value, gesture) {
    if (busy || !currentSession() || !Object.hasOwn(names, value)) return;
    const gen = version;
    const valid = () => gen === version && currentSession();
    if (gesture) save(value);
    busy = true; note = ''; paint();
    try {
      if (value === 'auto') { unlock(); await exitOwned(); return; }
      if (typeof api()?.lock !== 'function') throw new Error('unavailable');
      if (active === value) return;
      unlock();
      if (gesture && !standalone() && !document.fullscreenElement && document.documentElement.requestFullscreen) {
        try {
          await document.documentElement.requestFullscreen();
          ownFullscreen = document.fullscreenElement === document.documentElement;
        } catch (_) { /* Alguns aparelhos permitem o bloqueio mesmo sem tela cheia. */ }
      }
      if (!valid()) { await exitOwned(); return; }
      const wasFull = Boolean(document.fullscreenElement);
      await api().lock(value);
      active = value;
      if (!valid() || (wasFull && !document.fullscreenElement)) { unlock(); await exitOwned(); return; }
      fullscreenLock = wasFull;
    } catch (_) {
      if (valid()) note = 'O app não conseguiu fixar a tela. Use o bloqueio do aparelho conforme as instruções abaixo.';
      await exitOwned();
    } finally { busy = false; paint(); }
  }
  function start() {
    if (!currentSession()) return;
    choice = read();
    if (choice !== 'auto' && (standalone() || document.fullscreenElement)) void apply(choice, false);
  }
  function reset() { version++; note = ''; controls = null; unlock(); void exitOwned(); }
  document.addEventListener?.('fullscreenchange', () => {
    if (!document.fullscreenElement && (fullscreenLock || ownFullscreen)) {
      ownFullscreen = false; unlock();
      if (choice !== 'auto') note = 'Tela cheia encerrada. Toque em Aplicar orientação para tentar fixar novamente.';
      paint();
    }
  });
  function card() {
    // A carga assíncrona dos dados da loja não deve fechar o controle já aberto.
    if (controls?.el.isConnected) return controls.el;
    const el = U.node('details', null, 'ps-orientation');
    el.id = 'partner-orientation';
    const title = U.node('summary', 'Orientação do aparelho');
    const form = U.node('div', null, 'ps-orientation-body');
    const label = U.node('label', 'Posição da tela'); label.htmlFor = 'partner-orientation-choice';
    const select = U.node('select'); select.id = label.htmlFor;
    Object.entries(names).forEach(([value, text]) => {
      const option = U.node('option', text); option.value = value; select.appendChild(option);
    });
    select.value = choice;
    const applyButton = U.button('Aplicar orientação', () => void apply(select.value, true), 'primary');
    applyButton.id = 'partner-orientation-apply';
    const message = U.node('p'); message.id = 'partner-orientation-status';
    message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');
    const help = U.node('details', null, 'ps-orientation-help');
    help.append(U.node('summary', 'Como travar pelo aparelho'),
      U.node('p', 'iPad: coloque na posição desejada, abra a Central de Controle e ative o bloqueio de orientação.'),
      U.node('p', 'Android: abra as Configurações rápidas e desative o Giro automático na posição desejada. As opções variam conforme o modelo.'));
    form.append(U.node('p', 'A escolha vale neste navegador. Ao fixar, o app pode entrar em tela cheia.'), label, select, applyButton, message, help);
    el.append(title, form); controls = { el, select, apply: applyButton, message }; paint();
    return el;
  }
  C.partnerOrientation = { start, reset, card };
}());
