import type { Pool } from 'pg';
import { matrixPanelModules, MATRIX_PANEL_PERMISSION_COLUMNS, type MatrixPanelPermissionRow } from '../panel-modules.js';
import { pool as defaultPool } from '../../persistence/db.js';
import { listAuthorizedStores } from '../../parceiro/login-stores.js';
import { authenticatePersonCredentials } from '../../parceiro/people.js';

export interface OperationModules {
  negociar_preco?: boolean;
  cancelar_vendas?: boolean;
  ver_margem?: boolean;
  compras?: boolean;
  minhas_vendas?: boolean;
  faturamento?: boolean;
  comissoes_equipe?: boolean;
  vendas: boolean;
  estoque: boolean;
  entregas: boolean;
  retiradas: boolean;
  financeiro: boolean;
}

type Surface = 'operation' | 'panel';
type Entry = Surface | 'unified';

export type OperationWorkplace = { channel?: Surface } & (
  | {
      id: 'matrix';
      kind: 'matrix';
      name: 'Matriz';
      role: 'owner' | 'admin' | 'vendedor' | 'entregador' | 'colaborador';
      collaboratorId: string;
      matrixSales?: boolean;
      modules: OperationModules;
    }
  | {
      id: string;
      kind: 'partner';
      name: string;
      role: string;
      slug: string;
      tokenId: string;
      displayName: string;
      modernPanelEnabled: boolean;
      modules: OperationModules;
    });

export interface OperationAuthResult {
  personId: string;
  username: string;
  workplaces: OperationWorkplace[];
}

export interface PanelAuthResult extends OperationAuthResult {
  workplaces: OperationWorkplace[];
}

type MatrixRow = MatrixPanelPermissionRow & {
  collaborator_id: string;
  job: 'vendedor' | 'entregador' | 'colaborador';
  work_area: string | null;
  panel_role: 'owner' | 'admin' | null;
  allow_entregas: boolean | null;
};

/**
 * Lista exclusivamente os locais de trabalho ativos da pessoa autenticada.
 *
 * Para funcionários do parceiro só o vínculo individual libera os módulos.
 */
export async function listOperationWorkplaces(
  environment: string,
  personId: string,
  dbPool: Pick<Pool, 'query'> = defaultPool,
  surface: Entry = 'operation',
): Promise<OperationWorkplace[]> {
  const [matrix, partners] = await Promise.all([
    dbPool.query<MatrixRow>(
      `SELECT mc.id AS collaborator_id, mc.job, mc.work_area, mc.panel_role,
              ${MATRIX_PANEL_PERMISSION_COLUMNS}, op.allow_entregas
         FROM network.matriz_collaborators mc
         JOIN network.partner_people pp
           ON pp.id = mc.person_id AND pp.environment = mc.environment AND pp.revoked_at IS NULL
         LEFT JOIN network.matriz_collaborator_operation_permissions op
           ON op.collaborator_id=mc.id AND op.environment=mc.environment
        WHERE mc.environment = $1
          AND mc.person_id = $2
          AND mc.revoked_at IS NULL
          AND (mc.panel_role IS NOT NULL
            OR (mc.job = 'vendedor' AND mc.work_area = 'sales')
            OR mc.job = 'entregador'
            OR COALESCE(op.allow_vendas,false)
            OR COALESCE(op.allow_estoque,false)
            OR COALESCE(op.allow_entregas,false)
            OR COALESCE(op.allow_retiradas,false)
            OR COALESCE(op.allow_financeiro,false))
        LIMIT 1`,
      [environment, personId],
    ),
    listAuthorizedStores(environment, personId, dbPool),
  ]);

  const workplaces: OperationWorkplace[] = [];
  // Um mesmo local pode ter dois destinos. A entrada antiga conserva o contrato sem canal.
  function offer(channel: Surface, workplace: OperationWorkplace) {
    if (surface === 'unified') workplaces.push({ ...workplace, channel });
    else if (surface === channel) workplaces.push(workplace);
  }
  const matrixRow = matrix.rows[0];
  if (matrixRow) {
    const isCourier = matrixRow.job === 'entregador';
    const canSell = matrixRow.job === 'vendedor' && matrixRow.work_area === 'sales';
    const panelRole = matrixRow.panel_role ?? null;
    const modules = matrixRow.panel_role === 'owner' ? {
      vendas: true, estoque: true, entregas: true, retiradas: true, financeiro: true,
    } : {
      vendas: matrixRow.allow_vendas ?? canSell,
      estoque: matrixRow.allow_estoque ?? canSell,
      entregas: matrixRow.allow_entregas ?? isCourier,
      retiradas: matrixRow.allow_retiradas ?? false,
      financeiro: matrixRow.allow_financeiro ?? (panelRole !== null),
    };
    const matrixPlace: OperationWorkplace = {
      id: 'matrix', kind: 'matrix', name: 'Matriz', role: panelRole ?? matrixRow.job,
      collaboratorId: matrixRow.collaborator_id, modules,
    };
    if (panelRole && matrixPanelModules(panelRole, matrixRow).length) offer('panel', matrixPlace);
    if (Object.values(modules).some(Boolean)) {
      offer('operation', canSell && surface === 'unified' ? { ...matrixPlace, matrixSales: true } : matrixPlace);
    }
  }

  for (const row of partners) {
    const { vendas, minhas_vendas, faturamento, comissoes_equipe, estoque, entregas, retiradas, financeiro } = row.permissions;
    const modules = { vendas, minhas_vendas, faturamento, comissoes_equipe, estoque, entregas, retiradas, financeiro };
    const partner = {
      id: `partner:${row.slug}`,
      kind: 'partner' as const,
      name: row.store_name,
      role: row.role,
      slug: row.slug,
      tokenId: row.token_id,
      displayName: row.display_name,
      modernPanelEnabled: row.modern_panel_enabled === true,
    };
    offer('panel', { ...partner, modules: row.permissions });
    // As ações acompanham uma entrada já autorizada, nunca criam um novo acesso.
    const { negociar_preco, cancelar_vendas, ver_margem, compras } = row.permissions;
    if (Object.values(modules).some(Boolean)) offer('operation', {
      ...partner, modules: { ...modules, negociar_preco, cancelar_vendas, ver_margem, compras },
    });
  }
  return workplaces;
}

/** O ticket delimita as opções originais. Só o vínculo atual pode liberar a sessão. */
export async function resolveTicketWorkplace(
  environment: string,
  ticket: Pick<OperationAuthResult, 'personId' | 'workplaces'>,
  workplaceId: string,
  surface: Surface,
  dbPool: Pool = defaultPool,
): Promise<OperationWorkplace | undefined> {
  const original = ticket.workplaces.find(item => item.id === workplaceId);
  if (!original) return undefined;
  const current = await listOperationWorkplaces(environment, ticket.personId, dbPool, surface);
  return current.find(item => {
    if (item.id !== original.id || item.role !== original.role) return false;
    if (item.kind === 'matrix') return original.kind === 'matrix' && item.collaboratorId === original.collaboratorId;
    return original.kind === 'partner' && item.tokenId === original.tokenId && item.slug === original.slug;
  });
}

async function authenticateAccess(
  environment: string,
  username: string,
  password: string,
  dbPool: Pool,
  surface: Entry,
): Promise<OperationAuthResult | null> {
  const person = await authenticatePersonCredentials(environment, username, password, dbPool);
  if (!person) return null;
  const workplaces = await listOperationWorkplaces(environment, person.personId, dbPool, surface);
  return workplaces.length ? { ...person, workplaces } : null;
}

export function authenticateOperation(
  environment: string,
  username: string,
  password: string,
  dbPool: Pool = defaultPool,
): Promise<OperationAuthResult | null> {
  return authenticateAccess(environment, username, password, dbPool, 'operation');
}

export function selectUnitChannels(result: OperationAuthResult, operationEnabled: boolean, preferredChannel: Surface, matrixCashier = false) {
  // O dispositivo só desempata entre os canais já liberados para a mesma unidade.
  const units = new Map<string, OperationWorkplace>();
  for (const place of result.workplaces) {
    // Com apenas o caixa antigo habilitado, preserva o acesso exclusivo dos vendedores da Matriz.
    if (!operationEnabled && place.channel === 'operation' &&
        !(matrixCashier && place.kind === 'matrix' && place.matrixSales)) continue;
    if (!units.has(place.id) || place.channel === preferredChannel) units.set(place.id, place);
  }
  return units.size ? { ...result, workplaces: [...units.values()] } : null;
}

export function authenticatePanelAccess(
  environment: string,
  username: string,
  password: string,
  dbPool: Pool = defaultPool,
): Promise<PanelAuthResult | null> {
  return authenticateAccess(environment, username, password, dbPool, 'panel');
}

export function publicOperationWorkplace(workplace: OperationWorkplace) {
  return {
    id: workplace.id,
    kind: workplace.kind,
    name: workplace.name,
    role: workplace.role,
    ...(workplace.channel && { channel: workplace.channel }),
  };
}
