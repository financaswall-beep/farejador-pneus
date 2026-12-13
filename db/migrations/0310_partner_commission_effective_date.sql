-- A data da efetivação define a regra da equipe, inclusive quando o fechamento
-- recompõe uma venda. Não reescreve nenhum lançamento, período ou conta.
BEGIN;

CREATE OR REPLACE FUNCTION finance.partner_staff_commission_at(
  p_environment env_t, p_token_id uuid, p_at timestamptz
)
RETURNS TABLE (
  partner_unit_id uuid, token_id uuid, kind text, value numeric, active boolean,
  starts_on date, itemized boolean, item_rules jsonb, settlement_frequency text
)
LANGUAGE sql STABLE STRICT
SET search_path=pg_catalog,public
AS $function$
  -- Primeiro escolhe a última versão conhecida na venda. Filtrar por active
  -- aqui reativaria indevidamente a versão anterior a uma suspensão.
  (SELECT h.partner_unit_id,h.token_id,h.kind,h.value,h.active,h.starts_on,
          h.itemized,h.item_rules,h.settlement_frequency
     FROM network.partner_token_commission_history h
    WHERE h.environment=p_environment AND h.token_id=p_token_id
      AND h.starts_on<=(p_at AT TIME ZONE 'America/Sao_Paulo')::date
      AND h.updated_at<=p_at
    ORDER BY h.starts_on DESC LIMIT 1)
  UNION ALL
  -- Compatibilidade exclusiva dos cadastros sem histórico. A tabela simples
  -- também espelha agendamentos e, nesses casos, não determina a vigência.
  SELECT c.partner_unit_id,c.token_id,c.kind,c.value,c.active,
         (c.updated_at AT TIME ZONE 'America/Sao_Paulo')::date,
         c.itemized,c.item_rules,c.settlement_frequency
    FROM network.partner_token_commission c
   WHERE c.environment=p_environment AND c.token_id=p_token_id AND c.updated_at<=p_at
     AND NOT EXISTS (
       SELECT 1 FROM network.partner_token_commission_history h
        WHERE h.environment=p_environment AND h.token_id=p_token_id
     );
$function$;
REVOKE ALL ON FUNCTION finance.partner_staff_commission_at(env_t,uuid,timestamptz) FROM PUBLIC;

CREATE OR REPLACE FUNCTION finance.snapshot_partner_itemized_commission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog,public
AS $function$
DECLARE
  v_rule RECORD;
BEGIN
  SELECT * INTO v_rule FROM finance.partner_staff_commission_at(
    NEW.environment,NEW.token_id,NEW.realized_at
  ) WHERE partner_unit_id=NEW.partner_unit_id;
  IF v_rule.kind IS NULL OR NOT COALESCE(v_rule.active,false) THEN RETURN NEW; END IF;
  NEW.settlement_frequency := COALESCE(v_rule.settlement_frequency,'monthly');
  IF COALESCE(v_rule.itemized,false) THEN
    NEW.commission_itemized := true;
    NEW.commission_rules := v_rule.item_rules;
    NEW.commission_amount := finance.partner_itemized_commission(
      NEW.environment,NEW.partner_order_id,v_rule.item_rules);
  ELSE
    NEW.commission_itemized := false;
    NEW.commission_rules := '{}'::jsonb;
    NEW.commission_kind := v_rule.kind;
    NEW.commission_value := v_rule.value;
    NEW.commission_amount := CASE WHEN v_rule.kind='percent'
      THEN round(NEW.gross_amount*v_rule.value/100.0,2) ELSE v_rule.value END;
  END IF;
  RETURN NEW;
END;
$function$;

-- Usa o vendedor da venda atribuída, preservando o estorno e os ajustes da 0308.
CREATE OR REPLACE FUNCTION finance.record_partner_staff_commission_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog,public
AS $function$
DECLARE
  v_seller_id UUID := COALESCE(NEW.seller_token_id, NEW.operator_token_id);
  v_realized BOOLEAN;
  v_was_realized BOOLEAN := false;
  v_realized_at TIMESTAMPTZ;
  v_rule RECORD;
  v_entry RECORD;
BEGIN
  v_realized := NEW.status<>'cancelled' AND NEW.deleted_at IS NULL
    AND NOT (NEW.fulfillment_mode='delivery' AND NEW.delivery_status<>'delivered')
    AND NOT NEW.awaiting_pickup;
  IF TG_OP='UPDATE' THEN
    v_was_realized := OLD.status<>'cancelled' AND OLD.deleted_at IS NULL
      AND NOT (OLD.fulfillment_mode='delivery' AND OLD.delivery_status<>'delivered')
      AND NOT OLD.awaiting_pickup;
  END IF;

  IF v_realized AND (TG_OP='INSERT' OR NOT v_was_realized
      OR COALESCE(OLD.seller_token_id, OLD.operator_token_id) IS DISTINCT FROM v_seller_id)
     AND v_seller_id IS NOT NULL THEN
    v_realized_at := CASE WHEN NEW.fulfillment_mode='delivery'
      THEN COALESCE(NEW.delivered_at,clock_timestamp())
      ELSE COALESCE(NEW.retrieved_at,NEW.created_at,clock_timestamp()) END;

    SELECT pat.partner_unit_id,cc.kind,cc.value
      INTO v_rule
      FROM network.partner_access_tokens pat
      JOIN LATERAL finance.partner_staff_commission_at(pat.environment,pat.id,v_realized_at) cc
        ON cc.partner_unit_id=pat.partner_unit_id
     WHERE pat.id=v_seller_id
       AND pat.environment=NEW.environment
       AND pat.role='funcionario'
       AND cc.active AND cc.value>0
     LIMIT 1;

    IF v_rule.partner_unit_id IS NOT NULL THEN
      INSERT INTO finance.partner_staff_commission_entries
        (environment,partner_unit_id,unit_id,token_id,partner_order_id,
         competence_month,gross_amount,commission_kind,commission_value,
         commission_amount,realized_at)
      VALUES
        (NEW.environment,v_rule.partner_unit_id,NEW.unit_id,v_seller_id,
         NEW.id,date_trunc('month',v_realized_at AT TIME ZONE
           'America/Sao_Paulo')::date,
         COALESCE(NEW.total_amount,0),v_rule.kind,v_rule.value,
         CASE WHEN v_rule.kind='percent'
           THEN round(COALESCE(NEW.total_amount,0)*v_rule.value/100.0,2)
           ELSE v_rule.value END,
         v_realized_at)
      ON CONFLICT (environment,partner_order_id) DO NOTHING;
    END IF;
  END IF;

  IF TG_OP='UPDATE' AND v_was_realized AND NOT v_realized THEN
    SELECT * INTO v_entry
      FROM finance.partner_staff_commission_entries
     WHERE environment=NEW.environment AND partner_order_id=NEW.id
       AND status='earned'
     FOR UPDATE;
    IF v_entry.id IS NOT NULL THEN
      IF v_entry.settlement_period_id IS NOT NULL
         AND v_entry.commission_amount>0 THEN
        INSERT INTO finance.partner_staff_commission_adjustments
          (environment,partner_unit_id,unit_id,token_id,commission_entry_id,
           competence_month,amount,reason,occurred_at)
        VALUES
          (v_entry.environment,v_entry.partner_unit_id,v_entry.unit_id,
           v_entry.token_id,v_entry.id,
           date_trunc('month',clock_timestamp() AT TIME ZONE
             'America/Sao_Paulo')::date,
           -v_entry.commission_amount,'venda cancelada apos fechamento',
           clock_timestamp())
        ON CONFLICT (environment,commission_entry_id) DO NOTHING;
      END IF;
      UPDATE finance.partner_staff_commission_entries
         SET status='reversed',reversed_at=clock_timestamp(),
             reversal_reason='venda cancelada/desfeita'
       WHERE id=v_entry.id;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

-- 0174: a conciliação periódica usa o mesmo beneficiário do lançamento imediato.
CREATE OR REPLACE FUNCTION finance.run_partner_staff_commission_rollover(
  p_environment env_t,
  p_now TIMESTAMPTZ DEFAULT now()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog,public
AS $function$
DECLARE
  v_today DATE:=(p_now AT TIME ZONE 'America/Sao_Paulo')::date;
  v_current_month DATE:=date_trunc('month',v_today)::date;
  v_bucket RECORD; v_totals RECORD; v_counterparty TEXT;
  v_payable_id UUID; v_period_id UUID; v_closed INTEGER:=0;
  v_weekly_closed INTEGER:=0; v_payables INTEGER:=0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('partner-staff-commission:'||p_environment::text));

  WITH realized AS (
    SELECT po.*,COALESCE(po.seller_token_id,po.operator_token_id) AS beneficiary_id,
      CASE WHEN po.fulfillment_mode='delivery' THEN po.delivered_at
      ELSE COALESCE(po.retrieved_at,po.created_at) END realized_at
      FROM commerce.partner_orders po
     WHERE po.environment=p_environment AND COALESCE(po.seller_token_id,po.operator_token_id) IS NOT NULL
       AND po.status<>'cancelled' AND po.deleted_at IS NULL
       AND NOT (po.fulfillment_mode='delivery' AND po.delivery_status<>'delivered')
       AND NOT po.awaiting_pickup
  )
  INSERT INTO finance.partner_staff_commission_entries
    (environment,partner_unit_id,unit_id,token_id,partner_order_id,
     competence_month,gross_amount,commission_kind,commission_value,
     commission_amount,realized_at)
  SELECT r.environment,pat.partner_unit_id,r.unit_id,r.beneficiary_id,r.id,
    date_trunc('month',r.realized_at AT TIME ZONE 'America/Sao_Paulo')::date,
    COALESCE(r.total_amount,0),cc.kind,cc.value,
    CASE WHEN cc.kind='percent' THEN round(COALESCE(r.total_amount,0)*cc.value/100.0,2)
      ELSE cc.value END,r.realized_at
  FROM realized r
  JOIN network.partner_access_tokens pat ON pat.id=r.beneficiary_id
    AND pat.environment=r.environment AND pat.role='funcionario'
  JOIN LATERAL finance.partner_staff_commission_at(pat.environment,pat.id,r.realized_at) cc
    ON cc.partner_unit_id=pat.partner_unit_id AND cc.active AND cc.value>0
  WHERE r.realized_at<=p_now
    AND NOT EXISTS (
      SELECT 1 FROM finance.partner_staff_commission_entries e
       WHERE e.environment=r.environment AND e.partner_order_id=r.id
    )
    -- Uma venda ausente em período fechado exige conferência, nunca nova conta automática.
    AND NOT EXISTS (
      SELECT 1 FROM finance.partner_staff_commission_periods closed
       WHERE closed.environment=r.environment AND closed.token_id=pat.id
         AND closed.settlement_frequency=cc.settlement_frequency
         AND (r.realized_at AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN closed.period_start AND closed.period_end
    )
  ON CONFLICT (environment,partner_order_id) DO NOTHING;

  INSERT INTO finance.partner_staff_commission_adjustments
    (environment,partner_unit_id,unit_id,token_id,commission_entry_id,
     competence_month,amount,reason,occurred_at)
  SELECT ce.environment,ce.partner_unit_id,ce.unit_id,ce.token_id,ce.id,
    date_trunc('month',v_today)::date,-ce.commission_amount,
    'venda cancelada apos fechamento',p_now
  FROM finance.partner_staff_commission_entries ce
  JOIN commerce.partner_orders po ON po.environment=ce.environment
    AND po.id=ce.partner_order_id
  WHERE ce.environment=p_environment AND ce.status='earned'
    AND ce.settlement_period_id IS NOT NULL
    AND (po.status='cancelled' OR po.deleted_at IS NOT NULL
      OR (po.fulfillment_mode='delivery' AND po.delivery_status<>'delivered')
      OR po.awaiting_pickup)
  ON CONFLICT (environment,commission_entry_id) DO NOTHING;

  UPDATE finance.partner_staff_commission_entries ce
     SET status='reversed',reversed_at=p_now,reversal_reason='venda cancelada/desfeita'
    FROM commerce.partner_orders po
   WHERE ce.environment=p_environment AND po.environment=ce.environment
     AND po.id=ce.partner_order_id AND ce.status='earned'
     AND (po.status='cancelled' OR po.deleted_at IS NOT NULL
       OR (po.fulfillment_mode='delivery' AND po.delivery_status<>'delivered')
       OR po.awaiting_pickup);

  -- Fechamento mensal: somente fatos cuja regra congelada e mensal.
  FOR v_bucket IN
    SELECT DISTINCT token_id,partner_unit_id,unit_id,competence_month FROM (
      SELECT token_id,partner_unit_id,unit_id,competence_month
        FROM finance.partner_staff_commission_entries
       WHERE environment=p_environment AND status='earned'
         AND settlement_frequency='monthly' AND settlement_period_id IS NULL
         AND competence_month<v_current_month
      UNION ALL
      SELECT token_id,partner_unit_id,unit_id,competence_month
        FROM finance.partner_staff_commission_adjustments
       WHERE environment=p_environment AND settlement_frequency='monthly'
         AND settlement_period_id IS NULL AND competence_month<v_current_month
    ) monthly_buckets ORDER BY competence_month,token_id
  LOOP
    SELECT count(*)::int sales_count,COALESCE(sum(gross_amount),0)::numeric(14,2) gross_sales,
      COALESCE(sum(commission_amount),0)::numeric(14,2) earned_amount,
      COALESCE((SELECT sum(a.amount) FROM finance.partner_staff_commission_adjustments a
        WHERE a.environment=p_environment AND a.token_id=v_bucket.token_id
          AND a.settlement_frequency='monthly' AND a.settlement_period_id IS NULL
          AND a.competence_month<=v_bucket.competence_month),0)::numeric(14,2) adjustment_amount
      INTO v_totals
    FROM finance.partner_staff_commission_entries e
    WHERE e.environment=p_environment AND e.token_id=v_bucket.token_id
      AND e.status='earned' AND e.settlement_frequency='monthly'
      AND e.settlement_period_id IS NULL AND e.competence_month<=v_bucket.competence_month;
    IF round(v_totals.earned_amount+v_totals.adjustment_amount,2)<0 THEN CONTINUE; END IF;
    SELECT COALESCE(NULLIF(btrim(label),''),NULLIF(btrim(login_username),''),'Funcionario')
      INTO v_counterparty FROM network.partner_access_tokens
     WHERE id=v_bucket.token_id AND environment=p_environment;
    v_payable_id:=NULL;
    IF round(v_totals.earned_amount+v_totals.adjustment_amount,2)>0 THEN
      INSERT INTO finance.partner_payables
        (environment,unit_id,counterparty_name,description,category,amount,due_date,
         status,notes,idempotency_key,created_by,competence_month)
      VALUES (p_environment,v_bucket.unit_id,v_counterparty,
        'Comissao da equipe - '||to_char(v_bucket.competence_month,'MM/YYYY'),'employee',
        round(v_totals.earned_amount+v_totals.adjustment_amount,2),
        (v_bucket.competence_month+interval '1 month 4 days')::date,'open',
        'Fechamento automatico e imutavel por competencia.',
        'staff-commission:'||v_bucket.token_id::text||':'||to_char(v_bucket.competence_month,'YYYY-MM'),
        'system:monthly-rollover',v_bucket.competence_month)
      ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL
      DO UPDATE SET idempotency_key=EXCLUDED.idempotency_key RETURNING id INTO v_payable_id;
      v_payables:=v_payables+1;
    END IF;
    INSERT INTO finance.partner_staff_commission_periods
      (environment,partner_unit_id,unit_id,token_id,competence_month,
       settlement_frequency,period_start,period_end,sales_count,gross_sales,
       earned_amount,adjustment_amount,payable_amount,payable_id,closed_at)
    VALUES (p_environment,v_bucket.partner_unit_id,v_bucket.unit_id,v_bucket.token_id,
      v_bucket.competence_month,'monthly',v_bucket.competence_month,
      (v_bucket.competence_month+interval '1 month'-interval '1 day')::date,
      v_totals.sales_count,v_totals.gross_sales,v_totals.earned_amount,
      v_totals.adjustment_amount,round(v_totals.earned_amount+v_totals.adjustment_amount,2),
      v_payable_id,p_now)
    ON CONFLICT (environment,token_id,settlement_frequency,period_start) DO NOTHING
    RETURNING id INTO v_period_id;
    IF v_period_id IS NULL THEN RAISE EXCEPTION 'partner_staff_commission_period_conflict'; END IF;
    UPDATE finance.partner_staff_commission_entries SET settlement_period_id=v_period_id
     WHERE environment=p_environment AND token_id=v_bucket.token_id AND status='earned'
       AND settlement_frequency='monthly' AND settlement_period_id IS NULL
       AND competence_month<=v_bucket.competence_month;
    UPDATE finance.partner_staff_commission_adjustments SET settlement_period_id=v_period_id
     WHERE environment=p_environment AND token_id=v_bucket.token_id
       AND settlement_frequency='monthly' AND settlement_period_id IS NULL
       AND competence_month<=v_bucket.competence_month;
    v_closed:=v_closed+1; v_period_id:=NULL;
  END LOOP;

  -- Fechamento semanal: cada domingo-sabado vira uma conta de comissao pura.
  FOR v_bucket IN
    SELECT DISTINCT token_id,partner_unit_id,unit_id,period_start FROM (
      SELECT token_id,partner_unit_id,unit_id,
        ((realized_at AT TIME ZONE 'America/Sao_Paulo')::date
          - extract(dow FROM realized_at AT TIME ZONE 'America/Sao_Paulo')::int)::date period_start
      FROM finance.partner_staff_commission_entries
      WHERE environment=p_environment AND status='earned'
        AND settlement_frequency='weekly' AND settlement_period_id IS NULL
      UNION
      SELECT token_id,partner_unit_id,unit_id,
        ((occurred_at AT TIME ZONE 'America/Sao_Paulo')::date
          - extract(dow FROM occurred_at AT TIME ZONE 'America/Sao_Paulo')::int)::date
      FROM finance.partner_staff_commission_adjustments
      WHERE environment=p_environment AND settlement_frequency='weekly'
        AND settlement_period_id IS NULL
    ) weeks WHERE period_start+6<v_today ORDER BY period_start,token_id
  LOOP
    SELECT count(*)::int sales_count,COALESCE(sum(gross_amount),0)::numeric(14,2) gross_sales,
      COALESCE(sum(commission_amount),0)::numeric(14,2) earned_amount,
      COALESCE((SELECT sum(a.amount) FROM finance.partner_staff_commission_adjustments a
        WHERE a.environment=p_environment AND a.token_id=v_bucket.token_id
          AND a.settlement_frequency='weekly' AND a.settlement_period_id IS NULL
          AND (a.occurred_at AT TIME ZONE 'America/Sao_Paulo')::date>=v_bucket.period_start
          AND (a.occurred_at AT TIME ZONE 'America/Sao_Paulo')::date<v_bucket.period_start+7),0)::numeric(14,2) adjustment_amount
      INTO v_totals
    FROM finance.partner_staff_commission_entries e
    WHERE e.environment=p_environment AND e.token_id=v_bucket.token_id
      AND e.status='earned' AND e.settlement_frequency='weekly'
      AND e.settlement_period_id IS NULL
      AND (e.realized_at AT TIME ZONE 'America/Sao_Paulo')::date>=v_bucket.period_start
      AND (e.realized_at AT TIME ZONE 'America/Sao_Paulo')::date<v_bucket.period_start+7;
    IF round(v_totals.earned_amount+v_totals.adjustment_amount,2)<0 THEN CONTINUE; END IF;
    SELECT COALESCE(NULLIF(btrim(label),''),NULLIF(btrim(login_username),''),'Funcionario')
      INTO v_counterparty FROM network.partner_access_tokens
     WHERE id=v_bucket.token_id AND environment=p_environment;
    v_payable_id:=NULL;
    IF round(v_totals.earned_amount+v_totals.adjustment_amount,2)>0 THEN
      INSERT INTO finance.partner_payables
        (environment,unit_id,counterparty_name,description,category,amount,due_date,
         status,notes,idempotency_key,created_by,competence_month)
      VALUES (p_environment,v_bucket.unit_id,v_counterparty,
        'Comissao semanal - '||to_char(v_bucket.period_start,'DD/MM')||' a '||
          to_char(v_bucket.period_start+6,'DD/MM/YYYY'),'employee',
        round(v_totals.earned_amount+v_totals.adjustment_amount,2),v_bucket.period_start+7,
        'open','Comissao fechada de domingo a sabado.',
        'staff-commission-week:'||v_bucket.token_id::text||':'||v_bucket.period_start::text,
        'system:weekly-rollover',date_trunc('month',v_bucket.period_start)::date)
      ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL
      DO UPDATE SET idempotency_key=EXCLUDED.idempotency_key RETURNING id INTO v_payable_id;
      v_payables:=v_payables+1;
    END IF;
    INSERT INTO finance.partner_staff_commission_periods
      (environment,partner_unit_id,unit_id,token_id,competence_month,
       settlement_frequency,period_start,period_end,sales_count,gross_sales,
       earned_amount,adjustment_amount,payable_amount,payable_id,closed_at,closed_by)
    VALUES (p_environment,v_bucket.partner_unit_id,v_bucket.unit_id,v_bucket.token_id,
      date_trunc('month',v_bucket.period_start)::date,'weekly',v_bucket.period_start,
      v_bucket.period_start+6,v_totals.sales_count,v_totals.gross_sales,
      v_totals.earned_amount,v_totals.adjustment_amount,
      round(v_totals.earned_amount+v_totals.adjustment_amount,2),v_payable_id,p_now,
      'system:weekly-rollover')
    ON CONFLICT (environment,token_id,settlement_frequency,period_start) DO NOTHING
    RETURNING id INTO v_period_id;
    IF v_period_id IS NULL THEN RAISE EXCEPTION 'partner_staff_weekly_period_conflict'; END IF;
    UPDATE finance.partner_staff_commission_entries SET settlement_period_id=v_period_id
     WHERE environment=p_environment AND token_id=v_bucket.token_id AND status='earned'
       AND settlement_frequency='weekly' AND settlement_period_id IS NULL
       AND (realized_at AT TIME ZONE 'America/Sao_Paulo')::date>=v_bucket.period_start
       AND (realized_at AT TIME ZONE 'America/Sao_Paulo')::date<v_bucket.period_start+7;
    UPDATE finance.partner_staff_commission_adjustments SET settlement_period_id=v_period_id
     WHERE environment=p_environment AND token_id=v_bucket.token_id
       AND settlement_frequency='weekly' AND settlement_period_id IS NULL
       AND (occurred_at AT TIME ZONE 'America/Sao_Paulo')::date>=v_bucket.period_start
       AND (occurred_at AT TIME ZONE 'America/Sao_Paulo')::date<v_bucket.period_start+7;
    v_closed:=v_closed+1; v_weekly_closed:=v_weekly_closed+1; v_period_id:=NULL;
  END LOOP;
  RETURN jsonb_build_object('environment',p_environment,'current_month',v_current_month,
    'periods_closed',v_closed,'weekly_periods_closed',v_weekly_closed,
    'payables_created',v_payables);
END;
$function$;

COMMIT;
