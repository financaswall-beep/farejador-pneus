-- 0316 - Consolidação opcional da folha mensal de um empregado do mesmo parceiro.
-- Sem backfill. Somente acordos expressos passam por este fluxo. Semanais seguem
-- o calendário independente. A suspensão de um login não encerra o contrato.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE network.partner_staff_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment env_t NOT NULL,
  partner_id uuid NOT NULL,
  person_id uuid NOT NULL REFERENCES network.partner_people(id),
  payer_token_id uuid NOT NULL REFERENCES network.partner_access_tokens(id),
  job_role text NOT NULL CHECK (job_role IN ('vendedor','gerente','estoque','entregador','colaborador')),
  starts_on date NOT NULL CHECK (extract(day FROM starts_on)=1),
  ends_on date CHECK (ends_on>=starts_on AND extract(day FROM ends_on+1)=1),
  base_salary numeric(14,2) NOT NULL CHECK (base_salary>0),
  benefits numeric(14,2) NOT NULL CHECK (benefits>=0),
  payment_day smallint NOT NULL CHECK (payment_day BETWEEN 1 AND 28),
  employment_type text NOT NULL,
  payment_method text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES network.partner_access_tokens(id),
  cancelled_at timestamptz,
  changed_by uuid REFERENCES network.partner_access_tokens(id),
  changed_at timestamptz,
  UNIQUE(environment,id),
  FOREIGN KEY (environment,partner_id) REFERENCES network.partners(environment,id),
  CHECK (ends_on IS NULL OR cancelled_at IS NULL)
);
CREATE INDEX contract_person ON network.partner_staff_contracts(environment,partner_id,person_id,starts_on)
  WHERE cancelled_at IS NULL;

CREATE TABLE network.partner_staff_contract_members (
  environment env_t NOT NULL,
  contract_id uuid NOT NULL,
  token_id uuid NOT NULL REFERENCES network.partner_access_tokens(id),
  partner_unit_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  PRIMARY KEY (environment,contract_id,token_id),
  UNIQUE (environment,contract_id,partner_unit_id),
  FOREIGN KEY (environment,contract_id) REFERENCES network.partner_staff_contracts(environment,id),
  FOREIGN KEY (environment,partner_unit_id) REFERENCES network.partner_units(environment,id),
  FOREIGN KEY (environment,unit_id) REFERENCES core.units(environment,id)
);
CREATE INDEX contract_staff_by_token ON network.partner_staff_contract_members(environment,token_id);
ALTER TABLE network.partner_staff_contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE network.partner_staff_contract_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON network.partner_staff_contracts,network.partner_staff_contract_members FROM PUBLIC,farejador_partner_app;
CREATE TRIGGER immutable_contract_member BEFORE UPDATE OR DELETE ON network.partner_staff_contract_members
  FOR EACH ROW EXECUTE FUNCTION finance.guard_partner_payroll_fact();

-- A pessoa é o ponto de serialização já empregado pela proteção da pagadora (0312).
-- Uma alteração em um contrato existente só pode ser cancelamento ou data final.
CREATE FUNCTION network.guard_partner_staff_contract()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'contract_immutable'; END IF;
  IF TG_OP='UPDATE' AND (
    OLD.cancelled_at IS NOT NULL OR OLD.ends_on IS NOT NULL OR
    (to_jsonb(NEW)-ARRAY['ends_on','cancelled_at','changed_by','changed_at']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['ends_on','cancelled_at','changed_by','changed_at'])
  ) THEN RAISE EXCEPTION 'contract_immutable'; END IF;
  PERFORM 1 FROM network.partner_people WHERE environment=NEW.environment AND id=NEW.person_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'contract_unavailable'; END IF;
  IF TG_OP='INSERT' AND NOT EXISTS (
    SELECT FROM network.partner_access_tokens t
    JOIN network.partner_units u ON u.environment=t.environment AND u.id=t.partner_unit_id
     WHERE t.environment=NEW.environment AND t.id=NEW.payer_token_id AND t.role='funcionario'
       AND t.person_id=NEW.person_id AND u.partner_id=NEW.partner_id
       AND t.revoked_at IS NULL AND t.access_suspended_at IS NULL
  ) THEN RAISE EXCEPTION 'contract_unavailable'; END IF;
  IF NEW.cancelled_at IS NULL AND EXISTS (
    SELECT FROM network.partner_staff_contracts c
     WHERE c.environment=NEW.environment AND c.person_id=NEW.person_id AND c.partner_id=NEW.partner_id
       AND c.cancelled_at IS NULL AND c.id<>NEW.id
       AND daterange(c.starts_on,c.ends_on,'[]') && daterange(NEW.starts_on,NEW.ends_on,'[]')
  ) THEN RAISE EXCEPTION 'contract_conflict'; END IF;
  IF TG_OP='UPDATE' AND EXISTS (
    SELECT FROM finance.partner_staff_commission_periods p WHERE p.environment=NEW.environment
      AND p.contract_id=NEW.id AND (NEW.cancelled_at IS NOT NULL OR p.competence_month>NEW.ends_on)
  ) THEN RAISE EXCEPTION 'payroll_period_closed'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_staff_contract BEFORE INSERT OR UPDATE OR DELETE ON network.partner_staff_contracts
  FOR EACH ROW EXECUTE FUNCTION network.guard_partner_staff_contract();


-- O emissor deve continuar dono nas unidades na confirmação da transação.
-- Esta checagem inclui o vínculo efetivo da pessoa, empresa e pagadora.
CREATE FUNCTION network.guard_contract_members()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE v_covered integer; v_valid integer; v_has_payer boolean;
BEGIN
  SELECT count(*),count(*) FILTER (WHERE EXISTS (
    SELECT FROM network.partner_access_tokens t
    JOIN network.partner_units u ON u.environment=t.environment AND u.id=t.partner_unit_id
    JOIN network.partner_access_tokens actor ON actor.environment=t.environment AND actor.id=NEW.created_by
    JOIN network.partner_access_tokens own ON own.environment=actor.environment AND own.person_id=actor.person_id
       AND own.partner_unit_id=u.id AND own.role='owner'
    WHERE t.environment=m.environment AND t.id=m.token_id AND t.partner_unit_id=m.partner_unit_id
      AND u.unit_id=m.unit_id AND u.partner_id=NEW.partner_id AND u.status='active' AND u.deleted_at IS NULL
      AND t.person_id=NEW.person_id AND t.role='funcionario'
      AND t.revoked_at IS NULL AND t.access_suspended_at IS NULL
      AND actor.role='owner' AND actor.revoked_at IS NULL AND actor.access_suspended_at IS NULL
      AND own.revoked_at IS NULL AND own.access_suspended_at IS NULL
  )),bool_or(m.token_id=NEW.payer_token_id)
    INTO v_covered,v_valid,v_has_payer FROM network.partner_staff_contract_members m
   WHERE m.environment=NEW.environment AND m.contract_id=NEW.id;
  IF v_covered<2 OR v_valid<>v_covered OR NOT v_has_payer THEN
    RAISE EXCEPTION 'contract_unavailable';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION network.guard_contract_members() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER validate_contract_members AFTER INSERT ON network.partner_staff_contracts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION network.guard_contract_members();

-- Rejeita versões incompatíveis com a remuneração conferida. Um reajuste começa
-- na competência seguinte ao fim do acordo. Nenhum valor preexistente é alterado.
CREATE FUNCTION network.guard_contract_compensation()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS (
    SELECT FROM network.partner_access_tokens t
    JOIN network.partner_units u ON u.environment=t.environment AND u.id=t.partner_unit_id
    JOIN network.partner_staff_contracts c
      ON c.environment=t.environment AND c.partner_id=u.partner_id AND c.person_id=t.person_id
    WHERE t.environment=NEW.environment AND t.id=NEW.token_id AND c.cancelled_at IS NULL
      AND (c.ends_on IS NULL OR NEW.starts_on<=c.ends_on)
      AND (c.ends_on IS NULL OR c.ends_on>=(now() AT TIME ZONE 'America/Sao_Paulo')::date)
      AND (t.id=c.payer_token_id OR NEW.base_salary>0 OR EXISTS (
         SELECT FROM jsonb_array_elements(NEW.benefits) b
          WHERE coalesce((b->>'active')::boolean,true) AND (b->>'amount')::numeric>0))
  ) THEN RAISE EXCEPTION 'payroll_payer_conflict'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_contract_compensation BEFORE INSERT OR UPDATE ON network.partner_collaborator_compensation
  FOR EACH ROW EXECUTE FUNCTION network.guard_contract_compensation();
REVOKE ALL ON FUNCTION network.guard_contract_compensation(),network.guard_partner_staff_contract() FROM PUBLIC;

ALTER TABLE finance.partner_staff_commission_periods ADD COLUMN contract_id uuid;
ALTER TABLE finance.partner_staff_commission_periods ADD CONSTRAINT shared_period_member
  FOREIGN KEY (environment,contract_id,token_id) REFERENCES network.partner_staff_contract_members(environment,contract_id,token_id);
CREATE INDEX contract_period ON finance.partner_staff_commission_periods(environment,contract_id,competence_month)
  WHERE contract_id IS NOT NULL;

-- A folha avulsa (0312) segue idêntica. Um acordo gera um único item na
-- pagadora. As filiais mantêm seus períodos locais sem dívida própria.
DROP TRIGGER partner_payroll_prepare ON finance.partner_staff_commission_periods;
CREATE TRIGGER partner_payroll_prepare BEFORE INSERT ON finance.partner_staff_commission_periods
  FOR EACH ROW WHEN (NEW.contract_id IS NULL) EXECUTE FUNCTION finance.prepare_partner_payroll_period();
DROP TRIGGER partner_commission_period_to_payroll ON finance.partner_staff_commission_periods;
CREATE TRIGGER partner_commission_period_to_payroll AFTER INSERT ON finance.partner_staff_commission_periods
  FOR EACH ROW WHEN (NEW.contract_id IS NULL) EXECUTE FUNCTION finance.sync_partner_commission_to_payroll();

CREATE FUNCTION finance.partner_has_monthly_contract(p_env env_t,p_token uuid,p_month date)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM network.partner_staff_contract_members m
    JOIN network.partner_staff_contracts c ON c.environment=m.environment AND c.id=m.contract_id
    WHERE m.environment=p_env AND m.token_id=p_token AND c.cancelled_at IS NULL
      AND c.starts_on<=p_month AND (c.ends_on IS NULL OR c.ends_on>=p_month)
  );
$$;
REVOKE ALL ON FUNCTION finance.partner_has_monthly_contract(env_t,uuid,date) FROM PUBLIC;

-- Chamado após capturar vendas e estornos da 0310 e antes de gerar qualquer
-- título local. O bloqueio do ciclo serializa cadastro, cancelamento e execução.
CREATE FUNCTION finance.close_partner_staff_contracts(p_env env_t,p_now timestamptz)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  v_month date:=date_trunc('month',p_now AT TIME ZONE 'America/Sao_Paulo')::date;
  c record; u record; sale record; adj record; v_commission numeric(14,2); v_net numeric(14,2);
  v_payable uuid; v_period uuid; v_payroll uuid; v_total numeric(14,2); v_count integer:=0;
BEGIN
  FOR c IN
    SELECT s.*,m::date AS competence
      FROM network.partner_staff_contracts s
      CROSS JOIN LATERAL generate_series(s.starts_on::timestamp,
        least(s.ends_on,v_month-1)::timestamp,interval '1 month') m
     WHERE s.environment=p_env AND s.cancelled_at IS NULL
       AND NOT EXISTS (SELECT FROM finance.partner_staff_commission_periods p
         WHERE p.environment=p_env AND p.contract_id=s.id AND p.competence_month=m::date)
     ORDER BY m,s.id
  LOOP
    -- Uma mudança cadastral ou transferência de unidade exige conferência.
    -- Não emitir títulos locais substitutos nem mover valores a outro empregador.
    IF NOT EXISTS (SELECT FROM network.partner_staff_contract_members t
       WHERE t.environment=p_env AND t.contract_id=c.id AND t.token_id=c.payer_token_id)
       OR EXISTS (
        SELECT FROM network.partner_staff_contract_members t
        JOIN network.partner_units pu ON pu.environment=t.environment AND pu.id=t.partner_unit_id
        JOIN network.partner_access_tokens pat ON pat.environment=t.environment AND pat.id=t.token_id
        WHERE t.environment=p_env AND t.contract_id=c.id AND
          (pu.partner_id<>c.partner_id OR pu.unit_id<>t.unit_id OR pat.partner_unit_id<>pu.id
           OR pat.person_id IS DISTINCT FROM c.person_id OR pat.role<>'funcionario')
       ) THEN CONTINUE; END IF;
    v_commission:=0;
    FOR u IN
      SELECT m.*,m.token_id=c.payer_token_id AS payer,
             coalesce(nullif(btrim(t.label),''),nullif(btrim(t.login_username),''),'Funcionário') AS beneficiary
        FROM network.partner_staff_contract_members m
        JOIN network.partner_access_tokens t ON t.id=m.token_id AND t.environment=m.environment
       WHERE m.environment=p_env AND m.contract_id=c.id
       ORDER BY payer,m.token_id
    LOOP
      -- Trava e captura as chaves exatas. Uma venda concorrente não é marcada
      -- como liquidada sem ter participado do demonstrativo.
      WITH facts AS (
        SELECT id,gross_amount,commission_amount FROM finance.partner_staff_commission_entries
         WHERE environment=p_env AND token_id=u.token_id AND partner_unit_id=u.partner_unit_id AND unit_id=u.unit_id
           AND status='earned' AND settlement_frequency='monthly' AND settlement_period_id IS NULL
           AND competence_month<=c.competence
           AND (competence_month>=c.starts_on OR finance.partner_has_monthly_contract(p_env,u.token_id,competence_month))
         ORDER BY id FOR UPDATE
      )
      SELECT array_agg(id) ids,count(*)::int n,coalesce(sum(gross_amount),0) gross,
             coalesce(sum(commission_amount),0) earned INTO sale FROM facts;
      WITH facts AS (
        SELECT id,amount FROM finance.partner_staff_commission_adjustments
         WHERE environment=p_env AND token_id=u.token_id AND partner_unit_id=u.partner_unit_id AND unit_id=u.unit_id
           AND settlement_frequency='monthly' AND settlement_period_id IS NULL
           AND competence_month<=c.competence
           AND (competence_month>=c.starts_on OR finance.partner_has_monthly_contract(p_env,u.token_id,competence_month))
         ORDER BY id FOR UPDATE
      )
      SELECT array_agg(id) ids,coalesce(sum(amount),0) amount INTO adj FROM facts;
      v_net:=sale.earned+adj.amount;
      -- Mesma regra da 0310. Débito não abate fixo ou comissão de outra unidade.
      -- Se não há saldo local suficiente, os fatos ficam para o próximo ciclo.
      IF v_net<0 THEN
        v_net:=0; sale.n:=0; sale.gross:=0; sale.earned:=0; sale.ids:=NULL;
        adj.amount:=0; adj.ids:=NULL;
      END IF;
      v_commission:=v_commission+v_net;
      v_total:=0; v_payable:=NULL;
      IF u.payer THEN
        v_total:=c.base_salary+c.benefits+v_commission;
        INSERT INTO finance.partner_payables
          (environment,unit_id,counterparty_name,description,category,amount,due_date,status,notes,
           idempotency_key,created_by,competence_month)
        VALUES (p_env,u.unit_id,u.beneficiary,'Folha compartilhada - '||to_char(c.competence,'MM/YYYY'),
          'employee',v_total,(c.competence+interval '1 month')::date+c.payment_day-1,'open',
          'Salário, benefícios e comissões mensais das unidades do contrato.',
          'staff-contract:'||c.id::text||':'||to_char(c.competence,'YYYY-MM'),
          'system:monthly-rollover',c.competence) RETURNING id INTO v_payable;
      END IF;
      INSERT INTO finance.partner_staff_commission_periods
        (environment,partner_unit_id,unit_id,token_id,competence_month,settlement_frequency,period_start,period_end,
         sales_count,gross_sales,earned_amount,adjustment_amount,payable_amount,payable_id,closed_at,contract_id)
      VALUES (p_env,u.partner_unit_id,u.unit_id,u.token_id,c.competence,'monthly',c.competence,
        (c.competence+interval '1 month - 1 day')::date,sale.n,sale.gross,sale.earned,adj.amount,
        v_total,v_payable,p_now,c.id) RETURNING id INTO v_period;
      UPDATE finance.partner_staff_commission_entries SET settlement_period_id=v_period
       WHERE environment=p_env AND token_id=u.token_id AND id=ANY(sale.ids);
      UPDATE finance.partner_staff_commission_adjustments SET settlement_period_id=v_period
       WHERE environment=p_env AND token_id=u.token_id AND id=ANY(adj.ids);
      IF u.payer THEN
        INSERT INTO finance.partner_payroll_periods
          (environment,partner_unit_id,unit_id,competence_month,closed_at,closed_by)
        VALUES (p_env,u.partner_unit_id,u.unit_id,c.competence,p_now,'system:monthly-rollover')
        ON CONFLICT (environment,partner_unit_id,competence_month) DO NOTHING;
        SELECT id INTO v_payroll FROM finance.partner_payroll_periods
         WHERE environment=p_env AND partner_unit_id=u.partner_unit_id AND competence_month=c.competence;
        INSERT INTO finance.partner_payroll_items
          (environment,payroll_period_id,commission_period_id,token_id,base_salary,benefits,
           commission_amount,total_due,payable_id,calculation)
        VALUES (p_env,v_payroll,v_period,u.token_id,c.base_salary,c.benefits,v_commission,v_total,v_payable,
          jsonb_build_object('source','partner_staff_contracts','contract_id',c.id,'frequency','monthly',
            'job_role',c.job_role,'employment_type',c.employment_type,'payment_method',c.payment_method));
        v_count:=v_count+1;
      END IF;
    END LOOP;
  END LOOP;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION finance.close_partner_staff_contracts(env_t,timestamptz) FROM PUBLIC;


-- 0310 com duas extensões. Acordos após a captura de estornos e antes dos
-- títulos locais, e exclusão dos meses cobertos do laço mensal individual.
-- A rotina de fechamento semanal mantém as regras da 0310.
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

  v_payables:=finance.close_partner_staff_contracts(p_environment,p_now);
  v_closed:=v_payables;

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
    ) monthly_buckets
    WHERE NOT finance.partner_has_monthly_contract(p_environment,token_id,competence_month)
    ORDER BY competence_month,token_id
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


-- 0312 preservada, exceto pelos meses expressamente cobertos por contrato.
-- Mesmo se o seed for chamado separadamente, não emite o salário avulso.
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
      AND NOT finance.partner_has_monthly_contract(p_environment,c.token_id,c.competence_month)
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

COMMIT;
