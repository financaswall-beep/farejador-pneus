import type { PoolClient } from 'pg';
import { logger } from '../shared/logger.js';
import type { PartnerContext } from './auth.js';
import { withPartnerContext } from './db.js';
import { PERMISSION_COLUMNS, permissionsForRole, type PermissionRow } from './permissions.js';

export interface ManagedUnit {
  id: string;
  unitId: string;
  name: string;
  finance: boolean;
  stock: boolean;
}

type Grant = PermissionRow & {
  token_id: string; partner_unit_id: string; unit_id: string; unit_name: string;
  role: string; job_role: string; allow_atribuir_vendas: boolean;
};

/** O seletor cobre várias empresas. Aqui só entram lojas gerenciadas da empresa ativa. */
export async function managedUnits(
  db: Pick<PoolClient, 'query'>,
  ctx: PartnerContext,
  access: { personId: string; tokenIds: string[] },
): Promise<ManagedUnit[]> {
  const { rows } = await db.query<Grant>(
    `SELECT pat.id token_id, pu.id partner_unit_id, pu.unit_id,
            coalesce(pu.display_name, u.name) unit_name, pat.role, pat.job_role,
            ptp.allow_atribuir_vendas, ${PERMISSION_COLUMNS}
       FROM network.partner_access_tokens pat
       JOIN network.partner_units pu ON pu.environment=pat.environment AND pu.id=pat.partner_unit_id
       JOIN network.partners p ON p.environment=pu.environment AND p.id=pu.partner_id
       JOIN core.units u ON u.environment=pu.environment AND u.id=pu.unit_id
       LEFT JOIN network.partner_token_permissions ptp
         ON ptp.environment=pat.environment AND ptp.token_id=pat.id AND ptp.partner_unit_id=pu.id
      WHERE pat.environment=$1 AND pu.partner_id=$2 AND pat.person_id=$3 AND pat.id=ANY($4::uuid[])
        AND pat.revoked_at IS NULL AND pat.access_suspended_at IS NULL
        AND pu.status='active' AND p.status='active' AND u.is_active
        AND pu.deleted_at IS NULL AND p.deleted_at IS NULL
      ORDER BY unit_name, pu.id, pat.id`,
    [ctx.environment, ctx.partnerId, access.personId, access.tokenIds],
  );
  const origin = rows.find(row => row.token_id === ctx.tokenId && row.partner_unit_id === ctx.partnerUnitId
    && row.unit_id === ctx.unitId && row.role === ctx.role);
  if (!origin) return [];

  // Mesma regra de gerente de /me. Um vendedor em outra unidade mantém sua visão pessoal.
  const managed = rows.flatMap(row => {
    const permissions = permissionsForRole(row.role, row);
    const manager = row.role === 'funcionario' && row.job_role === 'colaborador'
      && permissions.vendas && row.allow_atribuir_vendas && permissions.resumo && permissions.faturamento;
    return row.role === 'owner' || manager ? [{ row, permissions }] : [];
  });
  const current = managed.find(item => item.row === origin);
  if (!current) return [];
  const seen = new Set<string>();
  return managed.flatMap(({ row, permissions }) => {
    if (seen.has(row.unit_id)) return [];
    seen.add(row.unit_id);
    return [{
      id: row.partner_unit_id, unitId: row.unit_id, name: row.unit_name,
      finance: current.permissions.financeiro && permissions.financeiro,
      stock: current.permissions.estoque && permissions.estoque,
    }];
  });
}

const metrics = [
  'sales_month', 'orders_month', 'cash_in_month', 'cash_out_month', 'cash_net_month',
  'stock_items', 'low_stock_items',
] as const;
type Metric = typeof metrics[number];
type Values = Record<Metric, number | null>;
type UnitResult = Values & { unit_name: string; available: boolean };

function values(value: (key: Metric) => number | null): Values {
  return Object.fromEntries(metrics.map(key => [key, value(key)])) as Values;
}

async function readUnit(environment: PartnerContext['environment'], unit: ManagedUnit): Promise<UnitResult> {
  // A mesma view do Resumo calcula efetivação, recebimentos e itens críticos.
  // Não trazer detalhes de pessoas, compras, salários, custos ou margens.
  const result = await withPartnerContext(unit.id, async client => {
    await client.query("SET LOCAL statement_timeout='5s'");
    return client.query<Record<Metric, string | number | null>>(
      `SELECT sales_month, orders_month,
              CASE WHEN $4 THEN cash_in_month END cash_in_month,
              CASE WHEN $4 THEN cash_out_month END cash_out_month,
              CASE WHEN $4 THEN cash_net_month END cash_net_month,
              CASE WHEN $5 THEN stock_items END stock_items,
              CASE WHEN $5 THEN low_stock_items END low_stock_items
         FROM network.partner_unit_summary
        WHERE environment=$1 AND partner_unit_id=$2 AND unit_id=$3`,
      [environment, unit.id, unit.unitId, unit.finance, unit.stock],
    );
  });
  const data = result.rows[0];
  if (!data) throw new Error('partner_unit_summary_missing');
  const amounts = values(key => {
    if (!unit.finance && key.startsWith('cash_')) return null;
    if (!unit.stock && (key === 'stock_items' || key === 'low_stock_items')) return null;
    const value = data[key];
    if (value == null || !Number.isFinite(Number(value))) throw new Error('partner_unit_summary_incomplete');
    return Number(value);
  });
  return { unit_name: unit.name, available: true, ...amounts };
}

export async function summarizeUnits(environment: PartnerContext['environment'], units: ManagedUnit[]) {
  const rows: UnitResult[] = [];
  // Limita a concorrência para não ocupar o pool do parceiro com uma única consulta.
  for (let start = 0; start < units.length; start += 3) {
    const batch = await Promise.all(units.slice(start, start + 3).map(async unit => {
      try { return await readUnit(environment, unit); }
      catch {
        logger.warn({ partner_unit_id: unit.id }, 'partner_unit_summary_unavailable');
        return { unit_name: unit.name, available: false, ...values(() => null) };
      }
    }));
    rows.push(...batch);
  }
  const available = rows.filter(row => row.available);
  const totals = values(key => {
    if (!available.length) return null;
    let cents = 0;
    for (const row of available) {
      const value = row[key];
      if (value === null) return null;
      cents += Math.round(value * 100);
    }
    return cents / 100;
  });
  return {
    period: 'month', partial: available.length !== rows.length,
    available_units: available.length, total_units: rows.length, totals, rows,
  };
}
