-- Acesso por pessoa e unidade. O perfil antigo de caixa mantém apenas o histórico
-- pessoal. NULL permite que clientes anteriores continuem vinculando-o a vendas.
ALTER TABLE network.partner_token_permissions
  ADD COLUMN IF NOT EXISTS allow_minhas_vendas boolean,
  ADD COLUMN IF NOT EXISTS allow_faturamento boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS allow_comissoes_equipe boolean NOT NULL DEFAULT false;

-- Avisos da loja são tarefas. A role do portal não precisa ler ou gravar o
-- histórico de atendimento. Mantemos as colunas usadas apenas na associação
-- do avatar do cliente nas entregas e retiradas, sob a RLS existente.
REVOKE SELECT, INSERT ON commerce.partner_messages FROM farejador_partner_app;
REVOKE SELECT ON commerce.partner_conversations FROM farejador_partner_app;
GRANT SELECT (environment, unit_id, customer_id, customer_identifier,
              customer_avatar_url, last_message_at, created_at)
  ON commerce.partner_conversations TO farejador_partner_app;
