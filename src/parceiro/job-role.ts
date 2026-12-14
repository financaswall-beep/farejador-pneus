import type { PartnerPermissions } from './permissions.js';

export const PARTNER_JOB_ROLES = ['vendedor', 'estoque', 'entregador', 'colaborador', 'gerente'] as const;
export type PartnerJobRole = typeof PARTNER_JOB_ROLES[number];

const labels: Record<PartnerJobRole, string> = {
  vendedor: 'Vendedor', estoque: 'Estoque', entregador: 'Entregador', colaborador: 'Colaborador', gerente: 'Gerente',
};

export function partnerJobLabel(role: PartnerJobRole): string {
  return labels[role] ?? 'Colaborador';
}

/** O cargo identifica a função. A gestão da unidade exige as autorizações do vínculo.
 * Preserva os gerentes cadastrados anteriormente como "colaborador". */
export function isPartnerManager(
  job: string, permissions: PartnerPermissions, canAssign: boolean,
): boolean {
  return (job === 'colaborador' || job === 'gerente') && permissions.vendas && canAssign
    && permissions.resumo && permissions.faturamento;
}
