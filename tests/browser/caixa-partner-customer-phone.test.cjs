const assert = require('node:assert/strict');
const {test} = require('node:test');
const {chromium} = require(process.env.FAREJADOR_PLAYWRIGHT_MODULE || 'playwright');
const base = 'http://127.0.0.1:' + (process.env.PARTNER_PREVIEW_PORT || '8765');

test('o parceiro salva somente telefone brasileiro completo ou em branco', async () => {
  const browser = await chromium.launch({channel:process.env.FAREJADOR_BROWSER_CHANNEL || 'msedge',headless:true});
  try {
    const p = await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
    p.setDefaultTimeout(10000);
    await p.route('**/*', r => new URL(r.request().url()).origin === base ? r.continue() : r.abort());
    await p.goto(base + '/_preview/parceiro?acesso=vendas&cenario=vazio#balcao');
    const open = p.locator('#checkout-customer-button'), modal = p.locator('#checkout-customer-modal');
    const input = modal.locator('input[type=tel]'), error = modal.locator('[role=alert]');
    const save = modal.getByRole('button',{name:'Salvar cliente'});
    await open.click();
    assert.equal(await input.getAttribute('placeholder'),'(XX) 99999-9999');
    assert.equal(await input.getAttribute('inputmode'),'tel');
    assert.equal(await input.getAttribute('autocomplete'),'tel-national');
    await input.pressSequentially('21987654321');
    assert.equal(await input.inputValue(),'(21) 98765-4321');
    const caret = (start, end = start) => input.evaluate((el, [a, b]) => el.setSelectionRange(a, b), [start, end]);
    // Atravesse o hífen e os separadores do DDD em ambos os sentidos.
    await caret(11); await input.press('Backspace');
    assert.equal(await input.inputValue(),'(21) 98764-321');
    await input.press('5'); assert.equal(await input.inputValue(),'(21) 98765-4321');
    await caret(10); await input.press('Delete');
    assert.equal(await input.inputValue(),'(21) 98765-321');
    await input.press('4'); assert.equal(await input.inputValue(),'(21) 98765-4321');
    await caret(5); await input.press('Backspace');
    assert.equal(await input.inputValue(),'(29) 8765-4321');
    await input.press('1'); assert.equal(await input.inputValue(),'(21) 98765-4321');
    await caret(6,8); await input.pressSequentially('12');
    assert.equal(await input.inputValue(),'(21) 91265-4321');
    await caret(6,8); await input.pressSequentially('87');
    await input.press('End'); await input.press('Backspace');
    assert.equal(await input.inputValue(),'(21) 98765-432');
    await save.click();
    assert(await modal.isVisible()); assert(await error.isVisible());
    assert.equal(await input.getAttribute('aria-invalid'),'true');
    assert(await input.evaluate(el => document.activeElement === el));
    // Inserir pela API de edição do navegador gera um evento input, como o preenchimento automático.
    const insert = async text => {
      await input.focus();
      await input.evaluate(el => el.select());
      await p.keyboard.insertText(text);
    };
    for (const invalid of ['sem número','(21) 9A765-4321','219876543210','2198765432','01987654321','+1 415 555 0123']) {
      await insert(invalid);
      await save.click();
      assert(await modal.isVisible(),invalid);
      assert(await error.isVisible(),invalid);
    }
    await insert('+55 (21) 98765-4321');
    assert.equal(await input.inputValue(),'(21) 98765-4321');
    await save.click(); await modal.waitFor({state:'hidden'});
    await open.click(); assert.equal(await input.inputValue(),'(21) 98765-4321');
    await input.fill('2134567890'); assert.equal(await input.inputValue(),'(21) 3456-7890');
    await save.click(); await modal.waitFor({state:'hidden'});
    await open.click();
    await insert('219876');
    await save.click(); assert(await modal.isVisible());
    await modal.getByRole('button',{name:'Voltar', exact:true}).click();
    await open.click(); assert.equal(await input.inputValue(),'(21) 3456-7890');
    await input.press('End');
    for (let n = 0; n < 10; n++) await input.press('Backspace');
    assert.equal(await input.inputValue(),'');
    await save.click(); await modal.waitFor({state:'hidden'});
    await open.click(); assert.equal(await input.inputValue(),'');
    await p.goto(base + '/_preview/matriz#balcao');
    if (!await open.isVisible()) await p.locator('#nav-cash').click();
    await open.click(); assert.equal(await input.getAttribute('placeholder'),'(21) 99999-9999');
    assert.equal(await input.getAttribute('autocomplete'),'tel');
    await input.fill('123'); assert.equal(await input.inputValue(),'123');
    assert.equal(await input.getAttribute('aria-invalid'),null);
    await save.click(); await modal.waitFor({state:'hidden'});
    await p.close();
  } finally { await browser.close(); }
});
