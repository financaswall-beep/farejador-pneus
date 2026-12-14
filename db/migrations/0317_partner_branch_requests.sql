-- Filial local da mesma empresa. O padrão da 0165 para outros cadastros é preservado.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE network.partner_branch_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment env_t NOT NULL,
  partner_id uuid NOT NULL,
  source_unit_id uuid NOT NULL,
  partner_unit_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reviewed_at timestamptz,
  CHECK (source_unit_id<>partner_unit_id),
  CHECK ((status='pending')=(reviewed_at IS NULL)),
  CHECK ((status='rejected' AND reason IS NOT NULL AND length(trim(reason)) BETWEEN 3 AND 300)
         OR (status<>'rejected' AND reason IS NULL)),
  UNIQUE (environment,partner_unit_id),
  UNIQUE (environment,partner_id,idempotency_key),
  UNIQUE (environment,partner_id,request_hash),
  FOREIGN KEY (environment,partner_id) REFERENCES network.partners(environment,id),
  FOREIGN KEY (environment,source_unit_id) REFERENCES network.partner_units(environment,id),
  FOREIGN KEY (environment,partner_unit_id) REFERENCES network.partner_units(environment,id)
);
CREATE INDEX partner_branch_queue ON network.partner_branch_requests(environment,status,created_at DESC);
ALTER TABLE network.partner_branch_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON network.partner_branch_requests FROM PUBLIC, farejador_partner_app;
CREATE TRIGGER env_immutable_branch_requests
  BEFORE UPDATE OF environment ON network.partner_branch_requests
  FOR EACH ROW EXECUTE FUNCTION ops.enforce_environment_immutable();

-- A chave antiga da Matriz não substitui a aprovação da nova filial.
CREATE FUNCTION network.guard_branch_activation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT FROM network.partner_branch_requests b
              WHERE b.environment=NEW.environment AND b.partner_unit_id=NEW.id
                AND (b.status<>'approved' OR b.partner_id<>NEW.partner_id)) THEN
    RAISE EXCEPTION 'branch_approval_required' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION network.guard_branch_activation() FROM PUBLIC;
CREATE TRIGGER guard_branch_activation
  BEFORE UPDATE OF accepts_network_orders,partner_id ON network.partner_units
  FOR EACH ROW WHEN (NEW.accepts_network_orders)
  EXECUTE FUNCTION network.guard_branch_activation();

-- O portal restrito não recebe SELECT nas solicitações. Só pedidos novos de origem
-- 2W da filial passam por esta trava. Histórico, baixa e venda de balcão continuam.
CREATE FUNCTION network.guard_branch_network_sale() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS (
    SELECT FROM network.partner_units pu
      JOIN network.partner_branch_requests b
        ON b.environment=pu.environment AND b.partner_unit_id=pu.id
     WHERE pu.environment=NEW.environment AND pu.unit_id=NEW.unit_id
       AND (NOT pu.accepts_network_orders OR b.status<>'approved' OR b.partner_id<>pu.partner_id)
  ) THEN
    RAISE EXCEPTION 'partner_sale_source_forbidden' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION network.guard_branch_network_sale() FROM PUBLIC;
CREATE TRIGGER guard_branch_network_sale
  BEFORE INSERT OR UPDATE OF unit_id,source_tag ON commerce.partner_orders
  FOR EACH ROW WHEN (NEW.source_tag='2w')
  EXECUTE FUNCTION network.guard_branch_network_sale();

COMMIT;
