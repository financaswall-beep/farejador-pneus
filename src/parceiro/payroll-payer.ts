import type { PoolClient } from 'pg';
import type { PartnerContext } from './auth.js';

// Um contrato compartilhado continua reservando a pagadora mesmo sem login.
// Fixos concorrentes na mesma empresa são ambíguos. Recusar a gravação, sem escolher
// uma pagadora, expor dados de outra unidade ou reescrever folhas já fechadas.
export async function checkPayrollPayer(client: PoolClient, ctx: PartnerContext, tokenId: string) {
  const identity = await client.query<{ person_id: string; partner_id: string }>(
    `SELECT t.person_id,u.partner_id FROM network.partner_access_tokens t
       JOIN network.partner_units u ON u.environment=t.environment AND u.id=t.partner_unit_id
       JOIN network.partner_people p ON p.environment=t.environment AND p.id=t.person_id
      WHERE t.environment=$1 AND t.partner_unit_id=$2 AND t.id=$3 AND t.role='funcionario'
        AND t.revoked_at IS NULL
      FOR NO KEY UPDATE OF p`,
    [ctx.environment, ctx.partnerUnitId, tokenId],
  );
  const person = identity.rows[0];
  if (!person) return; // Acessos antigos sem conta pessoal não são agrupados por nome.

  // A consulta separada, após travar a pessoa, vê a gravação concorrente que
  // acabou de confirmar em outra loja. O salário mensal é integral mesmo se a
  // pessoa sair antes de um zero agendado. Reservar a competência inteira nesse
  // caso e conferir o direito da unidade de saída, sem impedir a revogação.
  const conflict = await client.query(
    `WITH calendar AS (
       SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date AS today,
              date_trunc('month',now() AT TIME ZONE 'America/Sao_Paulo')::date AS month_start
     ), members AS (
       SELECT t.environment,t.partner_unit_id,t.id,t.revoked_at
         FROM network.partner_access_tokens t
         JOIN network.partner_units u ON u.environment=t.environment AND u.id=t.partner_unit_id
        WHERE t.environment=$1 AND t.person_id=$2 AND u.partner_id=$3 AND t.role='funcionario'
     ), versions AS (
       SELECT c.token_id,c.starts_on,c.base_salary,c.salary_frequency,
              EXISTS (SELECT 1 FROM jsonb_array_elements(c.benefits) b
                       WHERE coalesce((b->>'active')::boolean,true) AND (b->>'amount')::numeric>0) AS benefits,
              lead(c.starts_on) OVER (PARTITION BY c.token_id ORDER BY c.starts_on) AS next_start
         FROM members t
         JOIN network.partner_collaborator_compensation c
           ON c.environment=t.environment AND c.partner_unit_id=t.partner_unit_id AND c.token_id=t.id
        WHERE t.revoked_at IS NULL
     ), fixed AS (
       SELECT token_id,
              CASE WHEN salary_frequency='monthly' OR benefits THEN
                daterange(date_trunc('month',greatest(starts_on,today))::date,
                          (date_trunc('month',next_start-1)+interval '1 month')::date,'[)')
              ELSE daterange(starts_on,next_start,'[)') END AS validity
         FROM versions CROSS JOIN calendar
        WHERE (next_start IS NULL OR next_start>today) AND (base_salary>0 OR benefits)
       UNION ALL
       SELECT t.id,daterange(month_start,(month_start+interval '1 month')::date,'[)')
         FROM members t CROSS JOIN calendar
         CROSS JOIN LATERAL finance.partner_payroll_compensation_at_close(
           t.environment,t.partner_unit_id,t.id,month_start) comp
        WHERE (t.revoked_at AT TIME ZONE 'America/Sao_Paulo')::date>=month_start
          AND (comp.monthly_salary>0 OR comp.benefit_amount>0)
       UNION ALL
       SELECT c.payer_token_id,daterange(c.starts_on,c.ends_on,'[]')
         FROM network.partner_staff_contracts c CROSS JOIN calendar
        WHERE c.environment=$1 AND c.person_id=$2 AND c.partner_id=$3
          AND c.cancelled_at IS NULL AND (c.ends_on IS NULL OR c.ends_on>=month_start)
       UNION ALL
       SELECT t.id,daterange(p.competence_month,(p.competence_month+interval '1 month')::date,'[)')
         FROM members t CROSS JOIN calendar
         JOIN finance.partner_payroll_items i ON i.environment=t.environment AND i.token_id=t.id
         JOIN finance.partner_payroll_periods p ON p.environment=i.environment AND p.id=i.payroll_period_id
        WHERE p.competence_month>=month_start AND (i.base_salary>0 OR i.benefits>0)
     )
     SELECT 1 FROM fixed current_pay
       JOIN fixed other ON other.token_id<>current_pay.token_id
        AND current_pay.validity && other.validity
      WHERE current_pay.token_id=$4 LIMIT 1`,
    [ctx.environment, person.person_id, person.partner_id, tokenId],
  );
  if (conflict.rows.length) throw new Error('payroll_payer_conflict');
}
