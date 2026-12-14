(function () {
  'use strict';
  const C = window.Caixa;
  const U = C.partnerUI;
  const icons = {
    vendas: 'M7 9V3h10v6M5 9h14l3 9v3H2v-3ZM8 12h.1m3.9 0h.1m3.9 0h.1M7 15h.1m3.9 0h.1m3.9 0h.1M9 18h6M10 6h4',
    atribuir_vendas: 'M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM2 21v-2a7 7 0 0 1 14 0v2ZM16 10h6m-3-3 3 3-3 3',
    negociar_preco: 'M3 3h9l9 9-9 9-9-9ZM8 7h.01',
    cancelar_vendas: 'M4 3h16v18l-4-2-4 2-4-2-4 2ZM9 8l6 6m0-6-6 6',
    ver_margem: 'M3 3v18h18M7 16l5-6 4 3 5-8M15 5h6v6',
    minhas_vendas: 'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21ZM8.5 7h7m-7 4h7m-7 4H12',
    faturamento: 'M4 21v-6h2v6ZM11 21V9h2v12ZM18 21V3h2v18Z',
    comissoes_equipe: 'M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM2 21v-2a7 7 0 0 1 14 0v2ZM16 3a4 4 0 0 1 0 8m2 2c3 1 4 3 4 6v2h-3',
  };
  const counter = [
    ['vendas', 'Registrar vendas'],
    ['atribuir_vendas', 'Atribuir vendas'],
    ['negociar_preco', 'Negociar preço', 'Editar valores e aplicar descontos'],
    ['cancelar_vendas', 'Cancelar vendas', 'Vendas concluídas da unidade'],
  ];
  const reports = [
    ['minhas_vendas', 'Próprias vendas', 'Ver suas vendas e comissões'],
    ['faturamento', 'Faturamento da loja', 'Ver vendas e total da unidade'],
    ['comissoes_equipe', 'Comissões da equipe', 'Ver comissões de outros vendedores'],
    ['ver_margem', 'Custos e margem', 'Requer Resumo e Faturamento da loja'],
  ];
  const extras = [
    ['estoque', 'Meus pneus'], ['retiradas', 'Retiradas'], ['entregas', 'Entregas'],
    ['financeiro', 'Financeiro'], ['pedidos', 'Consulta de pedidos'], ['clientes', 'Clientes'],
    ['batepapo', 'Avisos'], ['resumo', 'Resumo da loja', 'Requer Faturamento da loja'],
    ['compras', 'Compras'], ['colaboradores', 'Consulta da equipe'], ['catalogo', 'Catálogo'],
  ];
  async function loadAvatar(row, avatar) {
    const session = C.sessionFingerprint();
    try {
      const url = C.operationPath('funcionarios/' + encodeURIComponent(row.id) + '/foto');
      const response = await C.authenticatedFetch(url, { cache: 'no-store' });
      if (!response.ok || response.status === 204) return;
      const photo = await response.blob();
      if (session !== C.sessionFingerprint() || !avatar.isConnected || photo.type !== 'image/webp' || !photo.size) return;
      const image = U.node('img'); image.alt = '';
      const src = URL.createObjectURL(photo);
      image.addEventListener('load', () => URL.revokeObjectURL(src), { once: true });
      image.addEventListener('error', () => { URL.revokeObjectURL(src); image.remove(); }, { once: true });
      image.src = src;
      avatar.appendChild(image);
    } catch (_) { /* Se a imagem não estiver disponível, mantemos as iniciais. */ }
  }
  function person(row) {
    const name = row.label || row.username || 'Funcionário';
    const card = C.partnerStore.plate();
    card.classList.add('ps-access-person');
    const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
    const avatar = U.node('span', initials, 'ps-team-avatar');
    void loadAvatar(row, avatar);
    const copy = U.node('div');
    const role = ({ vendedor: 'Vendedor', estoque: 'Estoque', entregador: 'Entregador', gerente: 'Gerente' })[row.job_role];
    copy.append(U.node('strong', name), U.node('span', role || 'Colaborador'));
    const status = U.node('span', 'Ativo', 'ps-team-status'); status.dataset.active = 'true';
    card.append(avatar, copy, status);
    return card;
  }
  function option([key, title, hint], fields, permissions) {
    const label = U.node('label', null, 'ps-access-row');
    const copy = U.node('span', null, 'ps-access-copy');
    copy.appendChild(U.node('strong', title));
    if (hint) copy.appendChild(U.node('small', hint));
    const input = U.node('input'); input.type = 'checkbox'; input.name = key;
    input.setAttribute('aria-label', title);
    input.checked = key === 'minhas_vendas' && permissions[key] == null
      ? permissions.vendas === true : permissions[key] === true;
    input.setAttribute('role', 'switch');
    fields[key] = input;
    if (icons[key]) label.appendChild(C.createSvg([{ d: icons[key] }]));
    label.append(copy, input);
    return label;
  }
  function editor(row, data, save) {
    const fields = {};
    const form = U.node('form', null, 'ps-access-form');
    const content = U.node('div', null, 'ps-access-scroll');
    form.appendChild(content);
    content.appendChild(person(row));
    const initialRole = row.job_role || 'colaborador';
    const role = U.node('select');
    role.setAttribute('aria-label', 'Função nesta unidade');
    for (const [value, label] of Object.entries({
      vendedor: 'Vendedor', gerente: 'Gerente', estoque: 'Estoque', entregador: 'Entregador', colaborador: 'Colaborador',
    })) {
      const item = U.node('option', label); item.value = value; role.appendChild(item);
    }
    role.value = initialRole;
    const panel = C.partnerStore.plate();
    panel.classList.add('ps-access-role');
    const label = U.node('label', 'Função nesta unidade'); label.appendChild(role);
    const preset = C.partnerStore.action('Aplicar modelo de gerente', () => {
      role.value = 'gerente';
      const enabled = ['vendas', 'atribuir_vendas', 'minhas_vendas', 'faturamento', 'comissoes_equipe',
        'resumo', 'estoque', 'pedidos', 'clientes', 'entregas', 'retiradas', 'compras', 'colaboradores', 'catalogo'];
      Object.entries(fields).forEach(([key, input]) => { input.checked = enabled.includes(key); });
      syncDependencies();
    }, 'secondary');
    preset.type = 'button';
    panel.append(label, preset, U.node('p', 'Mudar a função mantém os acessos. O modelo também preenche as permissões. Confira antes de salvar.'));
    const preview = U.node('p'); preview.setAttribute('aria-live', 'polite');
    panel.appendChild(preview);
    content.appendChild(panel);
    function group(parent, choices) {
      const panel = C.partnerStore.plate();
      panel.classList.add('ps-access-options');
      choices.forEach(choice => panel.appendChild(option(choice, fields, data.permissions || {})));
      parent.appendChild(panel);
    }
    content.appendChild(U.node('h4', 'Balcão'));
    group(content, counter);
    content.appendChild(U.node('h4', 'Consultas'));
    group(content, reports);
    const more = U.node('details', null, 'ps-access-more');
    more.appendChild(U.node('summary', 'Outras permissões e conta'));
    group(more, extras);
    content.appendChild(more);
    const button = C.partnerStore.action('Salvar permissões', () => {}, 'primary', 'check');
    button.type = 'submit';
    form.appendChild(button);
    function syncDependencies() {
      for (const [child, parent] of [['atribuir_vendas', 'vendas'], ['negociar_preco', 'vendas'],
        ['cancelar_vendas', 'vendas'], ['resumo', 'faturamento'], ['ver_margem', 'resumo']]) {
        fields[child].disabled = !fields[parent].checked;
        if (fields[child].disabled) fields[child].checked = false;
      }
      const active = [...counter, ...reports, ...extras].filter(([key]) => fields[key].checked);
      preview.textContent = 'Acessos após salvar — ' + (active.map(([, name]) => name).join(', ') || 'Nenhum');
      preview.hidden = role.value !== 'gerente' && role.value === initialRole;
    }
    role.addEventListener('change', syncDependencies);
    Object.values(fields).forEach(input => input.addEventListener('change', syncDependencies));
    syncDependencies();
    form.addEventListener('submit', event => {
      event.preventDefault();
      syncDependencies();
      const permissions = Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.checked]));
      if (role.value !== initialRole) permissions.job_role = role.value;
      save(permissions);
    });
    return form;
  }
  C.partnerPermissionEditor = editor;
}());
