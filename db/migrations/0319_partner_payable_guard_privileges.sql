-- A 0175 protege os títulos de comissão e salário, mas o portal restrito não
-- pode consultar os períodos salariais. Só o gatilho verifica essa origem.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER FUNCTION finance.guard_partner_staff_commission_payable()
  SECURITY DEFINER SET search_path = pg_catalog;

REVOKE EXECUTE ON FUNCTION finance.guard_partner_staff_commission_payable() FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['farejador_partner_app','partner_app','anon','authenticated'] LOOP
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION finance.guard_partner_staff_commission_payable() FROM %I',r);
    END IF;
  END LOOP;
END;
$$;
COMMIT;
