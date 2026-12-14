-- Ações por vínculo. Nenhuma delas habilita uma tela ou concede acesso por cargo.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE network.partner_token_permissions
  ADD COLUMN allow_negociar_preco boolean NOT NULL DEFAULT false,
  ADD COLUMN allow_cancelar_vendas boolean NOT NULL DEFAULT false,
  ADD COLUMN allow_ver_margem boolean NOT NULL DEFAULT false;

-- Antes desta versão a tela Vendas já permitia negociar e cancelar. Preservar
-- somente aqueles vínculos. A margem passa a exigir autorização própria.
UPDATE network.partner_token_permissions p
   SET allow_negociar_preco=true,allow_cancelar_vendas=true
  FROM network.partner_access_tokens t
 WHERE t.environment=p.environment AND t.partner_unit_id=p.partner_unit_id
   AND t.id=p.token_id AND t.role='funcionario' AND t.revoked_at IS NULL AND p.allow_vendas;

-- A role do portal não lê a tabela de autorizações. Ao registrar a ação, manter
-- o vínculo e o perfil travados até confirmar ou desfazer a transação da venda.
CREATE FUNCTION network.partner_sale_action_allowed(p_env text,p_actor uuid,p_action text)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT CASE p_action WHEN 'negociar_preco' THEN access.allow_negociar_preco
                       WHEN 'cancelar_vendas' THEN access.allow_cancelar_vendas
                       ELSE false END
    FROM network.partner_access_tokens actor
    JOIN network.partner_token_permissions access ON access.token_id=actor.id
       AND access.environment=actor.environment AND access.partner_unit_id=actor.partner_unit_id
    JOIN network.partner_units u ON u.id=actor.partner_unit_id AND u.environment=actor.environment
    JOIN network.partners company ON company.id=u.partner_id AND company.environment=u.environment
   WHERE actor.environment=p_env AND actor.partner_unit_id=network.current_partner_unit()
     AND actor.id=p_actor AND actor.role='funcionario' AND access.allow_vendas
     AND actor.revoked_at IS NULL AND actor.access_suspended_at IS NULL
     AND u.status='active' AND u.deleted_at IS NULL AND company.status='active' AND company.deleted_at IS NULL
     AND (actor.person_id IS NULL OR EXISTS (
       SELECT FROM network.partner_people p WHERE p.environment=actor.environment
        AND p.id=actor.person_id AND p.revoked_at IS NULL))
   FOR SHARE OF actor,access;
$$;
REVOKE ALL ON FUNCTION network.partner_sale_action_allowed(text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION network.partner_sale_action_allowed(text,uuid,text) TO farejador_partner_app;

COMMIT;
