import { resolvePartnerPermissions, type PartnerContext } from './auth.js';
import { withPartnerContext } from './db.js';
import { visibleStaffPayment } from './staff-payment-access.js';
import { logger } from '../shared/logger.js';

export type PartnerSummaryPeriod = 'today' | '7d' | 'month';

const PERIOD_START_SQL: Record<PartnerSummaryPeriod, string> = {
  today: `(date_trunc('day',now() AT TIME ZONE 'America/Sao_Paulo')
    AT TIME ZONE 'America/Sao_Paulo')`,
  '7d': `((date_trunc('day',now() AT TIME ZONE 'America/Sao_Paulo')-interval '6 days')
    AT TIME ZONE 'America/Sao_Paulo')`,
  month: `(date_trunc('month',now() AT TIME ZONE 'America/Sao_Paulo')
    AT TIME ZONE 'America/Sao_Paulo')`,
};

const REALIZED_ORDER = `o.status<>'cancelled' AND o.deleted_at IS NULL
  AND NOT (o.fulfillment_mode='delivery' AND o.delivery_status<>'delivered')
  AND NOT o.awaiting_pickup`;
const REALIZED_AT = `(CASE WHEN o.fulfillment_mode='delivery' THEN o.delivered_at
  ELSE COALESCE(o.retrieved_at,o.created_at) END)`;
const ORDER_EVENT_AT = `(CASE WHEN ${REALIZED_ORDER} THEN ${REALIZED_AT} ELSE o.created_at END)`;

interface PartnerSummaryDetails {
  movement_series: unknown[];
  recent_events: unknown[];
}

/**
 * Resumo simples do parceiro. Totais financeiros continuam vindo da view oficial;
 * esta leitura acrescenta somente série diária e feed operacional, sempre sob RLS.
 */
export async function getPartnerSummaryDashboard(
  ctx: PartnerContext,
  period: PartnerSummaryPeriod = 'month',
): Promise<Record<string, unknown> | null> {
  const access = await resolvePartnerPermissions(ctx);
  if (!access.resumo) return null;
  const staffPayments = ctx.role==='owner' ? 'owner' : access.comissoes_equipe ? 'commissions' : 'none';
  const purchases = access.compras || access.financeiro;
  // A projeção não herda colunas novas da view. Resultado líquido requer
  // também o financeiro, pois combinado à margem revelaria o total de despesas.
  const fields = [
    'environment,partner_unit_id,unit_id,slug,display_name,partner_id,partner_name,partner_status,unit_status',
    'sales_month,orders_month',
  ];
  if (access.estoque) fields.push('stock_items,low_stock_items');
  if (purchases) fields.push('purchases_month');
  if (access.financeiro) fields.push(
    'expenses_month,cash_in_month,cash_out_month,cash_net_month,open_receivables_total',
    'open_payables_total,net_future_position,credit_writeoff_month,credit_recovery_month');
  if (access.ver_margem) {
    fields.push('cogs_month,known_cogs_month,pending_cost_items_month,pending_cost_revenue_month,has_pending_cost_month');
    // Mesma competência e realização da 0200. Não transformar custo pendente
    // ou pedido antigo sem itens em ganho. O frete cobrado integra sales_month.
    fields.push(`CASE WHEN NOT has_pending_cost_month AND NOT EXISTS (
      SELECT FROM commerce.partner_orders o
       WHERE o.environment=$1 AND o.unit_id=$2 AND ${REALIZED_ORDER} AND ${REALIZED_AT}>=${PERIOD_START_SQL.month}
         AND NOT EXISTS (SELECT FROM commerce.partner_order_items i
           WHERE i.environment=o.environment AND i.order_id=o.id)
    ) THEN round(sales_month-known_cogs_month,2) END AS gross_result_month`);
    if (access.financeiro) fields.push('confirmed_result_month,result_competencia_month,estimated_result_month');
  }
  return withPartnerContext(ctx.partnerUnitId, async (client) => {
    const baseResult = await client.query<Record<string, unknown>>(
      `SELECT ${fields.join(',')} FROM network.partner_unit_summary
        WHERE environment=$1 AND unit_id=$2`,
      [ctx.environment, ctx.unitId],
    );
    const base = baseResult.rows[0];
    if (!base) return null;

    let satisfaction_avg: number | null = null;
    let satisfaction_count = 0;
    try {
      const satisfaction = await client.query<{ avg: string | null; n: string }>(
        `SELECT round(avg(rating)::numeric,1) avg,count(id)::text n
           FROM commerce.satisfaction_surveys
          WHERE environment=$1 AND unit_id=$2 AND status='answered'`,
        [ctx.environment, ctx.unitId],
      );
      satisfaction_avg = satisfaction.rows[0]?.avg == null
        ? null : Number(satisfaction.rows[0].avg);
      satisfaction_count = Number(satisfaction.rows[0]?.n ?? 0);
    } catch (error) {
      logger.warn({ err: error, unit_id: ctx.unitId },
        'resumo: satisfacao indisponivel; mantendo painel operacional');
    }

    const periodStartSql = PERIOD_START_SQL[period];
    const details = await client.query<PartnerSummaryDetails>(
      `WITH day_ref AS (
         SELECT generate_series(
           date_trunc('day',${periodStartSql} AT TIME ZONE 'America/Sao_Paulo'),
           date_trunc('day',now() AT TIME ZONE 'America/Sao_Paulo'),interval '1 day'
         )::date AS metric_day
       ), daily AS (
         SELECT d.metric_day,
           COALESCE(sum(o.total_amount),0)::numeric total,
           count(o.id)::int orders
         FROM day_ref d
         LEFT JOIN commerce.partner_orders o
           ON o.environment=$1 AND o.unit_id=$2 AND ${REALIZED_ORDER}
          AND ${REALIZED_AT}>=d.metric_day::timestamp AT TIME ZONE 'America/Sao_Paulo'
          AND ${REALIZED_AT}<(d.metric_day+1)::timestamp AT TIME ZONE 'America/Sao_Paulo'
         GROUP BY d.metric_day
       ), recent AS (
         SELECT * FROM (
           SELECT CASE
                    WHEN o.awaiting_pickup THEN 'pickup'
                    WHEN o.fulfillment_mode='delivery' AND o.delivery_status<>'delivered' THEN 'delivery'
                    ELSE 'sale'
                  END kind,
                  ${ORDER_EVENT_AT} event_at,
                  CASE WHEN $4 THEN COALESCE(o.customer_name,'Cliente') ELSE 'Cliente' END description,
                  left(o.id::text,8) reference,
                  CASE WHEN ${REALIZED_ORDER} THEN o.total_amount ELSE NULL END amount
             FROM commerce.partner_orders o
            WHERE o.environment=$1 AND o.unit_id=$2 AND o.status<>'cancelled'
              AND o.deleted_at IS NULL AND ${ORDER_EVENT_AT}>=${periodStartSql}
           UNION ALL
           SELECT 'purchase',p.purchased_at,COALESCE(p.supplier_name,'Fornecedor'),
                  left(p.id::text,8),-p.total_amount
             FROM commerce.partner_purchases p
            WHERE $5 AND p.environment=$1 AND p.unit_id=$2 AND p.deleted_at IS NULL
              AND p.purchased_at>=${periodStartSql}
           UNION ALL
           SELECT 'expense',e.expense_date::timestamp AT TIME ZONE 'America/Sao_Paulo',
                  e.description,left(e.id::text,8),-e.amount
             FROM finance.partner_expenses e
            WHERE $6 AND e.environment=$1 AND e.unit_id=$2 AND e.deleted_at IS NULL
              AND ${visibleStaffPayment('e.source_payable_id', '$3')}
              AND e.expense_date>=(${periodStartSql} AT TIME ZONE 'America/Sao_Paulo')::date
         ) events ORDER BY event_at DESC LIMIT 8
       )
       SELECT
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
           'day',metric_day,'total',total,'orders',orders) ORDER BY metric_day) FROM daily),'[]') movement_series,
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
           'kind',kind,'event_at',event_at,'description',description,
           'reference',reference,'amount',amount) ORDER BY event_at DESC) FROM recent),'[]') recent_events`,
      [ctx.environment, ctx.unitId, staffPayments, access.clientes, purchases, access.financeiro],
    );
    const detail = details.rows[0] ?? { movement_series: [], recent_events: [] };
    return {
      ...base,
      satisfaction_avg,
      satisfaction_count,
      movement_period: period,
      movement_series: detail.movement_series,
      recent_events: detail.recent_events,
    };
  });
}
