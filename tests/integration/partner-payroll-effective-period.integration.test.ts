import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPartnerFixture } from './helpers/partner-fixtures.js';
import { startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

let db: IntegrationDb;

beforeAll(async () => {
  db = await startPostgres({ timeZone: 'UTC' });
}, 180_000);

afterAll(async () => {
  if (db) await stopPostgres(db);
});

async function employee() {
  const { partnerUnitId, unitId } = await createPartnerFixture(db.pool);
  const token = await db.pool.query<{ id: string }>(
    `INSERT INTO network.partner_access_tokens
       (environment,partner_unit_id,token_hash,label,created_by,role,created_at)
     VALUES ('test',$1,$2,'Funcionário','fixture','funcionario','2025-09-01 09:00-03')
     RETURNING id`, [partnerUnitId, randomBytes(32).toString('hex')],
  );
  const tokenId = token.rows[0]!.id;
  return {
    tokenId,
    async salary(startsOn: string, amount: number, benefit = 0, day = 5, frequency = 'monthly') {
      await db.pool.query(
        `INSERT INTO network.partner_collaborator_compensation
           (environment,partner_unit_id,token_id,employment_type,base_salary,payment_day,
            salary_frequency,starts_on,benefits)
         VALUES ('test',$1,$2,'clt',$3,$4,$5,$6,$7::jsonb)`,
        [partnerUnitId, tokenId, amount, day, frequency, startsOn, JSON.stringify([
          { name: 'Transporte', amount: benefit }, { name: 'Inativo', amount: 300, active: false },
        ])],
      );
    },
    async sale() {
      await db.pool.query(
        `INSERT INTO network.partner_token_commission_history
           (environment,partner_unit_id,token_id,kind,value,active,starts_on,updated_at)
         VALUES ('test',$1,$2,'percent',10,true,'2025-09-01','2025-09-01 12:00-03')`,
        [partnerUnitId, tokenId],
      );
      await db.pool.query(
        `INSERT INTO commerce.partner_orders
           (environment,unit_id,operator_token_id,total_amount,status,fulfillment_mode,
            awaiting_pickup,created_at)
         VALUES ('test',$1,$2,200,'paid','pickup',false,'2025-09-08 15:00-03')`,
        [unitId, tokenId],
      );
    },
    async leave() {
      // Em São Paulo ainda é dia 14. A 0192 encerra o período de trabalho.
      await db.pool.query(
        "UPDATE network.partner_access_tokens SET revoked_at='2025-09-15 02:59+00' WHERE id=$1",
        [tokenId],
      );
    },
    async items() {
      const result = await db.pool.query(
        `SELECT item.base_salary, item.benefits, item.commission_amount, item.total_due,
                item.calculation->>'compensation_starts_on' AS starts_on,
                item.calculation->>'compensation_reference_date' AS reference_date,
                period.payable_amount, bill.id AS payable_id, bill.amount, bill.due_date::text
           FROM finance.partner_payroll_items item
           JOIN finance.partner_staff_commission_periods period
             ON period.environment=item.environment AND period.id=item.commission_period_id
           LEFT JOIN finance.partner_payables bill
             ON bill.environment=item.environment AND bill.id=item.payable_id
          WHERE item.environment='test' AND item.token_id=$1`, [tokenId],
      );
      return result.rows;
    },
  };
}

// Mesma ordem do ciclo automático. O fechamento de novembro inclui outubro,
// para confirmar que um agendamento não revive uma folha após a saída.
async function close() {
  const date = '2025-11-01 12:00-03';
  await db.pool.query("SELECT finance.run_partner_staff_commission_rollover('test',$1)", [date]);
  await db.pool.query("SELECT finance.run_partner_staff_payroll_seed('test',$1)", [date]);
  await db.pool.query("SELECT finance.run_partner_staff_salary_rollover('test',$1)", [date]);
}

describe('0312 · vigência da remuneração no fechamento do parceiro', () => {
  it.each([false, true])('ignora reajuste posterior à saída, com venda = %s', async withSale => {
    const person = await employee();
    await person.salary('2025-09-01', 2000, 100, 8);
    await person.salary('2025-09-25', 4000, 800, 22);
    if (withSale) await person.sale();
    await person.leave();
    await close();
    const first = await person.items();
    const total = withSale ? '2120.00' : '2100.00';
    expect(first).toEqual([expect.objectContaining({
      starts_on: '2025-09-01', reference_date: '2025-09-14',
      base_salary: '2000.00', benefits: '100.00', commission_amount: withSale ? '20.00' : '0.00',
      total_due: total, amount: total, payable_amount: total, due_date: '2025-10-08',
    })]);
    await person.salary('2025-09-10', 2500);
    await close();
    expect(await person.items()).toEqual(first);
  });

  it('preserva a última configuração do dia da saída mesmo com zeragem futura', async () => {
    const person = await employee();
    await person.salary('2025-09-01', 2000);
    await person.salary('2025-09-14', 3000);
    await person.salary('2025-09-15', 0);
    await person.leave();
    await close();
    expect(await person.items()).toEqual([expect.objectContaining({
      base_salary: '3000.00', amount: '3000.00', starts_on: '2025-09-14',
    })]);
  });

  it('preserva a comissão sem antecipar a primeira remuneração após a saída', async () => {
    const person = await employee();
    await person.salary('2025-09-15', 4000, 800, 24);
    await person.sale();
    await person.leave();
    await close();
    expect(await person.items()).toEqual([expect.objectContaining({
      base_salary: '0.00', benefits: '0.00', starts_on: null, due_date: '2025-10-05',
      commission_amount: '20.00', total_due: '20.00', amount: '20.00',
    })]);
  });

  it('não gera conta sem venda nem remuneração no vínculo', async () => {
    const person = await employee();
    await person.salary('2025-09-25', 4000, 800);
    await person.leave();
    await close();
    expect(await person.items()).toEqual([]);
  });

  it('mantém o salário semanal separado dos benefícios mensais até a saída', async () => {
    const person = await employee();
    await person.salary('2025-09-07', 700, 150, 9, 'weekly');
    await person.salary('2025-09-25', 4000, 800, 17);
    await person.leave();
    await close();
    expect(await person.items()).toEqual([expect.objectContaining({
      base_salary: '0.00', benefits: '150.00', amount: '150.00', due_date: '2025-10-09',
    })]);
    const weekly = await db.pool.query(
      `SELECT period_start::text,salary_amount FROM finance.partner_staff_salary_periods
        WHERE environment='test' AND token_id=$1 ORDER BY period_start`, [person.tokenId],
    );
    expect(weekly.rows).toEqual([
      { period_start: '2025-09-07', salary_amount: '700.00' },
      { period_start: '2025-09-14', salary_amount: '700.00' },
    ]);
  });
});
