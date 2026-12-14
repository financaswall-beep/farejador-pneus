import type { PoolClient } from 'pg';
import { revokeOperationLoginTickets } from '../admin/caixa/operation-login-ticket.js';
import { revokePanelLoginTickets } from '../admin/panel-login-ticket.js';
import type { PartnerContext } from './auth.js';
import { revokeLoginTickets } from './login-ticket.js';

export class PersonalPasswordRequiredError extends Error {
  readonly code = 'personal_password_required';
  constructor() { super('personal_password_required'); }
}

/**
 * A unidade só administra credenciais exclusivas daquele vínculo. Executar
 * dentro da transação e conferir o person_id retornado no UPDATE do token.
 * O bloqueio da pessoa serializa novas referências pelas chaves estrangeiras.
 */
export async function lockLocalPerson(
  db: PoolClient, ctx: PartnerContext, tokenId: string, employeeOnly: boolean,
): Promise<string | null> {
  const person = await db.query<{ id: string; personal_only: boolean }>(
    `SELECT p.id, t.role='funcionario' AND t.login_password_hash IS NULL
            AND p.password_hash IS NOT NULL AS personal_only
       FROM network.partner_people p
       JOIN network.partner_access_tokens t ON t.person_id=p.id AND t.environment=p.environment
      WHERE t.environment=$1 AND t.partner_unit_id=$2 AND t.id=$3
        AND (NOT $4 OR t.role='funcionario') AND t.revoked_at IS NULL AND p.revoked_at IS NULL
      FOR UPDATE OF p`,
    [ctx.environment, ctx.partnerUnitId, tokenId, employeeOnly],
  );
  const id = person.rows[0]?.id;
  if (!id) return null;
  // Um vínculo por convite usa só a senha da pessoa. Mesmo que a loja de origem
  // tenha desligado o funcionário, a nova loja não é dona dessa credencial.
  if (person.rows[0]!.personal_only) throw new PersonalPasswordRequiredError();

  // Ler após obter o bloqueio, com snapshot novo. Incluir vínculos revogados
  // para serializar também uma eventual reativação até o fim da transação.
  const stores = await db.query<{ active: boolean }>(
    `SELECT revoked_at IS NULL AS active FROM network.partner_access_tokens
      WHERE environment=$1 AND person_id=$2 AND id<>$3 FOR SHARE`,
    [ctx.environment, id, tokenId],
  );
  if (stores.rows.some(row => row.active)) throw new PersonalPasswordRequiredError();
  const matrix = await db.query<{ active: boolean }>(
    `SELECT revoked_at IS NULL AS active FROM network.matriz_collaborators
      WHERE environment=$1 AND person_id=$2 FOR SHARE`,
    [ctx.environment, id],
  );
  if (matrix.rows.some(row => row.active)) throw new PersonalPasswordRequiredError();
  return id;
}

export async function revokeLocalSessions(db: PoolClient, environment: string, tokenId: string): Promise<void> {
  await db.query(
    `UPDATE network.partner_sessions SET revoked_at=now()
      WHERE environment=$1 AND token_id=$2 AND revoked_at IS NULL`,
    [environment, tokenId],
  );
}

export function invalidatePendingLogins(environment: string, personId: string | null): void {
  if (!personId) return;
  revokeLoginTickets(environment, personId);
  revokeOperationLoginTickets(environment, personId);
  revokePanelLoginTickets(environment, personId);
}
