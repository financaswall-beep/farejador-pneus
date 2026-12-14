import type { Pool } from 'pg';
import { PERMISSION_COLUMNS, permissionsForRole, type PermissionRow } from './permissions.js';

export interface PersonStore {
  token_id: string;
  slug: string;
  store_name: string;
  role: string;
}

type StoreRow = PersonStore & PermissionRow & {
  display_name: string;
  modern_panel_enabled: boolean;
};

/** Lojas com acesso efetivo. A Operação aplica ainda o filtro dos seus módulos. */
export async function listAuthorizedStores(environment: string, personId: string, dbPool: Pick<Pool, 'query'>) {
  const { rows } = await dbPool.query<StoreRow>(
    `SELECT pat.id AS token_id, pu.slug, COALESCE(pu.display_name, u.name) AS store_name,
            pat.role, COALESCE(NULLIF(btrim(pat.label), ''), pp.username) AS display_name,
            pu.modern_panel_enabled, ${PERMISSION_COLUMNS}
       FROM network.partner_access_tokens pat
       JOIN network.partner_people pp
         ON pp.id = pat.person_id AND pp.environment = pat.environment AND pp.revoked_at IS NULL
       JOIN network.partner_units pu
         ON pu.id = pat.partner_unit_id AND pu.environment = pat.environment
       JOIN network.partners p
         ON p.id = pu.partner_id AND p.environment = pu.environment
       JOIN core.units u ON u.id = pu.unit_id
       LEFT JOIN network.partner_token_permissions ptp
         ON ptp.token_id = pat.id AND ptp.environment = pat.environment AND ptp.partner_unit_id = pu.id
      WHERE pat.environment = $1 AND pat.person_id = $2 AND pat.revoked_at IS NULL
        AND pat.access_suspended_at IS NULL
        AND pu.status = 'active' AND p.status = 'active'
        AND pu.deleted_at IS NULL AND p.deleted_at IS NULL
      ORDER BY store_name, pu.slug`,
    [environment, personId],
  );
  return rows.flatMap(row => {
    const permissions = permissionsForRole(row.role, row);
    if (!Object.values(permissions).some(Boolean)) return [];
    const { token_id, slug, store_name, role, display_name, modern_panel_enabled } = row;
    return [{ token_id, slug, store_name, role, display_name, modern_panel_enabled, permissions }];
  });
}
