// Cadastro da própria unidade. A consulta/edição não usa o CRM administrativo.
window.partnerStoreCustomers = function () {
  const fields = window.CustomerFields;
  const addressKeys = ['address_street', 'address_number', 'address_neighborhood', 'address_city'];
  const clean = value => String(value ?? '').trim();
  const blank = () => ({ name: '', phone: '', address_street: '', address_number: '',
    address_neighborhood: '', address_city: '' });
  const address = row => [[row.address_street, row.address_number].map(clean).filter(Boolean).join(', '),
    clean(row.address_neighborhood), clean(row.address_city)].filter(Boolean).join(' - ');
  let office, original, request = 0, idempotency = '';
  const valid = app => office && app.adminAuthenticated && office === app.panelWorkplace
    && office.slug === app.panelPartnerSlug && app.panelPageEnabled('clientes-loja');
  async function find(app, term) {
    const data = term ? await (await app.partnerApiFetch('clientes/buscar', {
      customerQuery: term, cache: 'no-store',
    })).json() : await app.partnerApiGet('clientes');
    if (!Array.isArray(data?.rows)) throw Error('invalid_response');
    return data.rows;
  }
  return {
    customers: [], customerQuery: '', lastQuery: '', customerLoading: false,
    customerError: '', customerNotice: '', customerSaving: false, customerEditor: false,
    customerDraft: blank(), customerId: '', customerFormError: '',
    init() { office = this.panelWorkplace; return this.loadCustomers(); },
    destroy() {
      request++;
      this.closeEditor();
      office = null;
      this.customers = [];
    },
    addressLine(row) { return address(row) || row.address || ''; },
    async loadCustomers(query = this.customerQuery) {
      if (!valid(this)) return;
      const seq = ++request;
      const term = clean(query);
      this.customerLoading = true;
      this.customerError = '';
      this.customers = [];
      try {
        const rows = await find(this, term);
        if (seq !== request || !valid(this)) return;
        this.customers = rows;
        this.lastQuery = term;
        this.$nextTick(() => lucide.createIcons());
      } catch {
        if (seq === request && valid(this)) this.customerError = 'Não foi possível carregar os clientes desta unidade.';
      } finally {
        if (seq === request) this.customerLoading = false;
      }
    },
    saleForCustomer(row) {
      if (!valid(this) || !this.hasPanelModule('vendas') || !row?.id
        || !this.customers.includes(row) || this.customerSaving || this.customerEditor) return;
      this.currentPage = 'vendas';
      if (this.partnerVendas.form.open || this.partnerVendas.form.saving) return;
      void this.partnerVendasNew();
      const form = this.partnerVendas.form;
      if (!form.open) return; // a recuperação de venda anterior tem prioridade
      form.customer_name = row.name || '';
      form.customer_phone = row.phone ? fields.phone(row.phone) : '';
      form.delivery_address = this.addressLine(row);
      form.customerLink = { slug: office.slug, id: row.id, name: form.customer_name, phone: form.customer_phone };
    },
    editStoreCustomer(row = null) {
      if (!valid(this) || this.customerSaving || this.customerEditor || (row && !this.customers.includes(row))) return;
      original = row;
      idempotency = row ? '' : crypto.randomUUID();
      this.customerId = row?.id || '';
      const draft = blank();
      for (const key of Object.keys(draft)) draft[key] = clean(row?.[key]);
      if (draft.phone) draft.phone = fields.phone(draft.phone);
      this.customerDraft = draft;
      this.customerFormError = this.customerNotice = '';
      this.customerEditor = office.editingCustomer = true;
      this.$nextTick(() => {
        this.$refs.customerDialog.showModal();
        this.$refs.customerName.focus();
        lucide.createIcons();
      });
    },
    closeEditor() {
      this.$refs.customerDialog?.close();
      if (office) office.editingCustomer = false;
      original = null;
      idempotency = this.customerId = '';
      this.customerDraft = blank();
      this.customerEditor = false;
      this.customerFormError = '';
    },
    async saveStoreCustomer(remove = false) {
      if (!valid(this) || !this.customerEditor || this.customerSaving) return;
      const id = this.customerId;
      if (remove && (!id || !window.confirm('Excluir o cadastro de ' + original.name
        + ' desta loja? As vendas já registradas serão preservadas.'))) return;
      const draft = this.customerDraft;
      const name = clean(draft.name);
      const raw = clean(draft.phone);
      const national = fields.nationalPhone(raw);
      const phone = national ? '+55' + national : raw || null;
      const changed = addressKeys.some(key => clean(draft[key]) !== clean(original?.[key]));
      const line = changed ? address(draft) : original?.address;
      this.customerFormError = '';
      if (!remove && !name) return this.customerFormError = 'Informe o nome do cliente.';
      if (!remove && raw && !national && raw !== original?.phone) {
        return this.customerFormError = 'Confira o DDD e o número de telefone.';
      }
      if (!remove && line?.length > 500) return this.customerFormError = 'Resuma o endereço em até 500 caracteres.';
      const payload = {
        name, phone, address: line || null, ...Object.fromEntries(addressKeys.map(key => [key, clean(draft[key]) || null])),
        // PUT substitui a ficha toda. Preserva documentos já vinculados sem exibi-los.
        ...(id ? { cpf: original.cpf || null } : { idempotency_key: idempotency }),
      };
      this.customerSaving = true;
      try {
        // O POST também atualiza por telefone. Evita substituir uma ficha sem intenção.
        if (!remove && !id && phone) {
          const existing = await find(this, phone);
          if (!valid(this)) return;
          if (existing.some(row => row.phone === phone)) {
            this.customerFormError = 'Já existe um cadastro com este telefone. Busque o número e edite a ficha.';
            return;
          }
        }
        await this.partnerApiWrite(id ? 'clientes/' + id : 'clientes', remove ? 'DELETE' : id ? 'PUT' : 'POST',
          remove ? {} : payload);
        if (!valid(this)) return;
        this.closeEditor();
        this.customerNotice = remove ? 'Cadastro excluído.' : id ? 'Cliente atualizado.' : 'Cliente cadastrado.';
        this.customerQuery = '';
        await this.loadCustomers();
      } catch (error) {
        if (!valid(this)) return;
        this.customerFormError = ({
          customer_phone_conflict: 'Este telefone está em outro cadastro da loja.',
          customer_cpf_conflict: 'Este documento já está vinculado a outro cadastro.',
          customer_not_found: 'O cadastro não está mais disponível. Atualize a lista.',
        })[error?.code] || 'Não foi possível confirmar a alteração. Confira os dados antes de tentar novamente.';
      } finally { this.customerSaving = false; }
    },
  };
};
