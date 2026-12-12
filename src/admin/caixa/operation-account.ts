import type { Pool } from 'pg';
import { pool as defaultPool } from '../../persistence/db.js';
import { changePersonPassword, type ChangePersonPasswordResult } from '../../parceiro/person-password.js';

export type ChangeCaixaPasswordResult = ChangePersonPasswordResult;
export function changeCaixaPassword(
  environment: 'prod' | 'test',
  personId: string,
  currentPassword: string,
  newPassword: string,
  dbPool: Pool = defaultPool,
): Promise<ChangeCaixaPasswordResult> {
  return changePersonPassword(environment, personId, currentPassword, newPassword, dbPool);
}
