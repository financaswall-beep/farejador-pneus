// Só o parceiro. As ações continuam nas rotas financeiras existentes.
(function () {
  const labels = {
    receber:'Confirmar recebimento', perda:'Registrar perda', recuperar:'Recuperar perda',
    renegociar:'Renegociar vencimento', editar:'Editar conta', cancelar:'Cancelar conta',
  };
  const blank = () => ({ kind:'', action:'', title:'', description:'', name:'', amount:'', date:'',
    method:'', reason:'', error:'', saving:false, blocked:false, balance:0 });
  const balance = (row, action) => Number(action === 'recuperar' ? row.recoverable_amount ?? row.written_off_amount : row.open_amount ?? row.amount);
  const amount = text => {
    const raw = String(text).trim();
    if (!/^(?:\d+(?:[.,]\d{1,2})?|\d{1,3}(?:\.\d{3})+,\d{1,2})$/.test(raw)) return NaN;
    const value = Number(raw.includes(',') ? raw.replaceAll('.','').replace(',','.') : raw);
    return Number.isSafeInteger(Math.round(value*100)) && Math.abs(value*100-Math.round(value*100))<1e-6 ? value : NaN;
  };
  window.partnerBills = function () {
    let selected = null;
    // Uma confirmação perdida invalida a cópia do título até uma nova leitura do servidor.
    const stale = new WeakSet();
    return {
      open:false,kind:'expense',description:'',name:'',amount:'',due_date:'',date:'',payment_method:'Pix',
      bill:blank(), showAllPayables:false, showAllReceivables:false,
      init() {
        const clear = () => {
          this.billClose();
          this.open = this.showAllPayables = this.showAllReceivables = false;
          this.description = this.name = this.amount = this.due_date = this.date = '';
          this.payment_method = 'Pix';
        };
        this.$watch('panelPartnerToken',clear);
        this.$watch('currentPage',clear);
      },
      billAllowed(kind,row,action) {
        if (this.currentPage !== 'financeiro' || !this.isPartnerPanel() || !this.hasPanelModule('financeiro')
            || !row?.id || !['payable','receivable'].includes(kind) || row.installments?.length || row.managed_by_matrix
            || (action !== 'receber' && !this.partnerFinanceiroOwner())) return false;
        if (action === 'recuperar') return kind === 'receivable'
          && ['written_off','resolved'].includes(row.status) && balance(row,action)>0;
        if (row.status !== 'open' || !(balance(row,action)>0)) return false;
        if (action === 'editar' || action === 'cancelar') {
          return !row.managed_by_sale && !row.source_order_id && !row.source_purchase_id
            && row.category !== 'employee' && !Number(row.paid_amount) && !Number(row.received_amount)
            && !Number(row.written_off_amount) && Number(row.amount) === balance(row,action);
        }
        return kind === 'receivable' && ['receber','perda','renegociar'].includes(action);
      },
      billClose() {
        selected = null;
        this.bill = blank();
        this.$refs.billDialog?.close();
      },
      billOpen(kind,row,action) {
        const state = this.partnerFinanceiro;
        if (state.busy || state.loading || !this.billAllowed(kind,row,action)) return;
        if (stale.has(row)) {
          state.actionError = 'Atualize a lista e confira o saldo antes de repetir.';
          return;
        }
        selected = { token:this.panelPartnerToken, id:row.id, version:state.request };
        const due = String(row.due_date || '').slice(0,10);
        const value = balance(row,action);
        this.bill = { ...blank(), kind, action, title:labels[action], balance:value,
          description:row.description || '', name:row.customer_name || row.counterparty_name || row.description || 'Conta',
          amount:value.toFixed(2).replace('.',','), date:due };
        this.$refs.billDialog.showModal();
      },
      async billSubmit() {
        const b = this.bill, state = this.partnerFinanceiro;
        if (!selected || state.busy || state.loading || b.saving || b.blocked) return;
        const {kind,action} = b;
        const rows = kind === 'payable' ? state.payables : state.receivables;
        const row = rows.find(item=>item.id===selected.id);
        if (selected.token!==this.panelPartnerToken || selected.version!==state.request
            || !this.billAllowed(kind,row,action) || balance(row,action)!==b.balance) {
          b.error = 'A conta ou o acesso mudou. Feche e atualize a lista.'; b.blocked = true; return;
        }
        const value = amount(b.amount), method = b.method.trim(), reason = b.reason.trim();
        if (!['cancelar','renegociar'].includes(action) && (!(value>0) || (action!=='editar' && value>b.balance))) {
          b.error = 'Confira o valor em reais e centavos.'; return;
        }
        if (['receber','recuperar'].includes(action) && !method) {
          b.error = 'Selecione a forma de recebimento.'; return;
        }
        if (['perda','recuperar','renegociar'].includes(action) && reason.length<3) {
          b.error = 'Explique o motivo com pelo menos 3 caracteres.'; return;
        }
        if ((action==='editar' && !b.description.trim()) || (['editar','renegociar'].includes(action) && !b.date)
            || (action==='renegociar' && b.date===String(row.due_date).slice(0,10))) {
          b.error = 'Confira a descrição e o novo vencimento.'; return;
        }
        b.saving = true; b.error = '';
        const attempt = selected;
        let ok = false;
        try {
          if (action==='editar') ok = await this.partnerFinanceiroEdit(kind,row,{
            description:b.description.trim(),amount:value,due_date:b.date });
          if (action==='cancelar') ok = await this.partnerFinanceiroDelete(kind,row);
          if (action==='receber') ok = await this.partnerFinanceiroReceive(row,{amount:value,payment_method:method});
          if (action==='renegociar') ok = await this.partnerFinanceiroCredit(action,row,{due_date:b.date,reason});
          if (action==='perda') ok = await this.partnerFinanceiroCredit(action,row,{amount:value,reason});
          if (action==='recuperar') ok = await this.partnerFinanceiroCredit(action,row,{
            amount:value,reason,note:reason,payment_method:method });
        } finally {
          if (!ok) {
            stale.add(row);
            if (attempt.token===this.panelPartnerToken && attempt.version===state.request && !state.loading) {
              await this.loadPartnerFinanceiro?.();
            }
          }
          b.saving = false;
          if (this.bill === b) {
            if (ok) this.billClose();
            else {
              b.blocked = true;
              b.error = state.actionError || 'Sem confirmação. Atualize a lista e confira o saldo antes de repetir.';
            }
          }
        }
      },
    };
  };
}());
