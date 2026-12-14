import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

const competence = '2026-07-01';
const exit = '2026-07-11T02:59:59Z'; // 10/07 às 23:59:59 em São Paulo

describe('Folha da Matriz — última remuneração durante o vínculo', () => {
  let db: IntegrationDb;
  let payroll: typeof import('../../src/admin/painel/queries-colaboradores-folha.js');
  let management: typeof import('../../src/admin/painel/queries-colaboradores-gestao.js');
  let weekly: typeof import('../../src/admin/caixa/operation-salary-rollover.js');

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: 'postgres://test',
      CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'test-token',
    });
    db = await startPostgres({ timeZone: 'UTC' });
    payroll = await import('../../src/admin/painel/queries-colaboradores-folha.js');
    management = await import('../../src/admin/painel/queries-colaboradores-gestao.js');
    weekly = await import('../../src/admin/caixa/operation-salary-rollover.js');
  });
  afterAll(async () => { if (db) await stopPostgres(db); });

  async function hire(name: string) {
    const result = await db.pool.query<{ id: string }>(
      `WITH person AS (
         INSERT INTO network.partner_people (environment,username) VALUES ('test',$1) RETURNING id
       )
       INSERT INTO network.matriz_collaborators (environment,person_id,display_name,job,job_title,work_area,created_at)
       SELECT 'test',id,$1,'colaborador','Auxiliar','administrative','2026-07-01T03:00:00Z'
         FROM person RETURNING id`, [name],
    );
    return result.rows[0]!.id;
  }

  function configure(id: string, date: string, amount: number, day = 5, weeklySalary = false) {
    return payroll.saveMatrizCollaboratorCompensation({
      collaborator_id: id, environment: 'test', employment_type: 'clt', starts_on: date,
      payment_method: 'pix', payment_day: day, base_salary: amount,
      salary_frequency: weeklySalary ? 'weekly' : 'monthly',
      benefits: weeklySalary ? [{ name: 'Transporte', active: true, amount: 90 }] : [],
    }, db.pool);
  }

  async function terminate(id: string) {
    await db.pool.query(
      `UPDATE network.matriz_collaborators SET revoked_at=$2 WHERE environment='test' AND id=$1`, [id, exit],
    );
  }

  it('mantém a vigência na prévia, no lançamento, na despesa e ao repetir o fechamento', async () => {
    const active = await hire('ativo');
    const left = await hire('desligado');
    const returned = await hire('recontratado');
    const boundary = await hire('limite');
    const onlyFuture = await hire('futuro');
    const byWeek = await hire('semanal');
    for (const id of [active, left, returned, boundary, onlyFuture, byWeek]) {
      if (id === byWeek) await configure(id, competence, 500, 6, true);
      else if (id !== onlyFuture) await configure(id, competence, 2500);
      if (id === boundary) {
        await configure(id, '2026-07-10', 2600, 7);
        await configure(id, '2026-07-11', 2700, 8);
      }
      await configure(id, '2026-07-20', 3000, 15);
      if (id !== active) await terminate(id);
    }
    // Outro vínculo, também encerrado antes do fim do mês. O cadastro atual
    // não informa em qual dos períodos o reajuste passou a valer.
    await db.pool.query(
      `INSERT INTO network.matriz_collaborator_employment_periods
         (environment,collaborator_id,started_at,ended_at)
       VALUES ('test',$1,'2026-07-18T03:00:00Z','2026-07-22T14:00:00Z')`, [returned],
    );
    const read = () => management.getMatrizCollaboratorManagement(competence, 'test', db.pool);
    const preview = await read();
    const byId = (id: string) => preview.collaborators.find(row => row.id === id)!;
    expect.soft(byId(left)).toMatchObject({ base_salary: 2500, total_due: 2500, payment_day: 5 });
    expect.soft(byId(active)).toMatchObject({ base_salary: 3000, payment_day: 15 });
    expect.soft(byId(returned)).toMatchObject({ base_salary: 3000, payment_day: 15 });
    expect.soft(byId(boundary)).toMatchObject({ base_salary: 2600, payment_day: 7 });
    expect.soft(byId(onlyFuture)).toMatchObject({ total_due: 0, payment_day: null });
    expect.soft(byId(byWeek)).toMatchObject({ base_salary: 0, benefits_total: 90, total_due: 90 });

    const close = () => payroll.closeMatrizPayroll({ competence, environment: 'test' }, db.pool);
    const result = await close();
    const entries = async () => (await db.pool.query(
      `SELECT i.collaborator_id, i.base_salary::int salary, i.total_due::int total,
              e.amount::int expense, e.due_date::text due
         FROM finance.matriz_payroll_items i JOIN commerce.matriz_expenses e ON e.id=i.source_expense_id
        WHERE i.payroll_period_id=$1 ORDER BY i.collaborator_id`, [result.period_id],
    )).rows;
    const closed = await entries();
    expect.soft(result.items).toBe(5);
    expect.soft(closed).toEqual(expect.arrayContaining([
      { collaborator_id: left, salary: 2500, total: 2500, expense: 2500, due: '2026-08-05' },
      { collaborator_id: active, salary: 3000, total: 3000, expense: 3000, due: '2026-08-15' },
      { collaborator_id: returned, salary: 3000, total: 3000, expense: 3000, due: '2026-08-15' },
      { collaborator_id: boundary, salary: 2600, total: 2600, expense: 2600, due: '2026-08-07' },
      { collaborator_id: byWeek, salary: 0, total: 90, expense: 90, due: '2026-08-06' },
    ]));
    await configure(active, '2026-08-01', 4000);
    expect(await close()).toEqual(result);
    expect(await entries()).toEqual(closed);
    expect.soft((await read()).summary.payroll_total).toBe(11190);

    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const now = new Date('2026-08-02T12:00:00Z');
      expect(await weekly.closeMatrizWeeklySalaries(client, now)).toEqual({ periods_created: 1 });
      expect(await weekly.closeMatrizWeeklySalaries(client, now)).toEqual({ periods_created: 0 });
      const weeks = await client.query(
        `SELECT period_start::text, salary_amount::int FROM finance.matriz_salary_periods
          WHERE environment='test' AND collaborator_id=$1`, [byWeek],
      );
      expect(weeks.rows).toEqual([{ period_start: '2026-07-05', salary_amount: 500 }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
