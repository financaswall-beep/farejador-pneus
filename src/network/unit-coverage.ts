import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';

export const expectedCoverageSchema = z.array(z.object({
  municipio: z.string().min(1).max(160),
  city_wide: z.boolean(),
  neighborhoods: z.array(z.string().min(1).max(160)).max(200),
}).strict()).max(200);
export type UnitCoverage = z.infer<typeof expectedCoverageSchema>;

// O GET e a comparação dentro da transação devem enxergar os mesmos bairros.
export async function readUnitCoverage(
  db: Pool | PoolClient, environment: 'test' | 'prod', unitId: string,
): Promise<UnitCoverage> {
  const result = await db.query<{
    municipio: string; neighborhood_canonical: string | null; coverage_kind: string;
  }>(
    `SELECT DISTINCT municipio, neighborhood_canonical, coverage_kind
       FROM network.unit_coverage
      WHERE environment=$1 AND unit_id=$2
      ORDER BY municipio, neighborhood_canonical NULLS FIRST`,
    [environment, unitId],
  );
  const cities = new Map<string, UnitCoverage[number]>();
  for (const row of result.rows) {
    let entry = cities.get(row.municipio);
    if (!entry) {
      entry = { municipio: row.municipio, city_wide: false, neighborhoods: [] };
      cities.set(row.municipio, entry);
    }
    if (row.coverage_kind === 'city' || row.neighborhood_canonical == null) entry.city_wide = true;
    else entry.neighborhoods.push(row.neighborhood_canonical);
  }
  return [...cities.values()];
}

// Chaves exatas do GET, sem depender da ordem de exibição ou da collation do banco.
export function sameUnitCoverage(current: UnitCoverage, expected: UnitCoverage): boolean {
  const ordered = (rows: UnitCoverage) => rows.map(row => JSON.stringify([
    row.municipio, row.city_wide, [...row.neighborhoods].sort(),
  ])).sort();
  const before = ordered(expected);
  return current.length === expected.length && ordered(current).every((value, i) => value === before[i]);
}
