// Esta camada é visível no HTML inicial. O nome serve só de legenda.
// A sessão continua sendo consumida e validada por start() em caixa.js.
(function () {
  'use strict';
  const cover = document.getElementById('unit-transition');
  const label = document.getElementById('unit-transition-label');
  const shell = document.querySelector('.caixa-shell');

  function show(name) {
    label.textContent = typeof name === 'string' && name.trim()
      ? 'Abrindo ' + name.trim() + '…' : 'Abrindo unidade…';
    shell.inert = true;
    cover.hidden = false;
  }

  function finish() {
    cover.hidden = true;
    shell.inert = false;
    if (!document.getElementById('login-view').classList.contains('hidden')) {
      document.getElementById('caixa-username').focus({ preventScroll: true });
    }
  }

  const Caixa = window.Caixa = window.Caixa || {};
  Caixa.unitTransition = { show, finish };
  try {
    const transfer = sessionStorage.getItem('farejador_operation_entry');
    show(transfer ? JSON.parse(transfer)?.store_name : null);
  } catch { show(); }
}());
