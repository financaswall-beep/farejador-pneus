# Farejador | Gestão de lojas e login único

Revisão 5, 13 de dezembro de 2026. Esta entrega parte da versão [69f6255c](https://github.com/financaswall-beep/farejador-pneus/commit/69f6255c31a92180206060962f3b54cb264391cd), com o banco na 0310. O login atualizado não exige nova migração. O deploy no Coolify é manual. Depois dele, conferir se o campo `commit` de `/readyz` corresponde à versão integrada à `main`.

## Login único em quatro passos

1. **Regra de acesso no servidor — implementada no código.** O portal, a Central e a Operação identificam a conta pessoal e consultam os vínculos e permissões atuais. O dono mantém os acessos da própria loja. Funcionários precisam de ao menos uma permissão efetiva naquele canal. Com mais de uma opção, a escolha de uso único exige que a pessoa e o vínculo original continuem ativos e com o mesmo papel. A sessão recebe as permissões atuais.
2. **Página única — próxima entrega.** Reunir a entrada web em `/login`. Direcionar a pessoa com um único destino e oferecer escolha quando houver vários. Respeitar a configuração de painel clássico ou moderno de cada loja. Manter o acesso ao app sem decidir o papel pela largura da tela.
3. **Conta e sessões — pendente.** Validar ativação do dono, recuperação pessoal, limite de tentativas, expiração, saída, retorno à unidade e à integração Dot. A retirada do acesso a uma unidade deve preservar os demais vínculos.
4. **Retirada das entradas antigas — pendente.** Atualizar atalhos e testar computador, tablet e celular antes de retirar `/admin/login` e a autenticação por loja. Preservar os destinos autenticados `/admin/painel`, `/parceiro/{loja}/` e `/operacao`.

### O que muda na primeira entrega

- A Matriz mantém o acesso à Central por função e módulos de painel. Uma administradora com acesso somente a Clientes pode entrar na web sem abrir o caixa. Um vendedor com acesso apenas operacional não recebe acesso administrativo.
- As permissões de Pedidos ou Clientes do parceiro valem na web sem conceder o Balcão no app. O Resumo exige Faturamento. O histórico de conversas do bot e da Milly continua protegido.
- Se a pessoa perde o vínculo durante a escolha da loja, a entrada é recusada. Um novo vínculo na mesma loja exige outra autenticação. Se apenas as telas permitidas mudarem, valem as atuais.
- A entrada antiga por loja usa o usuário e a senha pessoais para contas vinculadas. A credencial local só permanece para registros sem conta pessoal. O primeiro acesso do dono continua disponível.
- A implementação está em `src/parceiro/permissions.ts`, `src/parceiro/login-stores.ts`, `src/admin/caixa/operation-auth.ts` e nas rotas de entrada. Não houve mudanças nas telas, na distribuição de pedidos ou no atendimento do bot.

## O que já entrou na versão online

- Em **Minha loja → Funcionários → Permissões**, o dono controla o registro de vendas, a atribuição, as próprias vendas, o faturamento da unidade e as comissões da equipe. Atribuir exige registrar. O Resumo exige faturamento. O app, o painel clássico e o moderno usam o vínculo da pessoa com a unidade. Salvar as permissões encerra as sessões do funcionário afetado.
- A migração 0309 preserva o histórico pessoal de quem usava o Balcão e inicia faturamento e comissões da equipe desligados para funcionários. O dono deve revisar os acessos de gerentes. Sem autorização, as contas e despesas de comissão ficam fora das listas e ações do Financeiro. O saldo agregado é preservado.
- O portal do parceiro deixa de oferecer o histórico do bot ou da Milly, inclusive para o dono. Os alertas de foto da unidade continuam separados. A função de banco do parceiro perdeu a leitura e escrita das mensagens. O histórico anterior foi preservado.
- A migração 0310 aplica a regra vigente na efetivação da venda, no horário de São Paulo. O início, o encerramento, a reativação, as regras por item e os fechamentos seguem a mesma data. Nenhum título anterior foi pago ou recalculado na implantação das migrações.
- O [PR 178](https://github.com/financaswall-beep/farejador-pneus/pull/178) protegeu o retorno físico. O [PR 179](https://github.com/financaswall-beep/farejador-pneus/pull/179) preservou a origem do recebimento, o reenvio da venda e a distinção entre operador e vendedor no Balcão local imediato. A etapa 6 da numeração original foi antecipada.

## Os nove casos da revisão original

| Caso | Estado nesta revisão | Critério |
| --- | --- | --- |
| A1. Filial | Pendente | Abrir com distribuição da Rede desligada até aprovação da Matriz. |
| A2. Permissões | Parcial | A autorização por unidade foi unificada e validada em testes locais. Faltam a página única, a troca de unidade já autenticada e a homologação online. |
| A3. Senha | Pendente | A própria pessoa recupera a conta e o gestor suspende somente o acesso à unidade. |
| A4. Emprego | Pendente | Suspender um acesso preserva contrato, salário, benefícios e períodos de trabalho. |
| A5. Reenvio | Corrigido | Reenvio idêntico recupera a venda. Mudança de dados gera conflito. |
| B1. Retorno | Corrigido | Só o retorno físico confirmado libera o estoque que saiu. |
| B2. Origem | Corrigido | Entrega e retirada preservam a origem do pedido. |
| C1. Início | Corrigido | Uma regra futura só gera crédito a partir da vigência. |
| C2. Término | Corrigido | O crédito continua até a suspensão e volta na reativação agendada. |

## Seis frentes do plano atual

1. **Operação e privacidade.** As cinco correções de acesso e comissão têm testes locais. A conferência de 13/12 até 11h26 encontrou quatro entradas em 07/12 e nenhuma posterior nos dois sistemas. A [saúde pública](https://farejador.smarttecsolutions.com.br/readyz) indicava como último evento bruto 07/12 às 18h28, horário de Brasília. O alerta de inatividade já existia antes das migrações. Acompanhar a próxima entrada natural do Chatwoot e validar os perfis com contas autorizadas na versão publicada.
2. **Login único.** A primeira de quatro partes foi implementada no código. A próxima é a página comum em `/login`. Os endereços atuais continuam disponíveis.
3. **Gestão e contrato.** Separar acesso, emprego e unidade pagadora. Provar que três vínculos gerenciais podem coexistir com uma folha.
4. **Consulta de uma loja.** As consultas pessoais e o total mensal autorizado existem. Falta homologar o painel com efetivação, cancelamentos, devoluções e vendas sem vendedor, sem expor salários e margens.
5. **Várias lojas.** Há escolha inicial de unidade. Falta a troca segura, a recuperação de vendas pendentes e o consolidado somente das lojas autorizadas, com aviso de resultado parcial.
6. **Aprovação pela Matriz.** Separar abertura e adesão à Rede. Confirmar cobertura, equipe, horários, catálogo, estoque, reservas, avisos e cobrança por empresa antes da ativação.

A regra de cinco pneus é uma entrega separada. Lite, Premium, turnos e transferências permanecem para depois do piloto.

## Conferência técnica

**Revisão 5, em ambiente local.** Passaram os 4.095 testes unitários de 604 arquivos e os 77 testes de integração selecionados em 12 arquivos, com dados fictícios em PostgreSQL descartável. Na primeira execução, três casos de atendimento e de foto falharam. Passaram na reexecução isolada e na suíte completa repetida com limite de 60 segundos por teste, sem mudar o limite do projeto. A compilação, a conferência das 311 migrações e a verificação do painel passaram, com os mesmos 97 contratos e 641 endereços de API.

Os 11 cenários de `tests/integration/login-workplaces.integration.test.ts` cobrem os acessos exclusivos da web, a recusa sem permissões, a mudança das permissões durante a escolha, a reutilização da escolha, a revogação da conta, o encerramento da unidade, a troca de papel ou de vínculo e a seleção entre Matriz e loja. Os testes de `partner-login.integration.test.ts` também conferem o endereço por loja, a credencial pessoal atual, o legado sem conta pessoal e o primeiro acesso do dono.

**Versão em produção, anterior à mudança de login.**

O banco de produção passou pelos ensaios com reversão e pelos commits das migrações 0309 e 0310. Uma segunda conexão confirmou os hashes, as colunas e as permissões. A verificação pública registrou a versão 310, com 311 entradas no histórico, sem falhas críticas. Após o deploy, a versão online conferida foi 69f6255c. Os [testes da versão principal](https://github.com/financaswall-beep/farejador-pneus/actions/runs/49135202745) passaram.

Na revisão 4, as provas locais cobriram 4.093 testes unitários e 127 casos de integração com reexecuções, dados fictícios e o banco restrito do parceiro. A interface foi conferida em 320 × 640, 390 × 844, 768 × 1024 e 820 × 1180.

A primeira verificação do GitHub ainda exigia as três permissões de tabela retiradas pela 0309. O contrato atualizado exige 72 permissões de tabela e sete leituras de coluna para associar avatares a entregas e retiradas. A auditoria em produção, em modo de leitura, confirmou a lista e o hash esperados, sem privilégios sensíveis adicionais.
