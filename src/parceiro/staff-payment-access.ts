import { resolvePartnerPermissions, type PartnerContext } from './auth.js';

export type StaffPaymentAccess = 'owner' | 'commissions' | 'none';

export async function staffPaymentAccess(ctx: PartnerContext): Promise<StaffPaymentAccess> {
  if (ctx.role === 'owner') return 'owner';
  return (await resolvePartnerPermissions(ctx)).comissoes_equipe ? 'commissions' : 'none';
}

// $1 e $2 são sempre o ambiente e a unidade da sessão. Não classificar por nome ou
// categoria: um reembolso também pode ser employee. A chave do salário semanal
// é imutável (0175) e a role do parceiro não pode ler a tabela de períodos.
export function visibleStaffPayment(
  source: 'payable.id' | 'source_payable_id' | 'e.source_payable_id' | '$3::uuid',
  access: '$3' | '$4' | '$5' | '$7',
): string {
  return `(${access}::text='owner' OR ${source} IS NULL OR ${source} NOT IN (
    SELECT sal.id FROM finance.partner_payables sal
     WHERE sal.environment=$1 AND sal.unit_id=$2
       AND (sal.created_by='system:weekly-salary-rollover' OR sal.idempotency_key LIKE 'staff-salary-weekly:%')
    UNION ALL
    SELECT cp.payable_id FROM finance.partner_staff_commission_periods cp
     WHERE cp.environment=$1 AND cp.unit_id=$2 AND cp.payable_id IS NOT NULL
       AND (${access}::text<>'commissions' OR (
         cp.settlement_frequency='monthly' AND NOT EXISTS (
           SELECT 1 FROM finance.partner_payroll_items item
            WHERE item.environment=cp.environment AND item.commission_period_id=cp.id
              AND item.payable_id=cp.payable_id AND item.base_salary=0 AND item.benefits=0
              AND item.additions=0 AND item.deductions=0 AND item.total_due=item.commission_amount
         )
       ))
  ))`;
}
