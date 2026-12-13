// As telas que o dono pode ligar/desligar pro funcionário (PLANO §2.3). NÃO
// existe 'config': Configurações é cadeado duro (nunca via permissão; trava no
// backend com requireOwner cru). Esta é a ALLOWLIST canônica — qualquer chave
// fora daqui é ignorada na escrita (defesa em profundidade, gate §5.2).
export const PARTNER_SCREENS = [
  'vendas', 'estoque', 'pedidos', 'clientes', 'entregas', 'retiradas', 'batepapo', 'resumo', 'financeiro',
  'compras', 'colaboradores', 'catalogo', 'minhas_vendas', 'faturamento', 'comissoes_equipe',
] as const;
export type PartnerScreen = (typeof PARTNER_SCREENS)[number];

export type PartnerPermissions = Record<PartnerScreen, boolean>;

export type PermissionRow = Partial<Record<`allow_${PartnerScreen}`, boolean | null>>;

// Os nomes vêm exclusivamente da lista fixa acima. Use o alias ptp em cada consulta.
export const PERMISSION_COLUMNS = PARTNER_SCREENS.map(key => 'ptp.allow_' + key).join(', ');

/** A mesma regra na escolha da loja e em cada requisição autenticada. */
export function permissionsForRole(role: string, row: PermissionRow = {}): PartnerPermissions {
  const permissions = {} as PartnerPermissions;
  for (const key of PARTNER_SCREENS) {
    permissions[key] = role === 'owner' || row[`allow_${key}`] === true;
  }
  // Perfil legado sem valor explícito em minhas_vendas herda o acesso a vendas.
  if (row.allow_minhas_vendas == null) permissions.minhas_vendas = permissions.vendas;
  permissions.resumo = permissions.resumo && permissions.faturamento;
  return permissions;
}
