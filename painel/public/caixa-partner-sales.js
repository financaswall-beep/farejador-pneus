(function () {
  'use strict';
  const C = window.Caixa;
  const U = C.partnerUI;
  const panel = C.elements.salesPanel;
  const parent = panel.parentNode;
  const next = panel.nextSibling;
  const weekNav = C.elements.weeklyPrev.parentNode;
  const weekParent = weekNav.parentNode;
  const weekNext = weekNav.nextSibling;
  let page = null;
  let movedMetrics = [];
  let reports = [];
  let controller = null;
  const monthly = [
    { key: 'faturamento', label: 'Faturamento da loja', resource: 'faturamento', field: 'sales_month' },
    { key: 'comissoes_equipe', label: 'Comissões da equipe', resource: 'comissao/equipe', field: 'total_commission' },
  ];

  function permitted(report) {
    return C.isPartner() && (C.stored(C.keys.role) === 'funcionario' || C.canModule('partnerOwner')) && C.canModule(report.key);
  }

  function monthlySection() {
    const section = U.node('section', null, 'ps-sales-month');
    section.appendChild(U.node('h4', 'Loja · mês atual'));
    reports = monthly.filter(permitted).map(report => {
      const row = U.node('div', null, 'ps-sales-report');
      const value = U.node('strong', 'Consultando…');
      value.setAttribute('aria-live', 'polite');
      row.append(U.node('span', report.label), value);
      const extra = U.node('div');
      section.append(row, extra);
      return { ...report, value, extra };
    });
    if (C.partnerUnits?.allowed() && !C.canModule('partnerOwner')) {
      section.appendChild(U.button('Todas as unidades', () => C.partnerHome.open('partner-units'), 'secondary'));
    }
    return section;
  }

  function teamRows(rows) {
    const list = U.node('details');
    list.appendChild(U.node('summary', 'Ver por funcionário'));
    for (const item of rows) {
      const row = U.node('div', null, 'ps-sales-report');
      const amount = Number.isFinite(item.commission_amount) ? C.currency.format(item.commission_amount) : '—';
      row.append(U.node('span', item.label || item.username || 'Colaborador'), U.node('strong', amount));
      list.appendChild(row);
    }
    return list;
  }

  async function loadReport(report, signal) {
    if (!permitted(report) || signal.aborted) return;
    const session = C.sessionFingerprint();
    const current = () => !signal.aborted && session === C.sessionFingerprint() && permitted(report);
    report.extra.replaceChildren();
    report.value.textContent = 'Consultando…';
    try {
      const data = await C.partnerData.api(report.resource, { signal, cache: 'no-store' });
      if (!current()) return;
      if (!Number.isFinite(data[report.field])) throw new Error('invalid_amount');
      report.value.textContent = C.currency.format(data[report.field]);
      if (report.key === 'comissoes_equipe' && data.rows?.length) report.extra.appendChild(teamRows(data.rows));
    } catch {
      if (!current()) return;
      report.value.textContent = 'Indisponível';
      report.extra.appendChild(U.button('Tentar novamente', () => loadReport(report, signal), 'secondary'));
    }
  }
  function moveMetrics() {
    const e = C.elements;
    movedMetrics = [e.weeklySalesCount, e.weeklyCommission].map(value => {
      const block = value.parentNode.parentNode;
      const slot = { block, parent: block.parentNode, next: block.nextSibling };
      e.weeklyTotal.parentNode.appendChild(block);
      return slot;
    });
  }

  // Move a tela existente, com seus controles e listeners, para o casco do parceiro.
  // Ao sair, devolve o mesmo elemento à posição original usada pela Matriz.
  function render() {
    if (!C.isPartner() || !C.canModule('partnerSales')) return;
    const personal = C.canModule('minhas_vendas');
    if (!page) {
      page = U.section(personal ? 'Minhas vendas' : 'Vendas');
      page.classList.add('ps-sales');
      if (personal) {
        page.children[0].append(U.node('p', 'Somente suas vendas'), weekNav);
        moveMetrics();
        page.appendChild(panel);
      }
      if (monthly.some(permitted)) page.insertBefore(monthlySection(), personal ? page.children[0] : null);
      U.mount(page, 'sales');
      U.root.scrollTop = 0;
    }
    if (personal) panel.classList.remove('hidden');
  }
  function load() {
    if (!C.isPartner() || !C.canModule('partnerSales')) return;
    controller?.abort();
    controller = new AbortController();
    const requests = reports.map(report => loadReport(report, controller.signal));
    if (C.canModule('minhas_vendas')) requests.push(C.loadSales());
    return Promise.all(requests);
  }
  function leave() {
    if (!page) return;
    controller?.abort();
    controller = null;
    reports = [];
    if (movedMetrics.length) {
      weekParent.insertBefore(weekNav, weekNext);
      parent.insertBefore(panel, next);
      panel.classList.add('hidden');
    }
    for (const { block, parent, next } of movedMetrics.reverse()) parent.insertBefore(block, next);
    movedMetrics = [];
    page = null;
    C.closeReceipt();
  }
  C.partnerSales = { render, load, leave };
}());
