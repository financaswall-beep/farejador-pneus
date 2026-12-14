// Solicitações de filial. A loja pode operar localmente antes da aprovação da Rede.
(function () {
  'use strict';
  const base = '/admin/api/partners/branches';
  const labels = { pending: 'Aguardando a Matriz', rejected: 'Revisar cadastro', approved: 'Aprovada' };
  const empty = () => ({ name: '', address: '', city: '', phone: '' });
  const digits = text => String(text || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '').slice(0, 11);
  const phone = text => {
    const value = digits(text);
    if (value.length <= 2) return value ? '(' + value : '';
    const local = value.slice(2);
    const prefix = local.length > 8 ? 5 : 4;
    return '(' + value.slice(0, 2) + ') ' + local.slice(0, prefix) + (local.length > prefix ? '-' + local.slice(prefix) : '');
  };
  window.partnerBranches = function (matrix = false) {
    let lastKey = '', previous = '';
    return {
      branchesOpen: false, branchesBusy: false, branchNotice: '', branchAlert: '', branchRows: [],
      branchForm: empty(), branchReview: null, branchReason: '', branchVersion: 0,
      init() {
        this.$watch('panelPartnerToken', () => this.dismissBranches());
        this.$watch('adminAuthenticated', () => this.dismissBranches());
        this.$watch('currentPage', () => this.dismissBranches());
      },
      branchAllowed() {
        return matrix ? this.isMatrixPanel() && this.adminUser?.role === 'owner'
          : this.isPartnerPanel() && this.panelWorkplace?.role === 'owner';
      },
      branchPhone(event) { this.branchForm.phone = event.target.value = phone(event.target.value); },
      branchContact(row) { return [row.address, row.city, phone(row.phone)].filter(Boolean).join(' · '); },
      branchStatus(row) { return labels[row.status] || 'Conferir situação'; },
      dismissBranches() {
        this.branchVersion++;
        this.branchesOpen = this.branchesBusy = false;
        this.branchRows = [];
        this.branchReview = null;
        this.branchForm = empty();
        this.branchReason = this.branchAlert = this.branchNotice = lastKey = previous = '';
        this.$refs.branchDialog?.close();
      },
      async branchesShow() {
        if (!this.branchAllowed() || this.branchesBusy) return;
        this.branchesOpen = true;
        if (!this.$refs.branchDialog.open) this.$refs.branchDialog.showModal();
        await this.branchesLoad();
      },
      async branchesLoad() {
        if (!this.branchAllowed() || !this.branchesOpen || this.branchesBusy) return;
        const version = ++this.branchVersion;
        this.branchesBusy = true;
        this.branchAlert = '';
        try {
          const result = matrix ? await this.apiGet(base) : await this.partnerApiGet('filiais');
          if (version !== this.branchVersion || !this.branchAllowed()) return;
          if (!Array.isArray(result?.rows)) throw Error('invalid_list');
          this.branchRows = result.rows;
        } catch (_) {
          if (version === this.branchVersion) {
            this.branchRows = [];
            this.branchAlert = 'Não foi possível conferir as filiais. Atualize antes de continuar.';
          }
        } finally { if (version === this.branchVersion) this.branchesBusy = false; }
      },
      branchChoose(row, decision) {
        if (this.branchesBusy || !this.branchAllowed()) return;
        if (matrix ? row.status !== 'pending' : row.status !== 'rejected') return;
        if (decision === 'approved' && (!Array.isArray(row.blockers) || row.blockers.length)) return;
        this.branchReview = { id: row.id, decision };
        this.branchReason = this.branchNotice = this.branchAlert = '';
      },
      async submitBranch() {
        if (matrix || !this.branchAllowed() || this.branchesBusy || !this.branchesOpen) return;
        const { name, address, city, phone: number } = this.branchForm;
        const data = { name: name.trim(), address: address.trim(), city: city.trim(), phone: digits(number) };
        if (data.name.length < 2 || data.address.length < 5 || !data.city || !/^[1-9][0-9](9\d{8}|[2-5]\d{7})$/.test(data.phone)) {
          this.branchAlert = 'Informe nome, endereço, cidade e telefone com DDD.'; return;
        }
        const identity = JSON.stringify(data);
        if (identity !== previous) { lastKey = crypto.randomUUID(); previous = identity; }
        await this.branchSave('filiais', { ...data, idempotency_key: lastKey },
          'Filial criada para operação local. Entre novamente para encontrá-la em Minhas unidades. O bot aguarda aprovação.');
      },
      async confirmReview(row) {
        const review = this.branchReview;
        if (!review || row.id !== review.id || !this.branchAllowed()) return;
        const id = encodeURIComponent(row.id);
        if (!matrix && row.status === 'rejected' && review.decision === 'retry') {
          return this.branchSave('filiais/' + id + '/reapresentar', {}, 'Cadastro reenviado à Matriz.');
        }
        if (!matrix || row.status !== 'pending') return;
        const reason = this.branchReason.trim();
        if (review.decision === 'approved') {
          if (!Array.isArray(row.blockers) || row.blockers.length) return;
        } else if (review.decision !== 'rejected' || reason.length < 3 || reason.length > 300) {
          this.branchAlert = 'Explique em 3 a 300 caracteres o que a loja deve revisar.'; return;
        }
        await this.branchSave(base + '/' + id + '/review', { decision: review.decision, ...(reason && { reason }) },
          review.decision === 'approved' ? 'Entrada na Rede aprovada.' : 'Solicitação devolvida à loja para revisão.');
      },
      async branchSave(path, body, success) {
        if (!this.branchesOpen || !this.branchAllowed() || this.branchesBusy) return;
        if (matrix ? !path.startsWith(base + '/') : !/^filiais(?:\/|$)/.test(path)) return;
        const version = ++this.branchVersion;
        this.branchAlert = this.branchNotice = '';
        this.branchesBusy = true;
        try {
          const response = matrix ? await this.apiPost(path, body) : await this.partnerApiWrite(path, 'POST', body);
          if (version !== this.branchVersion || !this.branchAllowed()) return;
          if (!response?.row?.id) throw Error('unconfirmed');
          if (path === 'filiais') { this.branchForm = empty(); previous = lastKey = ''; }
          this.branchReview = null;
          this.branchReason = '';
          this.branchNotice = success;
          this.branchesBusy = false;
          this.$refs.branchDialog.scrollTop = 0;
          await this.branchesLoad();
        } catch (error) {
          if (version !== this.branchVersion) return;
          const blockers = error.payload?.blockers;
          this.branchAlert = Array.isArray(blockers) && blockers.length ? blockers.join(' · ')
            : error.status === 400 ? 'Confira os dados da filial e o município atendido.'
            : error.status === 409 ? 'Cadastro ou situação mudou. Atualize e confira a filial.'
            : 'Operação sem confirmação. Atualize a lista antes de repetir.';
          this.$refs.branchDialog.scrollTop = 0;
        } finally { if (version === this.branchVersion) this.branchesBusy = false; }
      },
    };
  };
}());
