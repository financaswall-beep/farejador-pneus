-- Cargo explícito por unidade. Nenhum usuário nem permissão é alterado.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE network.partner_access_tokens
  DROP CONSTRAINT partner_access_tokens_job_role_check,
  ADD CONSTRAINT partner_access_tokens_job_role_check
    CHECK (job_role IN ('vendedor','estoque','entregador','colaborador','gerente'));

COMMIT;
