# Farejador | Gestão de lojas e login único

Revisão 8, 13 de dezembro de 2026. A produção já executa [5265e257](https://github.com/financaswall-beep/farejador-pneus/commit/5265e257236d04ffb542ecaf7576db51ec0cc767), do [PR 181](https://github.com/financaswall-beep/farejador-pneus/pull/181), com o banco na 0310. Esta entrega inclui a entrada automática e a troca de unidade dentro do app e dos painéis. O banco permanece na 0310. O deploy no Coolify e a validação online são etapas separadas.

## Login único em quatro passos

1. **Regra de acesso no servidor — em produção.** O portal, a Central e a Operação conferem a conta pessoal e os vínculos ativos. Funcionários precisam de ao menos uma permissão efetiva no canal de destino.
2. **Página única e seletor — implementados.** Em `/login`, a pessoa informa usuário e senha e entra direto na unidade. Com vários locais autorizados, o nome da unidade no cabeçalho abre **Minhas unidades**. A Matriz só aparece para quem também tem vínculo e permissão nela.
3. **Conta e sessões — parcial.** O gestor de uma loja ou da Matriz não pode redefinir uma senha pessoal que vale em outro vínculo ativo. A própria pessoa pode alterá-la com a senha atual. Faltam o fluxo de recuperação sem a senha atual e a validação online da ativação, tentativas, expiração, saída e retorno ao Dot.
4. **Retirada das entradas antigas — pendente.** Atualizar atalhos e testar computador, tablet e celular antes de retirar `/admin/login` e a autenticação por loja. Preservar os destinos autenticados `/admin/painel`, `/parceiro/{loja}/` e `/operacao`.

### Como funciona a nova página

- O formulário envia as credenciais uma vez a `/admin/api/auth/login` com `entry=unified`. O navegador sugere `preferred_channel`, sem coletar o modelo do aparelho. O servidor abre a última unidade escolhida se ainda estiver autorizada. Sem essa preferência, prioriza a Matriz, depois uma loja própria e, em seguida, a primeira loja autorizada em ordem de nome. Um retorno válido do Dot prioriza a Matriz quando disponível.
- A Central usa o cookie protegido da Matriz. Para o parceiro, a chave de sessão da loja fica na aba atual. A Operação recebe a sessão na mesma aba, apaga a transferência e confirma a conta com o servidor antes de abrir. O endereço nunca transporta a senha ou o token de sessão.
- No celular e no tablet, o login prioriza a Operação. No computador, prioriza o painel conforme a versão habilitada pela loja. Se o perfil só puder entrar por um caminho, ele é usado em qualquer aparelho. A Operação exige que o portal esteja habilitado. O retorno válido do Dot prioriza o painel.
- O navegador considera indicadores de dispositivo móvel, iPad com navegador de computador e interação por toque sem mouse. Reduzir a janela do computador não muda o acesso. No primeiro acesso do dono em `/login?primeiro=1`, o sistema usa a sessão da ativação e respeita a disponibilidade do aplicativo. O botão de saída dos painéis volta à entrada comum. O antigo aplicativo móvel permanece desativado.
- O perfil da Matriz com apenas Retiradas mantém a permissão após a validação da sessão. Nenhuma permissão de venda é acrescentada.
- As entradas antigas permanecem disponíveis durante a transição. O acesso direto ao app continua funcionando. O retorno à integração Dot aceita apenas os caminhos previstos da mesma origem. O seletor requer uma entrada pessoal por `/login`. Sessões antigas ou de ativação não recebem acesso a outros locais automaticamente.

### Troca de unidade

- O app, a Central e os dois painéis do parceiro usam `parceiro/public/login-unidades.js`. Uma conta com um único destino não recebe seletor. O app bloqueia a troca enquanto houver venda em andamento, pedido no carrinho ou confirmação pendente. A tela indica o que precisa ser resolvido antes de sair.
- O servidor em `src/admin/workplace-switch.ts` consulta os vínculos em `POST /admin/api/auth/unidades`. A prova de acesso é vinculada à sessão e ao vínculo atual, com limite de 12 horas. Cada opção vale por dois minutos. Em `POST /admin/api/auth/unidades/trocar`, o servidor revalida origem, destino, vínculo, papel e permissões. Os nomes e identificadores enviados pelo navegador não concedem acesso.
- Em uma transação, o servidor cria a sessão de destino sem estender o prazo anterior, encerra a sessão de origem e registra `workplace.switched` em `audit.events`, com os identificadores e canais de origem e destino. Se a troca for recusada, a sessão anterior é preservada. Essa auditoria permite lembrar a preferência da pessoa entre dispositivos.
- A tela recarrega com as permissões da nova unidade. A troca não consolida faturamento, não transfere vendas e não modifica a distribuição de pedidos nem o atendimento do bot.

## Regras da primeira entrega

- A Matriz mantém o acesso à Central por função e módulos de painel. Uma administradora com acesso somente a Clientes pode entrar na web sem abrir o caixa. Um vendedor com acesso apenas operacional não recebe acesso administrativo.
- As permissões de Pedidos ou Clientes do parceiro valem na web sem conceder o Balcão no app. O Resumo exige Faturamento. O histórico de conversas do bot e da Milly continua protegido.
- Se a pessoa perde o vínculo durante a escolha da loja, a entrada é recusada. Um novo vínculo na mesma loja exige outra autenticação. Se apenas as telas permitidas mudarem, valem as atuais.
- A entrada antiga por loja usa o usuário e a senha pessoais para contas vinculadas. A credencial local só permanece para registros sem conta pessoal. O primeiro acesso do dono continua disponível.
- As regras de base estão em `src/parceiro/permissions.ts`, `src/parceiro/login-stores.ts`, `src/admin/caixa/operation-auth.ts` e nas rotas de entrada.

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
| A2. Permissões | Parcial | Entrada automática e seletor implementados. Validar os perfis em produção após o deploy. |
| A3. Senha | Parcial | Protegida a senha de quem tem vários vínculos. Falta recuperar a conta pessoal e suspender o acesso de forma independente em cada unidade. |
| A4. Emprego | Pendente | Suspender um acesso preserva contrato, salário, benefícios e períodos de trabalho. |
| A5. Reenvio | Corrigido | Reenvio idêntico recupera a venda. Mudança de dados gera conflito. |
| B1. Retorno | Corrigido | Só o retorno físico confirmado libera o estoque que saiu. |
| B2. Origem | Corrigido | Entrega e retirada preservam a origem do pedido. |
| C1. Início | Corrigido | Uma regra futura só gera crédito a partir da vigência. |
| C2. Término | Corrigido | O crédito continua até a suspensão e volta na reativação agendada. |

## Seis frentes do plano atual

1. **Operação e privacidade.** As cinco correções de acesso e comissão têm testes locais. A conferência de 13/12 até 11h26 encontrou quatro entradas em 07/12 e nenhuma posterior nos dois sistemas. A [saúde pública](https://farejador.smarttecsolutions.com.br/readyz) indicava como último evento bruto 07/12 às 18h28, horário de Brasília. O alerta de inatividade já existia antes das migrações. Acompanhar a próxima entrada natural do Chatwoot e validar os perfis com contas autorizadas na versão publicada.
2. **Login único.** Fazer o deploy e validar entrada, troca, expiração, ativação, recuperação e saída. Só então atualizar os atalhos e retirar as entradas antigas.
3. **Gestão e contrato.** Separar acesso, emprego e unidade pagadora. Provar que três vínculos gerenciais podem coexistir com uma folha.
4. **Consulta de uma loja.** As consultas pessoais e o total mensal autorizado existem. Falta homologar o painel com efetivação, cancelamentos, devoluções e vendas sem vendedor, sem expor salários e margens.
5. **Várias lojas.** A troca de unidade já está implementada. Faltam recuperar vendas enviadas sem resposta na unidade de origem e consolidar em modo de consulta apenas as lojas autorizadas, com aviso de resultado parcial.
6. **Aprovação pela Matriz.** Separar abertura e adesão à Rede. Confirmar cobertura, equipe, horários, catálogo, estoque, reservas, avisos e cobrança por empresa antes da ativação.

A regra de cinco pneus é uma entrega separada. Lite, Premium, turnos e transferências permanecem para depois do piloto.

## Conferência técnica

**Revisão 8, em ambiente local.** Passaram 4.143 testes unitários em 607 arquivos e 176 testes de integração selecionados em 12 arquivos, com PostgreSQL descartável. Dois testes unitários detectaram uma linha excedente na primeira execução. A suíte completa passou após o ajuste de formatação. Passaram também a compilação, a verificação de tipos, as 311 migrações, os contratos do painel e a paridade das 641 rotas. O Chrome confirmou 12 trocas e duas entradas em unidade única, com dados fictícios, em celular, tablet em pé e deitado e computador. No celular, simular um item no carrinho bloqueou a troca antes da requisição. O armazenamento de fotos ficou desconectado no ensaio e o app mostrou o ícone padrão. A revisão cobre a entrada no app, no painel clássico, no moderno e na Matriz.

Os testes de troca incluem acesso revogado, vínculo substituído, sessão expirada, opções adulteradas, uso da sessão anterior, retorno à última loja e duas trocas simultâneas. Os testes de credenciais cobrem a proteção de senhas pessoais na Matriz e nas lojas, inclusive sob concorrência.

**Conferência após o deploy.** Verificar a versão em [readyz](https://farejador.smarttecsolutions.com.br/readyz), entrar por [login](https://farejador.smarttecsolutions.com.br/login) com contas autorizadas e conferir uma loja, duas lojas e o perfil da Matriz. Conferir o nome no cabeçalho, a lista de unidades, a saída, o retorno à última loja e o bloqueio com venda aberta. Acompanhar a próxima mensagem natural do Chatwoot.

**Versão anterior confirmada online.** Os [testes da versão da revisão 5](https://github.com/financaswall-beep/farejador-pneus/actions/runs/49143625113) passaram. A consulta pública após o deploy confirmou 5265e257 e o banco na 0310. As três entradas responderam com HTTP 200. Permaneceu o alerta anterior de inatividade do Chatwoot.

**Revisão 5, em ambiente local.** Passaram os 4.095 testes unitários de 604 arquivos e os 77 testes de integração selecionados em 12 arquivos, com dados fictícios em PostgreSQL descartável. Na primeira execução, três casos de atendimento e de foto falharam. Passaram na reexecução isolada e na suíte completa repetida com limite de 60 segundos por teste, sem mudar o limite do projeto. A compilação, a conferência das 311 migrações e a verificação do painel passaram, com os mesmos 97 contratos e 641 endereços de API.

Os cenários de `tests/integration/login-workplaces.integration.test.ts` cobrem os acessos exclusivos da web, a recusa sem permissões, a mudança das permissões durante a escolha, a reutilização da escolha, a revogação da conta, o encerramento da unidade, a troca de papel ou de vínculo e a seleção entre Matriz e loja. Os testes de `partner-login.integration.test.ts` também conferem o endereço por loja, a credencial pessoal atual, o legado sem conta pessoal e o primeiro acesso do dono.

**Histórico da publicação da revisão 4.**

O banco de produção passou pelos ensaios com reversão e pelos commits das migrações 0309 e 0310. Uma segunda conexão confirmou os hashes, as colunas e as permissões. A verificação pública registrou a versão 310, com 311 entradas no histórico, sem falhas críticas. Após o deploy, a versão online conferida foi 69f6255c. Os [testes da versão principal](https://github.com/financaswall-beep/farejador-pneus/actions/runs/49135202745) passaram.

Na revisão 4, as provas locais cobriram 4.093 testes unitários e 127 casos de integração com reexecuções, dados fictícios e o banco restrito do parceiro. A interface foi conferida em 320 × 640, 390 × 844, 768 × 1024 e 820 × 1180.

A primeira verificação do GitHub ainda exigia as três permissões de tabela retiradas pela 0309. O contrato atualizado exige 72 permissões de tabela e sete leituras de coluna para associar avatares a entregas e retiradas. A auditoria em produção, em modo de leitura, confirmou a lista e o hash esperados, sem privilégios sensíveis adicionais.
