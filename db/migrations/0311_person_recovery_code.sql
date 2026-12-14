-- Um código de reserva por conta pessoal. A validade acompanha a credencial,
-- inclusive quando um administrador altera uma conta de vínculo exclusivo.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE network.partner_people
  ADD COLUMN recovery_code_hash text,
  ADD COLUMN recovery_code_expires_at timestamptz,
  ADD CONSTRAINT partner_people_recovery_code_check CHECK (
    (recovery_code_hash IS NULL AND recovery_code_expires_at IS NULL)
    OR (recovery_code_hash IS NOT NULL AND recovery_code_hash ~ '^[0-9a-f]{64}$'
        AND recovery_code_expires_at IS NOT NULL AND password_hash IS NOT NULL AND revoked_at IS NULL)
  ) NOT VALID;

COMMENT ON COLUMN network.partner_people.recovery_code_hash IS
  'SHA-256 de um código pessoal de reserva aleatório, de uso único. A emissão substitui o código anterior.';

CREATE FUNCTION network.clear_person_recovery_code() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  NEW.recovery_code_hash := NULL;
  NEW.recovery_code_expires_at := NULL;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION network.clear_person_recovery_code() FROM PUBLIC;

CREATE TRIGGER clear_person_recovery_code
  BEFORE UPDATE OF password_hash, username, revoked_at ON network.partner_people
  FOR EACH ROW WHEN (OLD.password_hash IS DISTINCT FROM NEW.password_hash
                 OR OLD.username IS DISTINCT FROM NEW.username
                 OR OLD.revoked_at IS DISTINCT FROM NEW.revoked_at)
  EXECUTE FUNCTION network.clear_person_recovery_code();

COMMIT;
