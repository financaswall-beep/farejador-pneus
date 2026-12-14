(function () {
  'use strict';
  const C = window.Caixa;
  const U = C.partnerUI;
  function proof() {
    try { return sessionStorage.getItem('farejador_unit_access'); } catch { return null; }
  }
  function allowed() {
    if (!C.isPartner() || !C.token() || !proof() || !C.canModule('faturamento') || !C.canModule('resumo')) return false;
    const operator = document.getElementById('partner-home-operator').dataset;
    if (operator.canCompareUnits === 'false') return false;
    const role = operator.operationRole;
    return (role === 'owner' && C.canModule('partnerOwner')) || (role === 'gerente' && C.stored(C.keys.role) === 'funcionario');
  }
  function request(signal) {
    if (!allowed()) throw Error('units_not_available');
    return C.partnerData.api('resumo-unidades', { signal, cache: 'no-store', headers: { 'X-Unit-Access': proof() } });
  }
  function render(data, { box, line, currency }) {
    const count = data.available_units;
    const total = data.total_units;
    if (!allowed() || data.period !== 'month' || !Array.isArray(data.rows) || data.rows.length !== total
      || !Number.isInteger(count) || data.rows.filter(row => row.available === true).length !== count) throw Error('invalid_units');
    const partial = data.partial || count !== total;
    const intro = U.node('p', 'Mês atual · Somente consulta. A unidade ativa permanece a mesma.', 'po-note');
    const grid = U.node('div', null, 'po-grid');
    function details(title, row) {
      const card = box(title);
      if (row?.available === false || !row) {
        card.appendChild(U.node('p', 'Dados indisponíveis.', 'ps-error')); return card;
      }
      card.append(line('Vendas efetivadas', currency(row.sales_month)),
        line('Nº de vendas', row.orders_month ?? 'Indisponível'));
      if (C.canModule('financeiro') && row.cash_net_month != null) {
        card.append(line('Entradas', currency(row.cash_in_month)), line('Saídas', currency(row.cash_out_month)),
          line('Movimento líquido', currency(row.cash_net_month)));
      }
      if (C.canModule('estoque') && row.stock_items != null) {
        card.append(line('Itens cadastrados', row.stock_items), line('Baixos ou zerados', row.low_stock_items ?? 'Indisponível'));
      }
      return card;
    }
    const cards = [intro];
    if (partial) {
      const warning = U.node('p', 'Resultado parcial. Dados disponíveis em ' + count + ' de ' + total + ' unidades.', 'ps-error');
      warning.setAttribute('role', 'alert'); cards.push(warning);
    }
    if (!count) cards.push(U.node('p', 'Nenhuma unidade disponível para consulta.', 'po-note'));
    else if (total === 1) cards.push(U.node('p', 'Só uma unidade autorizada nesta empresa.', 'po-note'));
    else {
      const aggregate = details(partial ? 'Total das unidades disponíveis' : 'Total das unidades autorizadas', data.totals);
      if (data.totals?.cash_net_month == null || data.totals?.stock_items == null) {
        aggregate.appendChild(U.node('p', 'Apenas os indicadores permitidos em todas as unidades disponíveis são somados.', 'po-note'));
      }
      cards.push(aggregate);
    }
    for (const row of data.rows) grid.appendChild(details(row.unit_name, row));
    return [...cards, grid];
  }
  C.partnerUnits = { allowed, request, render };
}());
