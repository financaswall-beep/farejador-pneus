// As telas que o dono pode ligar/desligar pro funcionário (PLANO §2.3). NÃO
// existe 'config': Configurações é cadeado duro (nunca via permissão; trava no
// backend com requireOwner cru). Esta é a ALLOWLIST canônica — qualquer chave
// fora daqui é ignorada na escrita (defesa em profundidade, gate §5.2).
export const PARTNER_SCREENS = [
  'vendas', 'estoque', 'pedidos', 'clientes', 'entregas', 'retiradas', 'batepapo', 'resumo', 'financeiro',
  'compras', 'colaboradores', 'catalogo', 'minhas_vendas', 'faturamento', 'comissoes_equipe',
] as const;
export type PartnerScreen = (typeof PARTNER_SCREENS)[number];

// Uma ação nunca abre uma tela por si só. O dono também deve autorizar a tela.
export const PARTNER_ACTIONS = ['negociar_preco','cancelar_vendas','ver_margem'] as const;
export type PartnerAction = (typeof PARTNER_ACTIONS)[number];
export type PartnerActions = Record<PartnerAction, boolean>;
export type PartnerPermissions = Record<PartnerScreen, boolean> & Partial<PartnerActions>;

export type PermissionRow = Partial<Record<`allow_${PartnerScreen | PartnerAction}`, boolean | null>>;

// Os nomes vêm exclusivamente da lista fixa acima. Use o alias ptp em cada consulta.
export const PERMISSION_COLUMNS = [...PARTNER_SCREENS,...PARTNER_ACTIONS].map(key => 'ptp.allow_' + key).join(', ');

/** A mesma regra na escolha da loja e em cada requisição autenticada. */
export function permissionsForRole(role: string, row: PermissionRow = {}): PartnerPermissions & PartnerActions {
  const permissions = {} as PartnerPermissions;
  for (const key of PARTNER_SCREENS) {
    permissions[key] = role === 'owner' || row[`allow_${key}`] === true;
  }
  // Perfil legado sem valor explícito em minhas_vendas herda o acesso a vendas.
  if (row.allow_minhas_vendas == null) permissions.minhas_vendas = permissions.vendas;
  permissions.resumo = permissions.resumo && permissions.faturamento;
  return {
    ...permissions,
    negociar_preco: role==='owner' || (permissions.vendas && row.allow_negociar_preco===true),
    cancelar_vendas: role==='owner' || (permissions.vendas && row.allow_cancelar_vendas===true),
    ver_margem: role==='owner' || (permissions.resumo && row.allow_ver_margem===true),
  };
}
