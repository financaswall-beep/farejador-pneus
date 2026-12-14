const {chromium}=require(process.env.FAREJADOR_PLAYWRIGHT_MODULE || 'playwright'),fs=require('fs'),assert=require('node:assert/strict');
const html=fs.readFileSync('painel/public/index.html','utf8'), body=fs.readFileSync('parceiro/public/contas-loja.js','utf8'),alpine=fs.readFileSync('painel/public/vendor/alpine-3.14.9.min.js','utf8');
const css=['painel/public/tailwind.css','parceiro/public/convites-unidades.css'].map(f=>fs.readFileSync(f,'utf8')).join('\n');
const {test}=require('node:test');
test('Contas da loja exigem confirmação antes de registrar em cinco larguras', async () => {
const browser=await chromium.launch({channel:process.env.FAREJADOR_BROWSER_CHANNEL||'msedge',headless:true});
try{
const s=html.lastIndexOf('<div x-show=',html.indexOf('x-data="partnerBills()"')), end=html.indexOf('</form></div>',html.indexOf('Promise.resolve(partnerFinanceiroCreate',s));
assert(s>0&&end>s);
const piece=html.slice(s,end+13)+'</div>';
const p=await browser.newPage({viewport:{width:390,height:844}}),errors=[];p.setDefaultTimeout(6500);p.on('pageerror',e=>errors.push(e.message));
await p.route('**/*',r=>r.fulfill({status:200,contentType:'text/html',body:'<html lang="pt-BR"><meta charset="utf-8"><style>[x-cloak]{display:none}'+css+'</style><body x-data="testPanel()">'+piece+'</body></html>'}));
await p.goto('https://teste.local/');
await p.addScriptTag({content:body+'\n'+fs.readFileSync('painel/public/app.partner-financeiro.js','utf8')});
await p.addScriptTag({content:`
window.testPanel=function(){
const panel=window.PAINEL_MODULES.partnerFinanceiro();
const row={id:'id',customer_name:'Cliente teste',status:'open',description:'Pneu',amount:150,open_amount:150,due_date:'2026-12-28'};
window.calls=[];
Object.assign(panel.partnerFinanceiro,{summary:{sales_month:0,open_payables_total:0,open_receivables_total:150},receivables:[row],payables:[{...row,category:'employee',counterparty_name:'Equipe'}]});
return Object.assign(panel,{panelPartnerToken:'a',currentPage:'financeiro',panelWorkplace:{role:'owner',name:'Loja de demonstração'},hasPanelModule:()=>true,isPartnerPanel:()=>true,
formatCurrency:n=>'R$ '+Number(n).toFixed(2).replace('.',','),partnerFinanceiroRun(...args){window.calls.push(args);return true}});
};`});
await p.addScriptTag({content:alpine});
const button=n=>p.getByRole('button',{name:n,exact:true});
for(const width of [320,390,768,1024,1366]) {
 await p.setViewportSize({width,height:width>768?800:850});
 await button('Receber').click();await p.locator('dialog[open]').waitFor();
 assert(await p.evaluate(()=>document.body.scrollWidth<=innerWidth));
 await p.keyboard.press('Escape');await p.locator('dialog[open]').waitFor({state:'hidden'});
 await button('Perda').click();await button('Voltar').click();
 await button('Cancelar conta').click();await button('Voltar').click();
 await button('Renegociar').click();await p.locator('dialog input[type=date]').fill('2027-01-15');
 await p.locator('dialog textarea').fill('Nova data combinada com o cliente');
 await button('Voltar').click();
}
assert.deepStrictEqual(await p.evaluate(()=>window.calls),[]);
await button('Receber').click();await p.locator('dialog input[placeholder]').fill('Pix');await button('Confirmar recebimento').click();
await p.locator('dialog[open]').waitFor({state:'hidden'});
const calls=await p.evaluate(()=>window.calls);
assert.equal(calls.length,1);
assert.equal(calls[0][3].expected_open_amount,150);
assert.deepEqual(errors,[]);
}finally{await browser.close()}
});
