BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

-- O operador continua sendo o login que registrou a venda e pode recuperá-la.
-- O vendedor é opcional e afeta somente o crédito comercial da equipe.
ALTER TABLE network.partner_token_permissions
  ADD COLUMN allow_atribuir_vendas BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE commerce.partner_orders
  ADD COLUMN seller_token_id UUID REFERENCES network.partner_access_tokens(id),
  ADD COLUMN sale_request_hash TEXT;

COMMENT ON COLUMN network.partner_token_permissions.allow_atribuir_vendas IS
  'O dono autoriza este vínculo a indicar outro vendedor, desde que também tenha acesso a vendas.';
COMMENT ON COLUMN commerce.partner_orders.seller_token_id IS
  'Vendedor indicado na venda local. Sem indicação, o crédito comercial continua com operator_token_id.';
COMMENT ON COLUMN commerce.partner_orders.operator_token_id IS
  'Login que operou a venda. Preserva autoria, auditoria e recuperação mesmo quando há vendedor indicado.';
COMMENT ON COLUMN commerce.partner_orders.sale_request_hash IS
  'Resumo da tentativa de venda para conferir reenvios. Nulo em pedidos anteriores e outros fluxos.';

-- A sessão da aplicação fornece o operador e withPartnerContext delimita a loja.
-- A mesma consulta determina quem aparece na lista e quem pode receber a venda.
CREATE OR REPLACE FUNCTION network.partner_sale_sellers(
  p_environment TEXT, p_operator_token_id UUID
)
RETURNS TABLE(id UUID, name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path=pg_catalog
AS $function$
  SELECT seller.id,
         COALESCE(NULLIF(btrim(seller.label),''),'Colaborador')::text
  FROM network.partner_units pu
  JOIN network.partners p ON p.id=pu.partner_id AND p.environment=pu.environment
  JOIN network.partner_access_tokens actor
    ON actor.partner_unit_id=pu.id AND actor.environment=pu.environment
   AND actor.id=p_operator_token_id AND actor.revoked_at IS NULL
  LEFT JOIN network.partner_token_permissions ap
    ON ap.token_id=actor.id AND ap.environment=pu.environment AND ap.partner_unit_id=pu.id
  JOIN network.partner_access_tokens seller
    ON seller.partner_unit_id=pu.id AND seller.environment=pu.environment
   AND seller.role='funcionario' AND seller.revoked_at IS NULL
  JOIN network.partner_token_permissions sp
    ON sp.token_id=seller.id AND sp.environment=pu.environment AND sp.partner_unit_id=pu.id
   AND sp.allow_vendas
  WHERE pu.id=network.current_partner_unit() AND pu.environment=p_environment
    AND pu.status='active' AND pu.deleted_at IS NULL
    AND p.status='active' AND p.deleted_at IS NULL
    AND (actor.role='owner' OR (actor.role='funcionario' AND ap.allow_vendas AND ap.allow_atribuir_vendas))
    AND seller.id<>actor.id
    AND (actor.person_id IS NULL OR actor.person_id IS DISTINCT FROM seller.person_id)
    AND (actor.person_id IS NULL OR EXISTS (
      SELECT 1 FROM network.partner_people a WHERE a.id=actor.person_id
        AND a.environment=pu.environment AND a.revoked_at IS NULL))
    AND (seller.person_id IS NULL OR EXISTS (
      SELECT 1 FROM network.partner_people s WHERE s.id=seller.person_id
        AND s.environment=pu.environment AND s.revoked_at IS NULL))
  ORDER BY 2,1;
$function$;

REVOKE ALL ON FUNCTION network.partner_sale_sellers(text,uuid) FROM PUBLIC;
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='farejador_partner_app') THEN
    GRANT EXECUTE ON FUNCTION network.partner_sale_sellers(text,uuid) TO farejador_partner_app;
  END IF;
END;
$grant$;

CREATE OR REPLACE FUNCTION commerce.guard_partner_sale_seller()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog
AS $function$
DECLARE
  v_unit UUID := network.current_partner_unit();
BEGIN
  IF TG_OP='UPDATE' AND OLD.seller_token_id IS NOT NULL THEN
    IF (NEW.operator_token_id, NEW.seller_token_id, NEW.environment, NEW.unit_id)
       IS DISTINCT FROM (OLD.operator_token_id, OLD.seller_token_id, OLD.environment, OLD.unit_id) THEN
      RAISE EXCEPTION 'partner_sale_seller_immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.seller_token_id IS NULL THEN RETURN NEW; END IF;

  -- A 0137 cria o pedido e seus itens. O primeiro carimbo de operador, na mesma
  -- transação, é a única oportunidade de indicar o vendedor. Não há troca posterior.
  IF TG_OP<>'UPDATE' OR OLD.operator_token_id IS NOT NULL
     OR OLD.created_at IS DISTINCT FROM transaction_timestamp() THEN
    RAISE EXCEPTION 'partner_sale_seller_immutable';
  END IF;
  IF NEW.fulfillment_mode<>'pickup' OR NEW.awaiting_pickup OR NEW.retrieved_at IS NOT NULL
     OR NEW.deleted_at IS NOT NULL OR NEW.status NOT IN ('confirmed','paid')
     OR COALESCE(NEW.source_tag,'') NOT IN ('porta','walkin_balcao','walkin_telefone','outro')
     OR lower(btrim(COALESCE(NEW.payment_method,''))) IN ('','a receber') THEN
    RAISE EXCEPTION 'partner_sale_seller_ineligible';
  END IF;

  -- O bloqueio compartilhado permite vendas simultâneas. A autorização é relida
  -- depois das travas para considerar revogações concorrentes até o commit.
  PERFORM 1 FROM network.partner_units pu
    JOIN network.partners p ON p.id=pu.partner_id AND p.environment=pu.environment
   WHERE pu.id=v_unit AND pu.environment=NEW.environment AND pu.unit_id=NEW.unit_id
   FOR SHARE OF pu,p;
  IF NOT FOUND OR NEW.operator_token_id IS NULL THEN
    RAISE EXCEPTION 'partner_sale_seller_forbidden';
  END IF;
  PERFORM 1 FROM network.partner_access_tokens t
   WHERE t.partner_unit_id=v_unit AND t.environment=NEW.environment
     AND t.id IN (NEW.operator_token_id, NEW.seller_token_id)
   ORDER BY t.id FOR SHARE;
  PERFORM 1 FROM network.partner_people person
    JOIN network.partner_access_tokens t ON t.person_id=person.id AND t.environment=person.environment
   WHERE t.partner_unit_id=v_unit AND t.environment=NEW.environment
     AND t.id IN (NEW.operator_token_id, NEW.seller_token_id)
   ORDER BY person.id FOR SHARE OF person;
  PERFORM 1 FROM network.partner_token_permissions perm
   WHERE perm.partner_unit_id=v_unit AND perm.environment=NEW.environment
     AND perm.token_id IN (NEW.operator_token_id, NEW.seller_token_id)
   ORDER BY perm.token_id FOR SHARE;

  IF NOT EXISTS (
    SELECT 1 FROM network.partner_sale_sellers(NEW.environment,NEW.operator_token_id) s
     WHERE s.id=NEW.seller_token_id
  ) THEN
    RAISE EXCEPTION 'partner_sale_seller_forbidden';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION commerce.guard_partner_sale_seller() FROM PUBLIC;
CREATE TRIGGER partner_sale_seller_guard
BEFORE INSERT OR UPDATE OF operator_token_id,seller_token_id,unit_id,environment
ON commerce.partner_orders FOR EACH ROW EXECUTE FUNCTION commerce.guard_partner_sale_seller();

-- 0154: o carimbo de operador continua disparando o gatilho após a inclusão dos itens.
-- A regra, o crédito e a reversão seguem o vendedor indicado quando presente.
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
      JOIN network.partner_token_commission cc
        ON cc.token_id=pat.id AND cc.environment=pat.environment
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
  JOIN network.partner_token_commission cc ON cc.token_id=pat.id
    AND cc.environment=pat.environment AND cc.active AND cc.value>0
    AND cc.updated_at<=r.realized_at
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
