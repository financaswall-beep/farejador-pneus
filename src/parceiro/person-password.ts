import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { invalidatePendingLogins } from './local-credentials.js';
import { fakeVerify, hashPassword, verifyPassword } from './password.js';

export type ChangePersonPasswordResult =
  | 'changed'
  | 'invalid_current_password'
  | 'same_password'
  | 'account_not_found';

type Environment = 'prod' | 'test';
type Proof =
  | { kind: 'current'; personId: string; password: string }
  | { kind: 'recovery'; username: string; digest: string };

function codeDigest(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

/** O código é exibido uma vez. Uma troca de senha concorrente impede a emissão. */
export async function issuePersonRecoveryCode(
  environment: Environment, username: string, password: string, dbPool: Pool,
): Promise<{ code: string; expires_at: string } | null> {
  const result = await dbPool.query<{ id: string; password_hash: string }>(
    `SELECT id, password_hash FROM network.partner_people
      WHERE environment=$1 AND lower(username)=lower($2)
        AND revoked_at IS NULL AND password_hash IS NOT NULL`,
    [environment, username],
  );
  const person = result.rows[0];
  if (!person) { await fakeVerify(password); return null; }
  if (!await verifyPassword(password, person.password_hash)) return null;

  const code = randomBytes(16).toString('hex').toUpperCase();
  const updated = await dbPool.query<{ recovery_code_expires_at: Date }>(
    `UPDATE network.partner_people
        SET recovery_code_hash=$5, recovery_code_expires_at=now()+interval '4320 hours'
      WHERE environment=$1 AND id=$2 AND lower(username)=lower($3)
        AND password_hash=$4 AND revoked_at IS NULL
      RETURNING recovery_code_expires_at`,
    [environment, person.id, username, person.password_hash, codeDigest(code)],
  );
  const row = updated.rows[0];
  return row ? { code: code.match(/.{4}/g)!.join('-'), expires_at: row.recovery_code_expires_at.toISOString() } : null;
}

export function recoverPersonPassword(
  environment: Environment, username: string, code: string, newPassword: string, dbPool: Pool,
): Promise<ChangePersonPasswordResult> {
  const digest = codeDigest(code.replace(/[\s-]/g, '').toUpperCase());
  return replacePersonPassword(environment, { kind: 'recovery', username, digest }, newPassword, dbPool);
}

export async function changePersonPassword(
  environment: Environment,
  personId: string,
  currentPassword: string,
  newPassword: string,
  dbPool: Pool,
): Promise<ChangePersonPasswordResult> {
  return replacePersonPassword(environment, { kind: 'current', personId, password: currentPassword }, newPassword, dbPool);
}

/** Consumo, atualização da senha e encerramento das sessões são atômicos. */
async function replacePersonPassword(
  environment: Environment, proof: Proof, newPassword: string, dbPool: Pool,
): Promise<ChangePersonPasswordResult> {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    type Account = { id: string; password_hash: string | null };
    const person = proof.kind === 'current'
      ? await client.query<Account>(
        `SELECT password_hash, id FROM network.partner_people
          WHERE id=$2 AND environment=$1 AND revoked_at IS NULL FOR UPDATE`,
        [environment, proof.personId],
      )
      : await client.query<Account>(
        `UPDATE network.partner_people SET recovery_code_hash=NULL, recovery_code_expires_at=NULL
          WHERE environment=$1 AND lower(username)=lower($2) AND revoked_at IS NULL
            AND recovery_code_hash=$3 AND recovery_code_expires_at > clock_timestamp()
          RETURNING id, password_hash`,
        [environment, proof.username, proof.digest],
      );
    const account = person.rows[0];
    if (!account?.password_hash) { await client.query('ROLLBACK'); return 'account_not_found'; }
    const { id: personId, password_hash: storedHash } = account;
    if (proof.kind === 'current' && !await verifyPassword(proof.password, storedHash)) {
      await client.query('ROLLBACK'); return 'invalid_current_password';
    }
    if (await verifyPassword(newPassword, storedHash)) {
      await client.query('ROLLBACK'); return 'same_password';
    }
    const passwordHash = await hashPassword(newPassword);
    await client.query(
      `UPDATE network.partner_people SET password_hash=$3,password_set_at=now()
        WHERE id=$2 AND environment=$1 AND revoked_at IS NULL`,
      [environment, personId, passwordHash],
    );
    // Atualiza os espelhos existentes sem criar uma senha local em unidades convidadas.
    await client.query(
      `UPDATE network.partner_access_tokens
          SET login_password_hash=$3,login_password_set_at=now()
        WHERE person_id=$2 AND environment=$1 AND revoked_at IS NULL
          AND login_password_hash IS NOT NULL`,
      [environment, personId, passwordHash],
    );
    await client.query(
      `UPDATE network.matriz_staff_sessions SET revoked_at=now()
        WHERE person_id=$2 AND environment=$1 AND revoked_at IS NULL`,
      [environment, personId],
    );
    await client.query(
      `UPDATE network.partner_sessions s SET revoked_at=now()
         FROM network.partner_access_tokens t
        WHERE s.environment=$1 AND t.environment=s.environment AND s.token_id=t.id
          AND t.person_id=$2 AND s.revoked_at IS NULL`,
      [environment, personId],
    );
    await client.query('COMMIT');
    invalidatePendingLogins(environment, personId);
    return 'changed';
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined); throw error;
  } finally { client.release(); }
}
