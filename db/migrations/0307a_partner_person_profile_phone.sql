BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

-- O celular é privado e pertence à pessoa, inclusive quando trabalha em mais de uma unidade.
ALTER TABLE network.partner_people
  ADD COLUMN profile_phone TEXT
  CHECK (profile_phone ~ '^[1-9][0-9]9[0-9]{8}$');

COMMENT ON COLUMN network.partner_people.profile_phone IS
  'Celular particular com DDD, sem DDI. Não é o contato público da unidade nem uma credencial de acesso.';

COMMIT;
