import type { PartnerJobRole } from './job-role.js';
export interface PartnerTokenRow {
  id: string;
  label: string | null;
  username: string | null;
  role: string;
  job_role: PartnerJobRole;
  created_at: string;
  last_used_at: string | null;
  access_suspended_at: string | null;
  revoked_at: string | null;
}

/** A chave inicial usa pat.last_used_at. A sessão atualiza a própria linha.
 * Encerrar sessões não deve apagar o último acesso registrado daquela loja. */
export const PARTNER_LAST_ACCESS = `GREATEST(pat.last_used_at, (
  SELECT max(GREATEST(ps.last_used_at, ps.created_at)) FROM network.partner_sessions ps
   WHERE ps.environment=pat.environment AND ps.token_id=pat.id
)) AS last_used_at`;

export interface CreatedFuncionario {
  id: string;
  label: string | null;
  username: string;
  created_at: string;
}

export class PartnerUsernameConflictError extends Error {
  readonly code = 'username_taken';
  constructor() {
    super('username_taken');
  }
}

export function assertStrongNewPassword(password: string): void {
  if (password.length < 12) throw new Error('password_too_short');
}

export function isUsernameConflict(err: unknown): boolean {
  return (err as { code?: string })?.code === '23505'
    && String((err as { constraint?: string })?.constraint ?? '').includes('username');
}
