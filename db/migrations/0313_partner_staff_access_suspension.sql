-- Suspensão local do acesso. O desligamento e os períodos de trabalho (0192)
-- continuam dependendo de revoked_at. Não alterar as permissões ou a folha.
ALTER TABLE network.partner_access_tokens
  ADD COLUMN IF NOT EXISTS access_suspended_at timestamptz;

COMMENT ON COLUMN network.partner_access_tokens.access_suspended_at IS
  'Bloqueio temporário de acesso à unidade, independente do contrato e da conta pessoal.';

-- A autenticação de um código inicial ou de recuperação (0194) respeita o bloqueio.
-- UPDATE ... RETURNING registra o acesso somente na linha realmente autorizada.
CREATE OR REPLACE FUNCTION network.validate_partner_token(
  p_environment text, p_slug text, p_token text
) RETURNS TABLE (
  partner_unit_id uuid, unit_id uuid, partner_id uuid, slug text,
  partner_name text, unit_name text, token_id uuid, role text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,network
AS $function$
DECLARE
  v_hash text := encode(sha256(p_token::bytea),'hex');
BEGIN
  RETURN QUERY
  UPDATE network.partner_access_tokens pat SET last_used_at=now()
    FROM network.partner_units pu
    JOIN network.partners p ON p.id=pu.partner_id AND p.environment=pu.environment
   WHERE pat.partner_unit_id=pu.id AND pat.environment=pu.environment
     AND pu.environment=p_environment AND pu.slug=p_slug
     AND pu.status='active' AND p.status='active'
     AND pu.deleted_at IS NULL AND p.deleted_at IS NULL
     AND pat.revoked_at IS NULL AND pat.access_suspended_at IS NULL
     AND ((pat.raw_access_consumed_at IS NULL AND pat.token_hash=v_hash)
       OR (pat.recovery_token_consumed_at IS NULL AND pat.recovery_token_hash=v_hash))
  RETURNING pu.id,pu.unit_id,p.id,pu.slug,p.trade_name,pu.display_name,pat.id,pat.role;
END;
$function$;

-- A validação da sessão (0086) não pode recuperar o contexto de um vínculo
-- suspenso, mesmo que uma sessão antiga ainda esteja dentro da validade.
CREATE OR REPLACE FUNCTION network.validate_partner_session(
  p_environment text, p_slug text, p_session text
) RETURNS TABLE (
  partner_unit_id uuid, unit_id uuid, partner_id uuid, slug text,
  partner_name text, unit_name text, token_id uuid, role text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,network
AS $function$
DECLARE
  v_hash text := encode(sha256(p_session::bytea),'hex');
BEGIN
  RETURN QUERY
  UPDATE network.partner_sessions ps SET last_used_at=now()
    FROM network.partner_access_tokens pat
    JOIN network.partner_units pu ON pu.id=pat.partner_unit_id AND pu.environment=pat.environment
    JOIN network.partners p ON p.id=pu.partner_id AND p.environment=pu.environment
   WHERE pat.id=ps.token_id AND pat.environment=ps.environment
     AND ps.environment=p_environment AND ps.session_hash=v_hash AND pu.slug=p_slug
     AND pu.status='active' AND p.status='active'
     AND pu.deleted_at IS NULL AND p.deleted_at IS NULL
     AND pat.revoked_at IS NULL AND pat.access_suspended_at IS NULL
     AND ps.revoked_at IS NULL AND ps.expires_at>now()
  RETURNING pu.id,pu.unit_id,p.id,pu.slug,p.trade_name,pu.display_name,pat.id,pat.role;
END;
$function$;

REVOKE ALL ON FUNCTION network.validate_partner_token(text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION network.validate_partner_session(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION network.validate_partner_token(text,text,text) TO farejador_partner_app;
GRANT EXECUTE ON FUNCTION network.validate_partner_session(text,text,text) TO farejador_partner_app;
