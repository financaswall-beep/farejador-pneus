(function () {
  'use strict';
  const C = window.Caixa;
  const U = C.partnerUI;
  const titles = {
    'partner-summary': 'Resumo', 'partner-management': 'Gestão',
    'partner-performance': 'Equipe e comissões', 'partner-finance': 'Financeiro',
    'partner-customers': 'Clientes', 'partner-units': 'Todas as unidades',
  };
  const handles = tab => Object.hasOwn(titles, tab);
  const open = tab => () => C.partnerHome.open(tab);
  const numeric = v => typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
  const currency = value => Number.isFinite(numeric(value)) ? C.currency.format(Number(value)) : 'Indisponível';
  const sales = n => n + (n === 1 ? ' venda' : ' vendas');
  let current;

  function leave() { current?.controller.abort(); current = null; }
  function visible(page) {
    return current === page && C.sessionFingerprint() === page.key
      && C.authorizedOperationTab(page.tab) === page.tab;
  }
  function box(title) {
    const card = U.plate('po-card');
    if (title) card.appendChild(U.node('h4', title));
    return card;
  }
  function line(label, value) {
    const row = U.node('div', null, 'po-line');
    row.append(U.node('span', label), U.node('strong', value));
    return row;
  }
  function metric(label, value, caption) {
    const group = U.node('div', null, 'po-metric');
    group.append(U.node('span', label), U.node('strong', value));
    if (caption) group.appendChild(U.node('small', caption));
    return group;
  }
  function action(label, note, path, handler) {
    const button = U.node('button', null, 'po-action');
    button.type = 'button'; button.setAttribute('aria-label', label);
    const copy = U.node('span');
    copy.append(U.node('strong', label), U.node('small', note));
    button.append(C.createSvg([{ d: path }]), copy, C.createSvg([{ d: 'm9 5 7 7-7 7' }]));
    button.addEventListener('click', handler);
    const plate = box(); plate.appendChild(button); plate.classList.add('po-link');
    return plate;
  }
  function chart(days) {
    const card = box('Vendas nos últimos 7 dias');
    const bars = U.node('div', null, 'po-bars');
    const peak = Math.max(...days.map(row => Number(row.total)), 1);
    const value = U.node('p', '', 'po-day-value');
    value.setAttribute('aria-live', 'polite');
    function select(row, day) {
      for (const bar of bars.children) bar.setAttribute('aria-pressed', String(bar === day));
      value.textContent = row.day.split('-').reverse().join('/') + ' · ' + sales(row.orders) + ' · ' + currency(row.total);
    }
    for (const row of days) {
      const day = U.node('button', null, 'po-day');
      day.type = 'button';
      const date = new Date(row.day + 'T12:00:00Z');
      const weekday = date.toLocaleDateString('pt-BR', { weekday: 'short', timeZone: 'UTC' }).replace('.', '');
      day.setAttribute('aria-label', weekday + ' ' + row.day.slice(-2) + ', ' + sales(row.orders) + ', ' + currency(row.total));
      const column = U.node('span');
      column.style.setProperty('--po-height', Math.max(0, Number(row.total)) / peak * 100 + '%');
      day.append(column, U.node('small', weekday));
      day.addEventListener('click', () => select(row, day)); bars.appendChild(day);
    }
    select(days.at(-1), bars.children[days.length - 1]);
    card.append(bars, value); return card;
  }
  function summary(row) {
    const days = row.movement_series;
    const valid = Array.isArray(days) && days.length === 7 && days.every(day =>
      /^\d{4}-\d{2}-\d{2}$/.test(day?.day) && Number.isFinite(numeric(day.total)) && Number.isInteger(day.orders));
    const card = box(); card.classList.add('po-sales');
    const today = days?.at?.(-1);
    card.append(metric('Vendas de hoje', currency(valid ? today.total : null), valid && sales(today.orders)),
      metric('Vendas do mês', currency(row.sales_month), Number.isInteger(row.orders_month) && sales(row.orders_month)));
    if (!C.canModule('financeiro')) {
      if (!valid) card.appendChild(U.node('p', 'Gráfico indisponível. Atualize o resumo.', 'ps-error'));
      return valid ? [card, chart(days)] : [card];
    }
    const cash = box('Caixa do mês');
    cash.append(line('Entradas', currency(row.cash_in_month)), line('Saídas', currency(row.cash_out_month)),
      line('Movimento líquido', currency(row.cash_net_month)));
    if (!valid) cash.appendChild(U.node('p', 'Gráfico indisponível. Atualize o resumo.', 'ps-error'));
    return valid ? [card, chart(days), cash] : [card, cash];
  }
  function finance(row) {
    const card = box('Movimentação no mês');
    card.append(line('Entradas', currency(row.cash_in_month)), line('Saídas', currency(row.cash_out_month)),
      line('Movimento líquido', currency(row.cash_net_month)));
    return [card];
  }
  function accounts(payload, receivable) {
    if (!Array.isArray(payload.rows)) throw Error('invalid_accounts');
    const openRows = payload.rows.filter(row => row.status === 'open' && numeric(row.open_amount) > 0);
    const card = box(receivable ? 'A receber' : 'A pagar');
    if (!openRows.length) card.appendChild(U.node('p', 'Nenhuma conta aberta nesta lista.'));
    for (const row of openRows) {
      const name = row.customer_name || row.counterparty_name || row.description || 'Conta';
      const date = row.due_date?.slice(0, 10).split('-').reverse().join('/') || 'Sem vencimento';
      const item = line(name, currency(row.open_amount));
      item.appendChild(U.node('small', date)); card.appendChild(item);
    }
    if (payload.rows.length >= 100) card.appendChild(U.node('p', 'Lista parcial. A consulta traz até 100 registros.'));
    return card;
  }
  function performance(data) {
    if (!Array.isArray(data.collaborators) || !data.summary) throw Error('invalid_team');
    const card = box('Vendas atribuídas no mês');
    for (const member of data.collaborators) {
      const item = line(member.name, currency(member.revenue));
      item.appendChild(U.node('small', sales(member.sales_count) + ' · Comissão de ' + currency(member.commission_amount)));
      card.appendChild(item);
    }
    if (!data.collaborators.length) card.appendChild(U.node('p', 'Sem colaboradores no período.'));
    const n = data.summary.unassigned_sales;
    if (n) card.appendChild(U.node('p', sales(n) + ' sem vendedor.', 'po-note'));
    return card;
  }
  function management(page) {
    const grid = U.node('div', null, 'po-grid');
    const item = (title, note, path, handler) => grid.appendChild(action(title, note, path, handler));
    if (C.canModule('estoque')) {
      item('Estoque e preços', 'Ver e atualizar meus pneus', 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20M12 7a5 5 0 1 0 0 10 5 5 0 1 0 0-10', open('partner-stock'));
      item('Comprar da Matriz', 'Catálogo, carrinho e pedidos', 'M2 3h3l3 13h12l2-10H6M9 20h.01M19 20h.01', open('partner-buy'));
    }
    if (C.canModule('financeiro')) item('Financeiro', 'Caixa e contas em aberto', 'M2 5h20v14H2ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM6 12h.01M18 12h.01', open('partner-finance'));
    if (C.canModule('comissoes_equipe')) item('Equipe e comissões', 'Desempenho mensal', 'M4 20h16M6 15v-3m6 3V7m6 8V3', open('partner-performance'));
    if (C.canModule('colaboradores')) item('Funcionários', 'Cadastros e acessos', 'M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM2 21v-2a7 7 0 0 1 14 0v2m3-12v6m-3-3h6', () => {
      if (!visible(page)) return;
      C.partnerHome.open('partner-profile');
      if (C.partnerHome.currentTab() === 'partner-profile') void C.partnerTeam.open();
    });
    if (C.canModule('clientes')) item('Clientes', 'Consultar compras por cliente', 'M3 4h18v16H3ZM8 9a2 2 0 1 0 .1 0M5 16q3-4 6 0m3-6h4m-4 4h4', open('partner-customers'));
    item('Minha loja', 'Horários, entregas e ajustes', 'M3 4h18l1 6H2ZM5 10v11h14V10m-9 11v-7h4v7', open('partner-profile'));
    if (C.partnerUnits?.allowed()) item('Todas as unidades', 'Consultar os totais da empresa', 'M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z', open('partner-units'));
    const store = document.getElementById('partner-home-store');
    if (C.partnerUnits?.allowed() || store.classList.contains('fj-unit-trigger')) {
      item('Minhas unidades', 'Trocar de unidade', 'M3 7h17l-4-4m5 14H4l4 4', () => store.click());
    }
    return grid;
  }
  // O app já consulta avisos e pedidos periodicamente. Mantém os controles e o gráfico no lugar.
  function notices(page) {
    if (!page.notices) return;
    const data = C.partnerData;
    const failed = data.state.errors.length || C.state.photoLoadState === 'error';
    const total = data.pendingPickups().length + data.pendingDeliveries().length + C.partnerWaiting.count()
      + (C.state.photoRequests?.length || 0);
    const rows = C.state.systemNotifications || [];
    const ready = !C.state.systemNotificationError && C.state.systemNotificationLoadState === 'ready';
    const status = !data.state.ready || C.state.photoLoadState === 'idle' ? 'Consultando pedidos…'
      : failed ? 'Pedidos incompletos' : total ? total + (total === 1 ? ' aviso em Pedidos' : ' avisos em Pedidos') : 'Pedidos em dia';
    const messages = ready ? rows.map(row => row.title) : [
      C.state.systemNotificationError ? 'Avisos indisponíveis' : 'Consultando avisos…',
    ];
    const key = JSON.stringify([status, ...messages]);
    if (key === page.lastNotices) return;
    page.lastNotices = key;
    const card = box('Acompanhar');
    card.appendChild(U.button(status, open('partner-home'), 'secondary', 'order'));
    messages.forEach(message => card.appendChild(U.node('p', message, 'po-notice')));
    page.notices.replaceChildren(card);
  }
  function refresh(page) {
    if (!visible(page)) return;
    render(page.tab, true);
    void C.partnerHome.refresh(); void C.loadSystemNotifications?.();
  }
  async function load(page, host, path, build) {
    const request = page.controller;
    host.replaceChildren(U.node('p', 'Consultando…', 'po-note'));
    try {
      const data = await (typeof path === 'function' ? path(request.signal)
        : C.partnerData.api(path, { signal: request.signal, cache: 'no-store' }));
      if (!visible(page) || request.signal.aborted) return;
      const content = build(data);
      host.replaceChildren(...(Array.isArray(content) ? content : [content]));
    } catch {
      if (!visible(page) || request.signal.aborted) return;
      const source = ({ 'contas-a-receber': 'Contas a receber', 'contas-a-pagar': 'Contas a pagar' })[path] || titles[page.tab];
      const message = U.node('p', source + ' · Dados indisponíveis.', 'ps-error');
      message.setAttribute('role', 'alert');
      host.replaceChildren(message, U.button('Tentar novamente', () => {
        if (visible(page)) void load(page, host, path, build);
      }, 'secondary'));
    }
  }
  function customers(page) {
    const form = U.node('form', null, 'po-search');
    const field = U.node('input'); field.type = 'search';
    field.placeholder = 'Nome ou telefone'; field.setAttribute('aria-label', 'Nome ou telefone');
    field.maxLength = 120; field.required = true; field.autocomplete = 'off';
    const results = U.node('div');
    const search = U.node('button', 'Buscar', 'ps-button ps-button--primary'); search.type = 'submit';
    form.append(field, search); page.el.append(form, results);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const value = field.value.trim();
      if (!value || !visible(page)) return;
      page.controller.abort(); page.controller = new AbortController();
      void load(page, results, 'clientes/buscar?q=' + encodeURIComponent(value), data => {
        if (!Array.isArray(data.rows)) throw Error('invalid_customers');
        const card = box(data.rows.length ? 'Resultados' : 'Nenhum cliente encontrado');
        for (const customer of data.rows) {
          const item = line(customer.name, currency(customer.total_spent));
          item.appendChild(U.node('small', sales(customer.purchases) + (customer.phone ? ' · ' + customer.phone : '')));
          card.appendChild(item);
        }
        if (data.rows.length === 30) card.appendChild(U.node('p', 'Até 30 clientes. Refine a busca para localizar outros.'));
        return card;
      });
    });
  }
  function render(tab, force) {
    if (!handles(tab)) return;
    if (C.authorizedOperationTab(tab) !== tab) {
      leave(); U.message('Acesso indisponível', 'Volte para Pedidos e confira sua unidade.'); return;
    }
    if (current?.tab === tab && visible(current) && !force) { notices(current); return; }
    leave();
    const main = ['partner-summary', 'partner-management'].includes(tab);
    const el = U.section(titles[tab], main ? null : open(C.canModule('partnerOwner') ? 'partner-management' : 'partner-sales'));
    const page = current = { tab, key: C.sessionFingerprint(), el, controller: new AbortController() };
    el.classList.add('po-page');
    U.mount(el, 'owner'); U.root.scrollTop = 0;
    if (tab === 'partner-customers') return customers(page);
    if (tab === 'partner-management') el.appendChild(management(page));
    else {
      const refreshButton = U.button('Atualizar', () => refresh(page), 'secondary');
      el.children[0].appendChild(refreshButton);
      if (tab === 'partner-units') {
        const host = U.node('div', null, 'po-page'); el.appendChild(host);
        void load(page, host, C.partnerUnits.request, data => C.partnerUnits.render(data, { box, line, currency })); return;
      }
      if (tab === 'partner-performance') {
        const host = U.node('div'); el.appendChild(host);
        void load(page, host, 'equipe/desempenho?range=month', performance); return;
      }
      const overview = tab === 'partner-summary';
      const grid = U.node('div', null, 'po-grid');
      const totals = U.node('div', null, 'po-totals');
      grid.appendChild(totals); el.appendChild(grid);
      void load(page, totals, 'resumo?period=7d', data => {
        const row = data.rows?.[0];
        if (!row || row.slug !== C.slug()) throw Error('invalid_unit');
        return overview ? summary(row) : finance(row);
      });
      if (!overview) {
        for (const receivable of [false, true]) {
          const host = U.node('div'); grid.appendChild(host);
          void load(page, host, receivable ? 'contas-a-receber' : 'contas-a-pagar', data => accounts(data, receivable));
        }
        return;
      }
    }
    page.notices = U.node('div'); el.appendChild(page.notices); notices(page);
    if (tab === 'partner-summary' && C.canModule('comissoes_equipe')) {
      el.appendChild(action('Desempenho da equipe', 'Vendas e comissões do mês', 'M4 20h16M6 15v-3m6 3V7m6 8V3', open('partner-performance')));
    }
  }
  C.partnerOwner = { handles, render, leave };
}());
