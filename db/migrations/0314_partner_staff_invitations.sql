-- O funcionário já identificado aceita o acesso na unidade de origem.
-- O aceite só cria o vínculo autorizado, sem nova senha, pessoa ou salário.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE network.partner_staff_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment env_t NOT NULL,
  partner_id uuid NOT NULL,
  source_unit_id uuid NOT NULL,
  target_unit_id uuid NOT NULL,
  staff_token_id uuid NOT NULL REFERENCES network.partner_access_tokens(id),
  staff_person_id uuid NOT NULL REFERENCES network.partner_people(id),
  owner_person_id uuid NOT NULL REFERENCES network.partner_people(id),
  source_owner_token_id uuid NOT NULL REFERENCES network.partner_access_tokens(id),
  target_owner_token_id uuid NOT NULL REFERENCES network.partner_access_tokens(id),
  job_role text NOT NULL CHECK (job_role IN ('vendedor','gerente','estoque','entregador','colaborador')),
  permissions text[] NOT NULL CHECK (cardinality(permissions)>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '48 hours',
  decided_at timestamptz,
  decision text CHECK (decision IN ('accepted','declined','cancelled','expired')),
  CHECK (staff_person_id<>owner_person_id AND source_unit_id<>target_unit_id),
  CHECK (expires_at>created_at),
  CHECK ((decided_at IS NULL)=(decision IS NULL)),
  FOREIGN KEY (environment,partner_id) REFERENCES network.partners(environment,id),
  FOREIGN KEY (environment,source_unit_id) REFERENCES network.partner_units(environment,id),
  FOREIGN KEY (environment,target_unit_id) REFERENCES network.partner_units(environment,id)
);
CREATE UNIQUE INDEX partner_staff_invitation_pending
  ON network.partner_staff_invitations(environment,staff_person_id,target_unit_id)
  WHERE decision IS NULL;
CREATE INDEX partner_staff_invitation_inbox
  ON network.partner_staff_invitations(environment,staff_token_id)
  WHERE decision IS NULL;

ALTER TABLE network.partner_staff_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON network.partner_staff_invitations FROM PUBLIC, farejador_partner_app;
CREATE TRIGGER env_immutable_staff_invitations
  BEFORE UPDATE OF environment ON network.partner_staff_invitations
  FOR EACH ROW EXECUTE FUNCTION ops.enforce_environment_immutable();

CREATE TRIGGER env_match_invite_staff
  BEFORE INSERT OR UPDATE OF staff_token_id ON network.partner_staff_invitations
  FOR EACH ROW EXECUTE FUNCTION ops.validate_env_match('network','partner_access_tokens','staff_token_id');
CREATE TRIGGER env_match_invite_staff_person
  BEFORE INSERT OR UPDATE OF staff_person_id ON network.partner_staff_invitations
  FOR EACH ROW EXECUTE FUNCTION ops.validate_env_match('network','partner_people','staff_person_id');
CREATE TRIGGER env_match_invite_owner_person
  BEFORE INSERT OR UPDATE OF owner_person_id ON network.partner_staff_invitations
  FOR EACH ROW EXECUTE FUNCTION ops.validate_env_match('network','partner_people','owner_person_id');
CREATE TRIGGER env_match_invite_source_owner
  BEFORE INSERT OR UPDATE OF source_owner_token_id ON network.partner_staff_invitations
  FOR EACH ROW EXECUTE FUNCTION ops.validate_env_match('network','partner_access_tokens','source_owner_token_id');
CREATE TRIGGER env_match_invite_target_owner
  BEFORE INSERT OR UPDATE OF target_owner_token_id ON network.partner_staff_invitations
  FOR EACH ROW EXECUTE FUNCTION ops.validate_env_match('network','partner_access_tokens','target_owner_token_id');

-- A reativação ou recontratação posterior não devolve validade ao convite antigo.
CREATE FUNCTION network.cancel_obsolete_staff_invitations()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  UPDATE network.partner_staff_invitations
     SET decision='cancelled',decided_at=clock_timestamp()
   WHERE environment=OLD.environment AND decision IS NULL
     AND OLD.id IN (staff_token_id,source_owner_token_id,target_owner_token_id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION network.cancel_obsolete_staff_invitations() FROM PUBLIC;
CREATE TRIGGER cancel_obsolete_staff_invitations
  AFTER UPDATE OF revoked_at,access_suspended_at,role,person_id,partner_unit_id
  ON network.partner_access_tokens
  FOR EACH ROW WHEN (NEW.revoked_at IS NOT NULL OR NEW.access_suspended_at IS NOT NULL
    OR NEW.role IS DISTINCT FROM OLD.role OR NEW.person_id IS DISTINCT FROM OLD.person_id
    OR NEW.partner_unit_id IS DISTINCT FROM OLD.partner_unit_id)
  EXECUTE FUNCTION network.cancel_obsolete_staff_invitations();

COMMIT;
