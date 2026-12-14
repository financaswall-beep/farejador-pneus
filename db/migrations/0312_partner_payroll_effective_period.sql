-- 0312 - Uma única referência de vigência para as três etapas do fechamento mensal.
-- A saída é inclusiva no calendário de São Paulo. Em caso de retorno, vale o último
-- dia com vínculo no mês. Preserva o salário integral e a rotina semanal da 0193.
-- Aplica-se aos próximos fechamentos, sem recalcular contas ou históricos existentes.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION finance.partner_payroll_compensation_at_close(
  p_environment env_t, p_partner_unit_id UUID, p_token_id UUID, p_month DATE
) RETURNS TABLE (
  last_worked_day DATE, starts_on DATE, employment_type TEXT,
  salary_frequency TEXT, base_salary NUMERIC, benefits JSONB, payment_day SMALLINT,
  monthly_salary NUMERIC, benefit_amount NUMERIC
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $function$
  WITH calendar AS (
    SELECT (p_month + interval '1 month' - interval '1 day')::date AS month_end
  ), employment AS (
    SELECT max(least(calendar.month_end, coalesce(
               (ep.ended_at AT TIME ZONE 'America/Sao_Paulo')::date, calendar.month_end
           ))) AS last_worked_day
      FROM network.partner_collaborator_employment_periods ep
      CROSS JOIN calendar
     WHERE ep.environment=p_environment AND ep.partner_unit_id=p_partner_unit_id
       AND ep.token_id=p_token_id
       AND (ep.started_at AT TIME ZONE 'America/Sao_Paulo')::date<=calendar.month_end
       AND (ep.ended_at IS NULL OR (ep.ended_at AT TIME ZONE 'America/Sao_Paulo')::date>=p_month)
  )
  -- Uma comissão pode vencer mesmo sem salário aplicável. A consulta nesse caso
  -- ainda devolve uma linha, sem importar salário, benefícios ou dia de outro período.
  SELECT e.last_worked_day, c.starts_on, c.employment_type, c.salary_frequency,
         c.base_salary, c.benefits, c.payment_day,
         CASE WHEN c.salary_frequency='monthly' THEN c.base_salary ELSE 0 END,
         coalesce((SELECT sum((item->>'amount')::numeric)
                     FROM jsonb_array_elements(c.benefits) item
                    WHERE coalesce((item->>'active')::boolean,true)),0)::numeric(14,2)
    FROM employment e
    LEFT JOIN LATERAL (
      SELECT cfg.starts_on, cfg.employment_type, cfg.salary_frequency,
             cfg.base_salary, cfg.benefits, cfg.payment_day
        FROM network.partner_collaborator_compensation cfg
       WHERE cfg.environment=p_environment AND cfg.partner_unit_id=p_partner_unit_id
         AND cfg.token_id=p_token_id AND cfg.starts_on<=e.last_worked_day
       ORDER BY cfg.starts_on DESC LIMIT 1
    ) c ON true;
$function$;

REVOKE ALL ON FUNCTION finance.partner_payroll_compensation_at_close(env_t,uuid,uuid,date) FROM PUBLIC;

CREATE OR REPLACE FUNCTION finance.prepare_partner_payroll_period()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $function$
DECLARE
  v_comp RECORD;
  v_commission NUMERIC(14,2):=0; v_total NUMERIC(14,2):=0; v_counterparty TEXT; v_due DATE;
BEGIN
  IF NEW.settlement_frequency='weekly' THEN RETURN NEW; END IF;
  SELECT * INTO v_comp FROM finance.partner_payroll_compensation_at_close(
    NEW.environment,NEW.partner_unit_id,NEW.token_id,NEW.competence_month);
  v_commission:=round(GREATEST(NEW.earned_amount+NEW.adjustment_amount,0),2);
  v_total:=round(v_comp.monthly_salary+v_comp.benefit_amount+v_commission,2);
  v_due:=(NEW.competence_month+interval '1 month'
    +(LEAST(COALESCE(v_comp.payment_day,5),28)-1)*interval '1 day')::date;
  SELECT COALESCE(NULLIF(btrim(pat.label),''),NULLIF(btrim(pat.login_username),''),'Funcionario')
    INTO v_counterparty FROM network.partner_access_tokens pat
   WHERE pat.environment=NEW.environment AND pat.id=NEW.token_id;
  IF v_total>0 AND NEW.payable_id IS NOT NULL THEN
    UPDATE finance.partner_payables SET amount=v_total,
      description='Folha da equipe - '||to_char(NEW.competence_month,'MM/YYYY'),due_date=v_due,
      notes='Salario mensal, beneficios e comissao mensal em um unico fechamento.'
     WHERE environment=NEW.environment AND id=NEW.payable_id;
  ELSIF v_total>0 THEN
    INSERT INTO finance.partner_payables
      (environment,unit_id,counterparty_name,description,category,amount,due_date,
       status,notes,idempotency_key,created_by,competence_month)
    VALUES (NEW.environment,NEW.unit_id,v_counterparty,
      'Folha da equipe - '||to_char(NEW.competence_month,'MM/YYYY'),'employee',v_total,v_due,'open',
      'Salario mensal, beneficios e comissao mensal em um unico fechamento.',
      'staff-payroll:'||NEW.token_id::text||':'||to_char(NEW.competence_month,'YYYY-MM'),
      'system:monthly-rollover',NEW.competence_month)
    ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL
    DO UPDATE SET idempotency_key=EXCLUDED.idempotency_key RETURNING id INTO NEW.payable_id;
  ELSE NEW.payable_id:=NULL; END IF;
  NEW.payable_amount:=v_total;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION finance.sync_partner_commission_to_payroll()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $function$
DECLARE
  v_payroll_period_id UUID; v_comp RECORD; v_commission NUMERIC(14,2):=0;
BEGIN
  IF NEW.settlement_frequency='weekly' THEN RETURN NEW; END IF;
  SELECT * INTO v_comp FROM finance.partner_payroll_compensation_at_close(
    NEW.environment,NEW.partner_unit_id,NEW.token_id,NEW.competence_month);
  v_commission:=round(GREATEST(NEW.earned_amount+NEW.adjustment_amount,0),2);
  INSERT INTO finance.partner_payroll_periods
    (environment,partner_unit_id,unit_id,competence_month,closed_at,closed_by)
  VALUES (NEW.environment,NEW.partner_unit_id,NEW.unit_id,NEW.competence_month,NEW.closed_at,NEW.closed_by)
  ON CONFLICT (environment,partner_unit_id,competence_month) DO NOTHING;
  SELECT id INTO v_payroll_period_id FROM finance.partner_payroll_periods
   WHERE environment=NEW.environment AND partner_unit_id=NEW.partner_unit_id
     AND competence_month=NEW.competence_month;
  INSERT INTO finance.partner_payroll_items
    (environment,payroll_period_id,commission_period_id,token_id,base_salary,
     benefits,commission_amount,total_due,payable_id,calculation)
  VALUES (NEW.environment,v_payroll_period_id,NEW.id,NEW.token_id,v_comp.monthly_salary,v_comp.benefit_amount,
    v_commission,NEW.payable_amount,NEW.payable_id,
    jsonb_build_object('source','partner_staff_commission_periods','frequency','monthly',
      'salary_frequency',COALESCE(v_comp.salary_frequency,'monthly'),
      'configured_salary',COALESCE(v_comp.base_salary,0),'sales_count',NEW.sales_count,
      'gross_sales',NEW.gross_sales,'earned_amount',NEW.earned_amount,
      'adjustment_amount',NEW.adjustment_amount,'employment_type',v_comp.employment_type,
      'benefits',COALESCE(v_comp.benefits,'[]'::jsonb),'compensation_starts_on',v_comp.starts_on,
      'employed_in_competence',v_comp.last_worked_day IS NOT NULL,
      'compensation_reference_date',v_comp.last_worked_day))
  ON CONFLICT (environment,commission_period_id) DO NOTHING;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION finance.run_partner_staff_payroll_seed(
  p_environment env_t,p_now TIMESTAMPTZ DEFAULT now()
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $function$
DECLARE
  v_current DATE:=date_trunc('month',p_now AT TIME ZONE 'America/Sao_Paulo')::date;
  v_row RECORD; v_created INTEGER:=0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('partner-staff-payroll:'||p_environment::text));
  FOR v_row IN
    WITH candidates AS (
      SELECT pat.id token_id,pat.partner_unit_id,pu.unit_id,month_start::date competence_month
        FROM network.partner_access_tokens pat
        JOIN network.partner_units pu ON pu.environment=pat.environment AND pu.id=pat.partner_unit_id
        CROSS JOIN LATERAL generate_series(
          date_trunc('month',(SELECT min(c.starts_on) FROM network.partner_collaborator_compensation c
            WHERE c.environment=pat.environment AND c.token_id=pat.id))::date,
          (v_current-interval '1 month')::date,interval '1 month') month_start
       WHERE pat.environment=p_environment AND pat.role='funcionario'
    )
    SELECT c.* FROM candidates c
      CROSS JOIN LATERAL finance.partner_payroll_compensation_at_close(
        p_environment,c.partner_unit_id,c.token_id,c.competence_month) cfg
    WHERE (cfg.monthly_salary>0 OR cfg.benefit_amount>0)
      AND NOT EXISTS (SELECT 1 FROM finance.partner_staff_commission_periods period
        WHERE period.environment=p_environment AND period.token_id=c.token_id
          AND period.settlement_frequency='monthly' AND period.competence_month=c.competence_month)
    ORDER BY c.competence_month,c.token_id
  LOOP
    INSERT INTO finance.partner_staff_commission_periods
      (environment,partner_unit_id,unit_id,token_id,competence_month,
       settlement_frequency,period_start,period_end,sales_count,gross_sales,
       earned_amount,adjustment_amount,payable_amount,payable_id,closed_at)
    VALUES (p_environment,v_row.partner_unit_id,v_row.unit_id,v_row.token_id,
      v_row.competence_month,'monthly',v_row.competence_month,
      (v_row.competence_month+interval '1 month'-interval '1 day')::date,
      0,0,0,0,0,NULL,p_now)
    ON CONFLICT (environment,token_id,settlement_frequency,period_start) DO NOTHING;
    IF FOUND THEN v_created:=v_created+1; END IF;
  END LOOP;
  RETURN jsonb_build_object('environment',p_environment,'current_month',v_current,
    'periods_created',v_created);
END;
$function$;

REVOKE ALL ON FUNCTION finance.prepare_partner_payroll_period() FROM PUBLIC;
REVOKE ALL ON FUNCTION finance.sync_partner_commission_to_payroll() FROM PUBLIC;
REVOKE ALL ON FUNCTION finance.run_partner_staff_payroll_seed(env_t,timestamptz) FROM PUBLIC;

COMMIT;
