import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPostgres, stopPostgres, type IntegrationDb } from './helpers/postgres.js';

describe('0133/0135 — colaboradores e conciliação da folha', () => {
  let db: IntegrationDb;
  let getManagement: typeof import('../../src/admin/painel/queries-colaboradores-gestao.js').getMatrizCollaboratorManagement;
  let saveCompensation: typeof import('../../src/admin/painel/queries-colaboradores-folha.js').saveMatrizCollaboratorCompensation;
  let saveCommission: typeof import('../../src/admin/painel/queries-colaboradores-folha.js').saveMatrizCollaboratorCommission;
  let addAdjustment: typeof import('../../src/admin/painel/queries-colaboradores-folha.js').addMatrizPayrollAdjustment;
  let closePayroll: typeof import('../../src/admin/painel/queries-colaboradores-folha.js').closeMatrizPayroll;
  let payPayrollItem: typeof import('../../src/admin/painel/queries-colaboradores-folha.js').payMatrizPayrollItem;
  let reviewAdjustment: typeof import('../../src/admin/painel/queries-colaboradores-folha.js').reviewMatrizPayrollCausalAdjustment;
  let closeWeeklyCommission: typeof import('../../src/admin/caixa/operation-commissions.js').closeMatrizWeeklyCommissions;
  let settleExpense: typeof import('../../src/admin/painel/queries-financeiro-despesas-integridade.js').settleMatrizExpense;

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test', FAREJADOR_ENV: 'test', DATABASE_URL: 'postgres://test',
      CHATWOOT_HMAC_SECRET: 'test-secret', ADMIN_AUTH_TOKEN: 'emergency-token',
    });
    db = await startPostgres();
    ({ getMatrizCollaboratorManagement: getManagement } = await import('../../src/admin/painel/queries-colaboradores-gestao.js'));
    ({
      saveMatrizCollaboratorCompensation: saveCompensation,
      saveMatrizCollaboratorCommission: saveCommission,
      addMatrizPayrollAdjustment: addAdjustment,
      closeMatrizPayroll: closePayroll,
      payMatrizPayrollItem: payPayrollItem,
      reviewMatrizPayrollCausalAdjustment: reviewAdjustment,
    } = await import('../../src/admin/painel/queries-colaboradores-folha.js'));
    ({ closeMatrizWeeklyCommissions: closeWeeklyCommission } = await import('../../src/admin/caixa/operation-commissions.js'));
    ({ settleMatrizExpense: settleExpense } = await import('../../src/admin/painel/queries-financeiro-despesas-integridade.js'));
  }, 120_000);
  afterAll(async () => { if (db) await stopPostgres(db); });

  it('aceita cargo livre e sincroniza pagamento feito pelo Financeiro', async () => {
    const person = await db.pool.query<{ id: string }>(
      `INSERT INTO network.partner_people (environment,username)
       VALUES ('test','secretaria.teste') RETURNING id`,
    );
    const collaborator = await db.pool.query<{ id: string }>(
      `INSERT INTO network.matriz_collaborators
         (environment,person_id,display_name,job,job_title,work_area)
       VALUES ('test',$1,'Ana Secretaria','colaborador','Secretária','administrative') RETURNING id`,
      [person.rows[0]!.id],
    );
    const period = await db.pool.query<{ id: string }>(
      `INSERT INTO finance.matriz_payroll_periods (environment,competence)
       VALUES ('test','2025-12-01') RETURNING id`,
    );
    const expense = await db.pool.query<{ id: string }>(
      `INSERT INTO commerce.matriz_expenses
         (environment,category,description,amount,occurred_at,payment_status,due_date)
       VALUES ('test','funcionario','Folha 12/2025 - Ana Secretaria',2500,'2025-12-01','pending','2026-01-05')
       RETURNING id`,
    );
    const item = await db.pool.query<{ id: string }>(
      `INSERT INTO finance.matriz_payroll_items
         (environment,payroll_period_id,collaborator_id,job_title,employment_type,
          base_salary,commission_amount,additions,deductions,total_due,due_date,source_expense_id)
       VALUES ('test',$1,$2,'Secretária','clt',2500,0,0,0,2500,'2026-01-05',$3) RETURNING id`,
      [period.rows[0]!.id, collaborator.rows[0]!.id, expense.rows[0]!.id],
    );

    await db.pool.query(
      `UPDATE commerce.matriz_expenses SET payment_status='paid',paid_at=now() WHERE id=$1`,
      [expense.rows[0]!.id],
    );
    const reconciled = await db.pool.query(
      `SELECT i.payment_status item_status,p.status period_status
         FROM finance.matriz_payroll_items i
         JOIN finance.matriz_payroll_periods p ON p.id=i.payroll_period_id
        WHERE i.id=$1`,
      [item.rows[0]!.id],
    );
    expect(reconciled.rows[0]).toMatchObject({ item_status: 'paid', period_status: 'paid' });
    await expect(db.pool.query(
      `UPDATE commerce.matriz_expenses SET deleted_at=now() WHERE id=$1`,
      [expense.rows[0]!.id],
    )).rejects.toThrow('payroll_expense_locked');
  });

  it('preserva vigencias, usa salario mensal integral e aplica a regra vigente em cada venda', async () => {
    const person = await db.pool.query<{ id: string }>(
      `INSERT INTO network.partner_people (environment,username)
       VALUES ('test','vendedor.historico') RETURNING id`,
    );
    const collaborator = await db.pool.query<{ id: string }>(
      `INSERT INTO network.matriz_collaborators
         (environment,person_id,display_name,job,job_title,work_area,created_at)
       VALUES ('test',$1,'Vendedor Historico','vendedor','Vendedor','sales','2026-07-01T00:00:00Z') RETURNING id`,
      [person.rows[0]!.id],
    );
    const collaboratorId = collaborator.rows[0]!.id;
    await saveCompensation({
      collaborator_id: collaboratorId, employment_type: 'clt', base_salary: 3100,
      payment_day: 5, payment_method: 'pix', starts_on: '2026-07-01', environment: 'test',
    }, db.pool);
    await saveCompensation({
      collaborator_id: collaboratorId, employment_type: 'clt', base_salary: 6200,
      payment_day: 5, payment_method: 'pix', starts_on: '2026-07-16', environment: 'test',
    }, db.pool);
    await saveCommission({
      collaborator_id: collaboratorId, kind: 'fixed', basis: 'sale', value: 10,
      starts_on: '2026-07-01', environment: 'test',
    }, db.pool);
    await saveCommission({
      collaborator_id: collaboratorId, kind: 'fixed', basis: 'sale', value: 20,
      starts_on: '2026-07-20', environment: 'test',
    }, db.pool);

    const contact = await db.pool.query<{ id: string }>(
      `INSERT INTO core.contacts (environment,chatwoot_contact_id,name)
       VALUES ('test',91001,'Cliente da comissao') RETURNING id`,
    );
    const unit = await db.pool.query<{ id: string }>(
      `INSERT INTO core.units (environment,slug,name)
       VALUES ('test','main','Matriz de teste') RETURNING id`,
    );
    await db.pool.query(
      `INSERT INTO commerce.orders
         (environment,contact_id,unit_id,total_amount,status,fulfillment_mode,seller_collaborator_id,created_at)
       VALUES ('test',$1,$3,100,'confirmed','pickup',$2,'2026-07-10T15:00:00Z'),
              ('test',$1,$3,200,'confirmed','pickup',$2,'2026-07-25T15:00:00Z'),
              ('test',$1,$3,999,'cancelled','pickup',$2,'2026-07-28T15:00:00Z')`,
      [contact.rows[0]!.id, collaboratorId, unit.rows[0]!.id],
    );

    const overview = await getManagement('2026-07-01', 'test', db.pool);
    const row = overview.collaborators.find((entry) => entry.id === collaboratorId)!;
    expect(row.monthly_base_salary).toBe(6200);
    expect(row.base_salary).toBe(6200);
    expect(row.sales_count).toBe(2);
    expect(row.commission_amount).toBe(30);
    expect(row.total_due).toBe(6230);

    const versions = await db.pool.query(
      `SELECT
         (SELECT count(*)::int FROM network.matriz_collaborator_compensation WHERE collaborator_id=$1) compensation,
         (SELECT count(*)::int FROM network.matriz_collaborator_commission_rules WHERE collaborator_id=$1) commission`,
      [collaboratorId],
    );
    expect(versions.rows[0]).toEqual({ compensation: 2, commission: 2 });

    const closed = await closePayroll({ competence: '2026-07-01', environment: 'test' }, db.pool);
    expect(closed.items).toBe(1);
    expect(await closePayroll({ competence: '2026-07-01', environment: 'test' }, db.pool))
      .toEqual(closed);
    const payroll = await db.pool.query(
      `SELECT i.id,i.total_due,i.payment_status,e.amount,e.payment_status expense_status
         FROM finance.matriz_payroll_items i
         JOIN commerce.matriz_expenses e ON e.id=i.source_expense_id
        WHERE i.payroll_period_id=$1`, [closed.period_id],
    );
    expect(payroll.rows[0]).toMatchObject({
      total_due: '6230.00', payment_status: 'pending', amount: '6230.00', expense_status: 'pending',
    });
    const paymentInput = { item_id: payroll.rows[0].id, environment: 'test' as const,
       actor_label: 'dono-teste', idempotency_key: 'payroll-etapa5-2026-07' };
    const firstPayment = await payPayrollItem(paymentInput, db.pool);
    expect(await payPayrollItem(paymentInput, db.pool)).toEqual(firstPayment);
    const paid = await db.pool.query(
      `SELECT i.payment_status,p.status,e.payment_status expense_status
         FROM finance.matriz_payroll_items i
         JOIN finance.matriz_payroll_periods p ON p.id=i.payroll_period_id
         JOIN commerce.matriz_expenses e ON e.id=i.source_expense_id
        WHERE i.id=$1`, [payroll.rows[0].id],
    );
    expect(paid.rows[0]).toEqual({ payment_status: 'paid', status: 'paid', expense_status: 'paid' });
  });

  it('carrega para o mês seguinte o desconto que excede a remuneração', async () => {
    const person = await db.pool.query<{ id: string }>(
      `INSERT INTO network.partner_people(environment,username)
       VALUES ('test','desconto.carregado') RETURNING id`,
    );
    const collaborator = await db.pool.query<{ id: string }>(
      `INSERT INTO network.matriz_collaborators
         (environment,person_id,display_name,job,job_title,work_area,created_at)
       VALUES ('test',$1,'Desconto Carregado','colaborador','Auxiliar','other',
               '2025-09-01T00:00:00Z') RETURNING id`, [person.rows[0]!.id],
    );
    await saveCompensation({
      collaborator_id: collaborator.rows[0]!.id, employment_type: 'clt', base_salary: 50,
      payment_day: 5, payment_method: 'pix', starts_on: '2025-09-01', environment: 'test',
    }, db.pool);
    await addAdjustment({
      collaborator_id: collaborator.rows[0]!.id, competence: '2025-09-01',
      kind: 'deduction', description: 'adiantamento maior que a folha', amount: 80,
      environment: 'test', actor_label: 'owner-vitest',
    }, db.pool);

    const september = await closePayroll({ competence: '2025-09-01', environment: 'test' }, db.pool);
    const first = await db.pool.query(
      `SELECT deductions::text,total_due::text,payment_status
         FROM finance.matriz_payroll_items WHERE payroll_period_id=$1`, [september.period_id],
    );
    expect(first.rows[0]).toEqual({ deductions: '50.00', total_due: '0.00', payment_status: 'paid' });

    const octoberPreview = await getManagement('2025-10-01', 'test', db.pool);
    expect(octoberPreview.collaborators.find((row) => row.id === collaborator.rows[0]!.id))
      .toMatchObject({ deductions: 30, total_due: 20 });
    const october = await closePayroll({ competence: '2025-10-01', environment: 'test' }, db.pool);
    const second = await db.pool.query(
      `SELECT deductions::text,total_due::text FROM finance.matriz_payroll_items
        WHERE payroll_period_id=$1`, [october.period_id],
    );
    expect(second.rows[0]).toEqual({ deductions: '30.00', total_due: '20.00' });
  });

  it('recusa o fechamento do mês corrente na aplicação e no banco', async () => {
    const current = await db.pool.query<{ competence: string }>(
      `SELECT date_trunc('month',now() AT TIME ZONE 'America/Sao_Paulo')::date::text competence`,
    );
    await expect(closePayroll({ competence: current.rows[0]!.competence, environment: 'test' }, db.pool))
      .rejects.toThrow('payroll_competence_not_finished');
    await expect(db.pool.query(
      `INSERT INTO finance.matriz_payroll_periods(environment,competence)
       VALUES ('test',$1::date)`, [current.rows[0]!.competence],
    )).rejects.toThrow('payroll_competence_not_finished');
  });

  it('fecha comissão semanal da Matriz e mantém salário na folha mensal', async () => {
    const person = await db.pool.query<{ id: string }>(
      `INSERT INTO network.partner_people (environment,username)
       VALUES ('test','vendedor.semanal') RETURNING id`,
    );
    const collaborator = await db.pool.query<{ id: string }>(
      `INSERT INTO network.matriz_collaborators
         (environment,person_id,display_name,job,job_title,work_area,created_at)
       VALUES ('test',$1,'Vendedor Semanal','vendedor','Vendedor','sales',
               '2026-01-01T12:00:00Z') RETURNING id`,
      [person.rows[0]!.id],
    );
    const collaboratorId = collaborator.rows[0]!.id;
    await saveCompensation({
      collaborator_id: collaboratorId, employment_type: 'autonomo', base_salary: 2300,
      payment_day: 5, payment_method: 'pix', starts_on: '2026-01-01', environment: 'test',
    }, db.pool);
    await saveCommission({
      collaborator_id: collaboratorId, kind: 'fixed', basis: 'sale', value: 20,
      starts_on: '2026-01-01', settlement_frequency: 'weekly', environment: 'test',
    }, db.pool);
    const contact = await db.pool.query<{ id: string }>(
      `INSERT INTO core.contacts (environment,chatwoot_contact_id,name)
       VALUES ('test',91002,'Cliente semanal') RETURNING id`,
    );
    const unit = await db.pool.query<{ id: string }>(
      `INSERT INTO core.units (environment,slug,name)
       VALUES ('test','main','Matriz semanal')
       ON CONFLICT (environment,slug) DO UPDATE SET name=core.units.name RETURNING id`,
    );
    await db.pool.query(
      `INSERT INTO commerce.orders
         (environment,contact_id,unit_id,total_amount,status,fulfillment_mode,
          seller_collaborator_id,created_at)
       VALUES ('test',$1,$2,200,'confirmed','pickup',$3,'2026-01-05T15:00:00Z')`,
      [contact.rows[0]!.id, unit.rows[0]!.id, collaboratorId],
    );

    const runClose = async () => {
      const client = await db.pool.connect();
      try {
        await client.query('BEGIN');
        const result = await closeWeeklyCommission(client, new Date('2026-01-12T15:00:00Z'));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK'); throw error;
      } finally { client.release(); }
    };
    expect(await runClose()).toEqual({ periods_created: 1 });
    expect(await runClose()).toEqual({ periods_created: 0 });
    const weekly = await db.pool.query(
      `SELECT period.id,period.period_start::text,period.period_end::text,
              period.commission_amount::text,period.payment_status,period.source_expense_id,
              expense.amount::text expense_amount
         FROM finance.matriz_commission_periods period
         JOIN commerce.matriz_expenses expense ON expense.id=period.source_expense_id
        WHERE period.environment='test' AND period.collaborator_id=$1`,
      [collaboratorId],
    );
    expect(weekly.rows[0]).toMatchObject({
      period_start: '2026-01-04', period_end: '2026-01-10',
      commission_amount: '20.00', payment_status: 'pending', expense_amount: '20.00',
    });

    const closed = await closePayroll({ competence: '2026-01-01', environment: 'test' }, db.pool);
    const salary = await db.pool.query(
      `SELECT base_salary::text,commission_amount::text,total_due::text
         FROM finance.matriz_payroll_items
        WHERE environment='test' AND payroll_period_id=$1 AND collaborator_id=$2`,
      [closed.period_id, collaboratorId],
    );
    expect(salary.rows[0]).toEqual({
      base_salary: '2300.00', commission_amount: '0.00', total_due: '2300.00',
    });
    await settleExpense(weekly.rows[0].source_expense_id, 'test', db.pool, {
      actor_label: 'proprietario-teste', idempotency_key: 'weekly-expense-payment-test',
    });
    const paid = await db.pool.query(
      `SELECT payment_status,paid_by FROM finance.matriz_commission_periods WHERE id=$1`,
      [weekly.rows[0].id],
    );
    expect(paid.rows[0]).toEqual({
      payment_status: 'paid', paid_by: 'financeiro:despesa',
    });
  });

  it('inclui na folha quem foi desligado dentro da competência', async () => {
    const person = await db.pool.query<{ id: string }>(
      `INSERT INTO network.partner_people (environment,username)
       VALUES ('test','desligado.na.competencia') RETURNING id`,
    );
    const collaborator = await db.pool.query<{ id: string }>(
      `INSERT INTO network.matriz_collaborators
         (environment,person_id,display_name,job,job_title,work_area,created_at)
       VALUES ('test',$1,'Desligado no Mes','colaborador','Auxiliar','other',
               '2026-02-10T12:00:00Z') RETURNING id`,
      [person.rows[0]!.id],
    );
    await saveCompensation({
      collaborator_id: collaborator.rows[0]!.id, employment_type: 'clt',
      base_salary: 1800, payment_day: 5, payment_method: 'pix',
      starts_on: '2026-03-01', environment: 'test',
    }, db.pool);
    await db.pool.query(
      `UPDATE network.matriz_collaborators
          SET revoked_at='2026-03-15T12:00:00Z' WHERE id=$1`,
      [collaborator.rows[0]!.id],
    );
    await addAdjustment({
      collaborator_id: collaborator.rows[0]!.id, competence: '2026-03-01',
      kind: 'addition', description: 'saldo de horas',
      amount: 100, environment: 'test', actor_label: 'owner-vitest',
    }, db.pool);

    const preview = await getManagement('2026-03-01', 'test', db.pool);
    const row = preview.collaborators.find((item) => item.id === collaborator.rows[0]!.id)!;
    expect(row).toMatchObject({
      active: false, eligible_in_competence: true, total_due: 1900,
    });

    const closed = await closePayroll({
      competence: '2026-03-01', environment: 'test', actor_label: 'owner-vitest',
    }, db.pool);
    const item = await db.pool.query(
      `SELECT total_due::text FROM finance.matriz_payroll_items
        WHERE payroll_period_id=$1 AND collaborator_id=$2`,
      [closed.period_id, collaborator.rows[0]!.id],
    );
    expect(item.rows[0]).toEqual({ total_due: '1900.00' });
  });

  it('bloqueia comissão quando a venda não tem vendedor atribuído', async () => {
    const person = await db.pool.query<{ id: string }>(
      `INSERT INTO network.partner_people (environment,username)
       VALUES ('test','vendedor.atribuicao') RETURNING id`,
    );
    const collaborator = await db.pool.query<{ id: string }>(
      `INSERT INTO network.matriz_collaborators
         (environment,person_id,display_name,job,job_title,work_area,created_at)
       VALUES ('test',$1,'Vendedor Atribuicao','vendedor','Vendedor','sales',
               '2026-01-01T12:00:00Z') RETURNING id`,
      [person.rows[0]!.id],
    );
    await saveCommission({
      collaborator_id: collaborator.rows[0]!.id, kind: 'fixed', basis: 'sale',
      value: 15, starts_on: '2026-02-01', environment: 'test',
    }, db.pool);
    const contact = await db.pool.query<{ id: string }>(
      `INSERT INTO core.contacts (environment,chatwoot_contact_id,name)
       VALUES ('test',91004,'Cliente sem vendedor') RETURNING id`,
    );
    const unit = await db.pool.query<{ id: string }>(
      `SELECT id FROM core.units WHERE environment='test' AND slug='main'`,
    );
    const order = await db.pool.query<{ id: string }>(
      `INSERT INTO commerce.orders
         (environment,contact_id,unit_id,total_amount,status,fulfillment_mode,created_at)
       VALUES ('test',$1,$2,150,'confirmed','pickup','2026-02-10T15:00:00Z')
       RETURNING id`,
      [contact.rows[0]!.id, unit.rows[0]!.id],
    );

    await expect(closePayroll({ competence: '2026-02-01', environment: 'test' }, db.pool))
      .rejects.toThrow('payroll_has_unassigned_events');

    await db.pool.query(
      `UPDATE commerce.orders SET seller_collaborator_id=$2 WHERE id=$1`,
      [order.rows[0]!.id, collaborator.rows[0]!.id],
    );
    const closed = await closePayroll({
      competence: '2026-02-01', environment: 'test',
    }, db.pool);
    const item = await db.pool.query(
      `SELECT commission_amount::text,total_due::text
         FROM finance.matriz_payroll_items
        WHERE payroll_period_id=$1 AND collaborator_id=$2`,
      [closed.period_id, collaborator.rows[0]!.id],
    );
    expect(item.rows[0]).toEqual({ commission_amount: '15.00', total_due: '15.00' });
  });

  it('bloqueia contaminacao entre ambientes e total de folha adulterado', async () => {
    const person = await db.pool.query<{ id: string }>(
      `INSERT INTO network.partner_people (environment,username)
       VALUES ('prod','guard.producao') RETURNING id`,
    );
    const collaborator = await db.pool.query<{ id: string }>(
      `INSERT INTO network.matriz_collaborators
         (environment,person_id,display_name,job,job_title,work_area)
       VALUES ('prod',$1,'Guard Producao','colaborador','Auditor','administrative') RETURNING id`,
      [person.rows[0]!.id],
    );
    const prodPeriod = await db.pool.query<{ id: string }>(
      `INSERT INTO finance.matriz_payroll_periods (environment,competence)
       VALUES ('prod','2025-11-01') RETURNING id`,
    );
    await expect(db.pool.query(
      `INSERT INTO finance.matriz_payroll_items
         (environment,payroll_period_id,collaborator_id,job_title,base_salary,
          commission_amount,additions,deductions,total_due)
       VALUES ('prod',$1,$2,'Auditor',100,0,0,0,99)`,
      [prodPeriod.rows[0]!.id, collaborator.rows[0]!.id],
    )).rejects.toThrow(/matriz_payroll_items_total_due_check/);

    const testPeriod = await db.pool.query<{ id: string }>(
      `INSERT INTO finance.matriz_payroll_periods (environment,competence)
       VALUES ('test','2025-11-01') RETURNING id`,
    );
    await expect(db.pool.query(
      `INSERT INTO finance.matriz_payroll_items
         (environment,payroll_period_id,collaborator_id,job_title,base_salary,
          commission_amount,additions,deductions,total_due)
       VALUES ('prod',$1,$2,'Auditor',100,0,0,0,100)`,
      [testPeriod.rows[0]!.id, collaborator.rows[0]!.id],
    )).rejects.toThrow(/env_match violado/);

    const snapshot = await db.pool.query<{ id: string }>(
      `INSERT INTO finance.matriz_payroll_items
         (environment,payroll_period_id,collaborator_id,job_title,base_salary,
          commission_amount,additions,deductions,total_due)
       VALUES ('prod',$1,$2,'Auditor',100,0,0,0,100) RETURNING id`,
      [prodPeriod.rows[0]!.id, collaborator.rows[0]!.id],
    );
    await expect(db.pool.query(
      `UPDATE finance.matriz_payroll_items
          SET base_salary=101,total_due=101 WHERE id=$1`,
      [snapshot.rows[0]!.id],
    )).rejects.toThrow('payroll_snapshot_immutable');

    const permission = await db.pool.query(
      `SELECT has_table_privilege('farejador_partner_app',
        'finance.matriz_payroll_items','SELECT') AS can_read`,
    );
    expect(permission.rows[0].can_read).toBe(false);
  });

  it('ignora pedidos cancelados nas datas de primeira e ultima compra', async () => {
    const contact = await db.pool.query<{ id: string }>(
      `INSERT INTO core.contacts (environment,chatwoot_contact_id,name)
       VALUES ('test',91005,'Cliente com cancelamentos') RETURNING id`,
    );
    await db.pool.query(
      `INSERT INTO commerce.orders
         (environment,contact_id,total_amount,status,fulfillment_mode,created_at)
       VALUES ('test',$1,10,'cancelled','pickup','2026-01-01T12:00:00Z'),
              ('test',$1,20,'confirmed','pickup','2026-02-01T12:00:00Z'),
              ('test',$1,30,'cancelled','pickup','2026-03-01T12:00:00Z')`,
      [contact.rows[0]!.id],
    );
    const profile = await db.pool.query(
      `SELECT total_orders,total_spent,first_order_at,last_order_at,cancelled_orders
         FROM commerce.customer_profile WHERE environment='test' AND contact_id=$1`,
      [contact.rows[0]!.id],
    );
    expect(profile.rows[0].total_orders).toBe('1');
    expect(profile.rows[0].total_spent).toBe('20.00');
    expect(profile.rows[0].first_order_at.toISOString()).toBe('2026-02-01T12:00:00.000Z');
    expect(profile.rows[0].last_order_at.toISOString()).toBe('2026-02-01T12:00:00.000Z');
    expect(profile.rows[0].cancelled_orders).toBe('2');
  });

  it('gera um unico ajuste causal posterior sem reescrever a folha nem o livro da Rede', async () => {
    const networkBefore = await db.pool.query<{ snapshot: string }>(
      `SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]'::jsonb)::text snapshot
         FROM network.commission_entries c`,
    );
    const person = await db.pool.query<{ id: string }>(
      `INSERT INTO network.partner_people (environment,username)
       VALUES ('prod','vendedor.causal') RETURNING id`,
    );
    const collaborator = await db.pool.query<{ id: string }>(
      `INSERT INTO network.matriz_collaborators
         (environment,person_id,display_name,job,job_title,work_area,created_at)
       VALUES ('prod',$1,'Vendedor Causal','vendedor','Vendedor','sales',
               '2026-05-01T12:00:00Z') RETURNING id`,
      [person.rows[0]!.id],
    );
    const collaboratorId = collaborator.rows[0]!.id;
    await saveCompensation({
      collaborator_id: collaboratorId, employment_type: 'clt', base_salary: 100,
      payment_day: 5, payment_method: 'pix', starts_on: '2026-06-01', environment: 'prod',
    }, db.pool);
    await saveCommission({
      collaborator_id: collaboratorId, kind: 'fixed', basis: 'sale', value: 10,
      starts_on: '2026-06-01', environment: 'prod',
    }, db.pool);
    const contact = await db.pool.query<{ id: string }>(
      `INSERT INTO core.contacts (environment,chatwoot_contact_id,name)
       VALUES ('prod',91003,'Cliente causal') RETURNING id`,
    );
    const unit = await db.pool.query<{ id: string }>(
      `INSERT INTO core.units (environment,slug,name)
       VALUES ('prod','main','Matriz causal prod')
       ON CONFLICT (environment,slug) DO UPDATE SET name=core.units.name
       RETURNING id`,
    );
    const order = await db.pool.query<{ id: string }>(
      `INSERT INTO commerce.orders
         (environment,contact_id,unit_id,total_amount,status,fulfillment_mode,
          seller_collaborator_id,created_at)
       VALUES ('prod',$1,$2,200,'confirmed','pickup',$3,'2026-06-10T15:00:00Z') RETURNING id`,
      [contact.rows[0]!.id, unit.rows[0]!.id, collaboratorId],
    );

    const originalPayroll = await closePayroll({ competence: '2026-06-01', environment: 'prod' }, db.pool);
    const frozenBefore = await db.pool.query<{ id: string; snapshot: string }>(
      `SELECT id,to_jsonb(i)::text snapshot FROM finance.matriz_payroll_items i
        WHERE payroll_period_id=$1 AND collaborator_id=$2`,
      [originalPayroll.period_id, collaboratorId],
    );
    expect(JSON.parse(frozenBefore.rows[0]!.snapshot)).toMatchObject({
      base_salary: 100, commission_amount: 10, total_due: 110,
    });

    await db.pool.query(`UPDATE commerce.orders SET status='cancelled' WHERE id=$1`,
      [order.rows[0]!.id]);
    await db.pool.query(`UPDATE commerce.orders SET status='cancelled' WHERE id=$1`,
      [order.rows[0]!.id]);
    const adjustment = await db.pool.query<{
      id: string; amount: string; kind: string; source_type: string;
      source_id: string; causal_status: string; competence: string;
    }>(
      `SELECT id,amount::text,kind,source_type,source_id,causal_status,competence::text
         FROM finance.matriz_payroll_adjustments
        WHERE source_type='retail_sale_cancellation' AND source_id=$1`,
      [order.rows[0]!.id],
    );
    expect(adjustment.rows).toHaveLength(1);
    const adjustmentCompetence = adjustment.rows[0]!.competence;
    expect(adjustment.rows[0]).toMatchObject({
      amount: '10.00', kind: 'deduction', source_type: 'retail_sale_cancellation',
      source_id: order.rows[0]!.id, causal_status: 'ready',
      competence: adjustmentCompetence,
    });
    await expect(db.pool.query(
      `UPDATE finance.matriz_payroll_adjustments SET amount=11 WHERE id=$1`,
      [adjustment.rows[0]!.id],
    )).rejects.toThrow('causal_adjustment_immutable');

    const frozenAfter = await db.pool.query<{ snapshot: string }>(
      `SELECT to_jsonb(i)::text snapshot FROM finance.matriz_payroll_items i WHERE id=$1`,
      [frozenBefore.rows[0]!.id],
    );
    expect(frozenAfter.rows[0]!.snapshot).toBe(frozenBefore.rows[0]!.snapshot);

    const unresolved = await db.pool.query<{ id: string }>(
      `INSERT INTO finance.matriz_payroll_adjustments
        (environment,collaborator_id,competence,kind,description,amount,created_by,
         source_type,source_id,source_event_at,original_payroll_item_id,
         frozen_calculation,causal_status,idempotency_key)
       VALUES ('prod',$1,$3::date,'deduction','Estorno causal sob revisão',NULL,
          'causal-test','retail_sale_cancellation',gen_random_uuid(),now(),$2,
          '{"reason":"unknown_legacy_value"}'::jsonb,'needs_review','causal-review-stage10-prod')
       RETURNING id`,
      [collaboratorId, frozenBefore.rows[0]!.id, adjustmentCompetence],
    );
    await expect(closePayroll({ competence: adjustmentCompetence, environment: 'prod' }, db.pool))
      .rejects.toThrow('payroll_competence_not_finished');
    await reviewAdjustment({
      id: unresolved.rows[0]!.id, amount: 7, actor_label: 'owner-stage10', environment: 'prod',
    }, db.pool);

    const corrected = await getManagement(adjustmentCompetence, 'prod', db.pool);
    expect(corrected.collaborators.find((row) => row.id === collaboratorId)).toMatchObject({
      base_salary: 100, commission_amount: 0, deductions: 17, total_due: 83,
    });
    const networkAfter = await db.pool.query<{ snapshot: string }>(
      `SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]'::jsonb)::text snapshot
         FROM network.commission_entries c`,
    );
    expect(networkAfter.rows[0]!.snapshot).toBe(networkBefore.rows[0]!.snapshot);
  });

  it('estorna uma comissao de atacado na competencia seguinte uma unica vez', async () => {
    const networkBefore = await db.pool.query<{ snapshot: string }>(
      `SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]'::jsonb)::text snapshot
         FROM network.commission_entries c`,
    );
    const person = await db.pool.query<{ id: string }>(
      `INSERT INTO network.partner_people (environment,username)
       VALUES ('test','vendedor.atacado.causal') RETURNING id`,
    );
    const collaborator = await db.pool.query<{ id: string }>(
      `INSERT INTO network.matriz_collaborators
         (environment,person_id,display_name,job,job_title,work_area,created_at)
       VALUES ('test',$1,'Vendedor Atacado Causal','vendedor','Vendedor','sales',
               '2026-03-01T12:00:00Z') RETURNING id`,
      [person.rows[0]!.id],
    );
    await saveCompensation({
      collaborator_id: collaborator.rows[0]!.id, employment_type: 'clt', base_salary: 100,
      payment_day: 5, payment_method: 'pix', starts_on: '2026-04-01', environment: 'test',
    }, db.pool);
    await saveCommission({
      collaborator_id: collaborator.rows[0]!.id, kind: 'fixed', basis: 'sale', value: 12,
      starts_on: '2026-04-01', environment: 'test',
    }, db.pool);
    const buyer = await db.pool.query<{ id: string }>(
      `INSERT INTO commerce.wholesale_customers (environment,name)
       VALUES ('test','Comprador causal 0143') RETURNING id`,
    );
    const order = await db.pool.query<{ id: string }>(
      `INSERT INTO commerce.wholesale_orders
         (environment,buyer_id,total_amount,status,seller_collaborator_id,created_at,sold_at)
       VALUES ('test',$1,300,'confirmed',$2,'2026-04-10T15:00:00Z','2026-04-10T15:00:00Z') RETURNING id`,
      [buyer.rows[0]!.id, collaborator.rows[0]!.id],
    );
    await closePayroll({ competence: '2026-04-01', environment: 'test' }, db.pool);
    const nextOpen = await db.pool.query<{ competence: string }>(
      `SELECT finance.next_open_matriz_payroll_competence(
        'test',(current_timestamp AT TIME ZONE 'America/Sao_Paulo')::date)::text competence`,
    );

    await db.pool.query(`UPDATE commerce.wholesale_orders SET status='cancelled' WHERE id=$1`,
      [order.rows[0]!.id]);
    await db.pool.query(`UPDATE commerce.wholesale_orders SET status='cancelled' WHERE id=$1`,
      [order.rows[0]!.id]);
    const adjustment = await db.pool.query(
      `SELECT amount::text,kind,source_type,source_id,causal_status,competence::text
         FROM finance.matriz_payroll_adjustments
        WHERE source_type='wholesale_sale_cancellation' AND source_id=$1`,
      [order.rows[0]!.id],
    );
    expect(adjustment.rows).toEqual([{
      amount: '12.00', kind: 'deduction', source_type: 'wholesale_sale_cancellation',
      source_id: order.rows[0]!.id, causal_status: 'ready',
      competence: nextOpen.rows[0]!.competence,
    }]);
    const networkAfter = await db.pool.query<{ snapshot: string }>(
      `SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]'::jsonb)::text snapshot
         FROM network.commission_entries c`,
    );
    expect(networkAfter.rows[0]!.snapshot).toBe(networkBefore.rows[0]!.snapshot);
  });

  it('comissiona rota somente quando o financeiro derivado esta reconciliado', async () => {
    const person = await db.pool.query<{ id: string }>(
      `INSERT INTO network.partner_people (environment,username)
       VALUES ('test','entregador.financeiro') RETURNING id`,
    );
    const collaborator = await db.pool.query<{ id: string }>(
      `INSERT INTO network.matriz_collaborators
         (environment,person_id,display_name,job,job_title,work_area,created_at)
       VALUES ('test',$1,'Entregador Financeiro','entregador','Entregador','delivery','2026-12-01T12:00:00Z') RETURNING id`,
      [person.rows[0]!.id],
    );
    await saveCommission({
      collaborator_id: collaborator.rows[0]!.id, kind: 'fixed', basis: 'trip', value: 25,
      starts_on: '2026-12-01', environment: 'test',
    }, db.pool);
    await db.pool.query(
      `INSERT INTO commerce.matriz_delivery_trips
         (environment,courier_name,courier_collaborator_id,status,ended_at)
       VALUES ('test','Entregador Financeiro',$1,'closed','2026-12-10T20:00:00Z'),
              ('test','Entregador Financeiro',$1,'closed','2026-12-11T20:00:00Z')`,
      [collaborator.rows[0]!.id],
    );
    await db.pool.query(
      `UPDATE commerce.matriz_delivery_trips SET fuel_spent=30
        WHERE environment='test' AND courier_collaborator_id=$1
          AND ended_at='2026-12-11T20:00:00Z'`,
      [collaborator.rows[0]!.id],
    );
    const management = await getManagement('2026-12-01', 'test', db.pool);
    const courier = management.collaborators.find((row) => row.id === collaborator.rows[0]!.id)!;
    expect(courier.trips_count).toBe(1);
    expect(courier.commission_amount).toBe(25);
  });
});
