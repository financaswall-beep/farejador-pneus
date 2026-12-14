import { resolvePartnerPermissions, type PartnerContext } from './auth.js';

// O vínculo com o fechamento identifica a comissão mesmo se a descrição mudar.
// Outras despesas da categoria employee, como reembolsos, continuam disponíveis.
export const staffCommissionPayables = `SELECT cp.payable_id
  FROM finance.partner_staff_commission_periods cp
  WHERE cp.environment=$1 AND cp.unit_id=$2 AND cp.payable_id IS NOT NULL`;

export async function canReadStaffPayments(ctx: PartnerContext): Promise<boolean> {
  return ctx.role === 'owner' || (await resolvePartnerPermissions(ctx)).comissoes_equipe;
}
