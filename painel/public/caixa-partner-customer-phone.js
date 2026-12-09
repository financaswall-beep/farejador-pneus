(function () {
  'use strict';
  const C = window.Caixa;
  const input = document.getElementById('checkout-customer-phone');
  const error = document.getElementById('partner-customer-phone-error');
  const originalPlaceholder = input.placeholder;
  const originalAutocomplete = input.autocomplete;
  const hint = 'Informe um telefone com DDD, como (21) 99999-9999 ou (21) 3333-4444.';
  // Mesmo formato nacional usado por normalizeCheckoutPhone no servidor.
  const phonePattern = /^[1-9]\d(?:9\d{8}|[2-5]\d{7})$/;

  function national(value) {
    const text = value.trim();
    if (!text) return '';
    if (!/^\+?[\d\s().-]+$/.test(text)) return null;
    const digits = text.replace(/\D/g, '');
    if (text.startsWith('+')) return text.startsWith('+55') && digits.length > 2 ? digits.slice(2) : null;
    return digits || null;
  }

  function mask(digits) {
    if (!digits) return '';
    const local = digits.slice(2);
    if (!local) return '(' + digits;
    const split = local.startsWith('9') ? 5 : 4;
    return '(' + digits.slice(0, 2) + ') ' + local.slice(0, split) + (local.length > split ? '-' + local.slice(split) : '');
  }

  function showError(message) {
    if (error.textContent !== message) error.textContent = message;
    error.hidden = !message;
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  function format(deleting = false) {
    const raw = input.value;
    // Ao apagar o último algarismo pode sobrar apenas o parêntese da máscara.
    if (deleting && /^[().\s-]+$/.test(raw)) input.value = '';
    const digits = national(input.value);
    if (digits === null || digits.length > 11) { showError(hint); return; }
    const masked = mask(digits);
    if (masked !== raw) {
      const pos = input.selectionStart ?? raw.length;
      const removed = raw.trim().startsWith('+55') ? 2 : 0;
      const count = Math.max(0, raw.slice(0, pos).replace(/\D/g, '').length - removed);
      input.value = masked;
      let i = 0, seen = 0;
      while (i < masked.length && seen < count) { if (/\d/.test(masked[i++])) seen++; }
      input.setSelectionRange(i, i);
    }
    showError('');
  }

  input.addEventListener('beforeinput', event => {
    if (!C.isPartner()) return;
    // A tecla de apagar deve atingir o algarismo vizinho mesmo junto a ")" ou "-".
    const backward = event.inputType === 'deleteContentBackward';
    const forward = event.inputType === 'deleteContentForward';
    const pos = input.selectionStart;
    if ((backward || forward) && pos !== null && pos === input.selectionEnd) {
      const value = input.value;
      const digits = national(value);
      if (digits && mask(digits) === value) {
        let i = backward ? pos - 1 : pos;
        while (i >= 0 && i < value.length && !/\d/.test(value[i])) i += backward ? -1 : 1;
        if (i >= 0 && i < value.length && (backward ? i < pos - 1 : i > pos)) {
          input.setSelectionRange(backward ? i : pos, backward ? pos : i + 1);
        }
      }
    }
    if (event.inputType === 'insertText' && event.data?.length === 1 && input.value && input.selectionStart === input.selectionEnd && /[^\d+\s().-]/.test(event.data)) {
      event.preventDefault();
      showError(hint);
    }
  });
  input.addEventListener('input', event => { if (C.isPartner()) format(event.inputType?.startsWith('delete')); });

  function open() {
    showError('');
    input.placeholder = C.isPartner() ? '(XX) 99999-9999' : originalPlaceholder;
    input.autocomplete = C.isPartner() ? 'tel-national' : originalAutocomplete;
    if (C.isPartner()) {
      input.setAttribute('aria-describedby', error.id);
      format();
    } else input.removeAttribute('aria-describedby');
  }
  function read() {
    const digits = national(input.value);
    if (digits === '' || (digits !== null && phonePattern.test(digits))) { showError(''); return digits; }
    showError(hint);
    input.focus();
    return null;
  }
  C.partnerCustomerPhone = { open, read };
}());
