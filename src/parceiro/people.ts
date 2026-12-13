/**
 * Conta da PESSOA — porta única de login (0095).
 *
 * A pessoa (network.partner_people) tem username único NA REDE (por environment)
 * e UMA senha; os vínculos com lojas vivem em partner_access_tokens.person_id
 * (papel owner/funcionario por unidade). Este módulo autentica a PESSOA e lista
 * as lojas DELA — nunca "lojas onde a senha coincidiu" (senha igual de outra
 * pessoa não mistura: a conta é outra).
 *
 * Tudo via pool ADMIN, mesmo regime do login por slug (authenticatePartnerLogin):
 * o pool restrito do portal não tem GRANT em partner_people/access_tokens.
 */

import type { Pool, PoolClient } from 'pg';
import { pool } from '../persistence/db.js';
import { fakeVerify, verifyPassword } from './password.js';
import { listAuthorizedStores, type PersonStore } from './login-stores.js';

export type { PersonStore } from './login-stores.js';

export interface PersonAuthResult {
  personId: string;
  stores: PersonStore[];
}

export interface PersonCredentialsResult {
  personId: string;
  username: string;
}

/**
 * Confere a identidade global sem presumir onde a pessoa trabalha.
 * A porta do parceiro lista lojas depois desta etapa; a Operação da Loja também
 * pode acrescentar o vínculo ativo com a Matriz sem conferir a senha duas vezes.
 */
export async function authenticatePersonCredentials(
  environment: string,
  username: string,
  password: string,
  dbPool: Pool = pool,
): Promise<PersonCredentialsResult | null> {
  const person = await verifyAccount(environment, username, password, dbPool);
  return person ? { personId: person.id, username: person.username } : null;
}

async function verifyAccount(environment: string, username: string, password: string, dbPool: Pool) {
  const res = await dbPool.query<{ id: string; username: string; password_hash: string | null }>(
    `SELECT id, username, password_hash
       FROM network.partner_people
      WHERE environment = $1
        AND lower(username) = lower($2)
        AND revoked_at IS NULL
        AND password_hash IS NOT NULL
      LIMIT 1`,
    [environment, username.trim()],
  );

  const person = res.rows[0];
  if (!person) {
    await fakeVerify(password);
    return null;
  }
  if (!await verifyPassword(password, person.password_hash)) return null;
  return person;
}

/** Verifica a senha fora da transação. A sessão só pode nascer com a mesma
 * credencial ainda válida. Uma redefinição concorrente bloqueia a emissão
 * ou aguarda o COMMIT e inclui a nova sessão entre as que vai encerrar. */
export async function withVerifiedLogin<T>(
  environment: string, username: string, password: string,
  issue: (person: PersonCredentialsResult, db: PoolClient) => Promise<T | null>,
  dbPool: Pool = pool,
): Promise<T | null> {
  const person = await verifyAccount(environment, username, password, dbPool);
  if (!person) return null;
  const db = await dbPool.connect();
  try {
    await db.query('BEGIN');
    const valid = await db.query(
      `SELECT id FROM network.partner_people
       WHERE environment=$1 AND id=$2 AND username=$3 AND password_hash=$4
         AND revoked_at IS NULL FOR SHARE`,
      [environment, person.id, person.username, person.password_hash],
    );
    const result = valid.rowCount === 1
      ? await issue({ personId: person.id, username: person.username }, db) : null;
    await db.query(result === null ? 'ROLLBACK' : 'COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    db.release();
  }
}

/**
 * Autentica a pessoa (username global + senha). null em: pessoa inexistente,
 * senha errada OU pessoa sem loja ativa — sempre a MESMA resposta lá fora
 * (não revela o que falhou). Pessoa inexistente queima o tempo de um verify
 * real (anti-enumeração por timing, igual ao login por slug).
 */
export async function authenticatePersonGlobal(
  environment: string,
  username: string,
  password: string,
): Promise<PersonAuthResult | null> {
  const person = await authenticatePersonCredentials(environment, username, password);
  if (!person) return null;
  const stores = await listPersonStores(environment, person.personId);
  if (stores.length === 0) return null; // sem loja ativa = mesma cara de credencial inválida
  return { personId: person.personId, stores };
}

/** Lojas ATIVAS da pessoa (vínculos não-revogados em unidade/parceiro ativos). */
export async function listPersonStores(environment: string, personId: string): Promise<PersonStore[]> {
  const stores = await listAuthorizedStores(environment, personId, pool);
  return stores.map(({ token_id, slug, store_name, role }) => ({ token_id, slug, store_name, role }));
}
