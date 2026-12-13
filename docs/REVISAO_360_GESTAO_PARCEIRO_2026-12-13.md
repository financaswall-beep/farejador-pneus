# Farejador | Gestão de lojas e login único

Revisão 4, 13 de dezembro de 2026. Atualiza a revisão 3, que considerou o código 092d4b6a e o banco 0308. A publicação do aplicativo exige o deploy da versão integrada à main.

## O que mudou

- Em **Minha loja → Funcionários → Permissões**, o dono controla o registro de vendas, a atribuição, as próprias vendas, o faturamento da unidade e as comissões da equipe. Atribuir exige registrar. O Resumo exige faturamento. O app, o painel clássico e o moderno usam o vínculo da pessoa com a unidade. Salvar as permissões encerra as sessões do funcionário afetado.
- A migração 0309 preserva o histórico pessoal de quem usava o Balcão e inicia faturamento e comissões da equipe desligados para funcionários. O dono deve revisar os acessos de gerentes. Sem autorização, as contas e despesas de comissão ficam fora das listas e ações do Financeiro. O saldo agregado é preservado.
- O portal do parceiro deixa de oferecer o histórico do bot ou da Milly, inclusive para o dono. Os alertas de foto da unidade continuam separados. A função de banco do parceiro perdeu a leitura e escrita das mensagens. O histórico anterior foi preservado.
- A migração 0310 aplica a regra vigente na efetivação da venda, no horário de São Paulo. O início, o encerramento, a reativação, as regras por item e os fechamentos seguem a mesma data. Nenhum título anterior foi pago ou recalculado na implantação das migrações.
- O [PR 178](https://github.com/financaswall-beep/farejador-pneus/pull/178) protegeu o retorno físico. O [PR 179](https://github.com/financaswall-beep/farejador-pneus/pull/179) preservou a origem do recebimento, o reenvio da venda e a distinção entre operador e vendedor no Balcão local imediato. A etapa 6 da numeração original foi antecipada.

## Os nove casos da revisão original

| Caso | Estado nesta revisão | Critério |
| --- | --- | --- |
| A1. Filial | Pendente | Abrir com distribuição da Rede desligada até aprovação da Matriz. |
| A2. Permissões | Parcial | As consultas e o menu da operação exigem permissão individual. Ainda falta testar a entrada única e os perfis de consulta em todos os caminhos. |
| A3. Senha | Pendente | A própria pessoa recupera a conta e o gestor suspende somente o acesso à unidade. |
| A4. Emprego | Pendente | Suspender um acesso preserva contrato, salário, benefícios e períodos de trabalho. |
| A5. Reenvio | Corrigido | Reenvio idêntico recupera a venda. Mudança de dados gera conflito. |
| B1. Retorno | Corrigido | Só o retorno físico confirmado libera o estoque que saiu. |
| B2. Origem | Corrigido | Entrega e retirada preservam a origem do pedido. |
| C1. Início | Corrigido | Uma regra futura só gera crédito a partir da vigência. |
| C2. Término | Corrigido | O crédito continua até a suspensão e volta na reativação agendada. |

## Seis frentes do plano atual

1. **Operação e privacidade.** As cinco correções de acesso e comissão têm testes locais. A conferência de 13/12 até 11h26 encontrou quatro entradas em 07/12 e nenhuma posterior nos dois sistemas. A [saúde pública](https://farejador.smarttecsolutions.com.br/readyz) indicava como último evento bruto 07/12 às 18h28, horário de Brasília. O alerta de inatividade já existia antes das migrações. Acompanhar a próxima entrada natural do Chatwoot e validar o aplicativo após o deploy.
2. **Login único.** Reunir a autenticação em /login. Manter os acessos atuais até testar recuperação, ativação, sessão expirada, retorno ao app e seleção entre Matriz e unidades. Depois, retirar /admin/login e a autenticação por loja. Preservar /admin/painel, /parceiro/{loja}/ e /operacao como destinos autorizados.
3. **Gestão e contrato.** Separar acesso, emprego e unidade pagadora. Provar que três vínculos gerenciais podem coexistir com uma folha.
4. **Consulta de uma loja.** As consultas pessoais e o total mensal autorizado existem. Falta homologar o painel com efetivação, cancelamentos, devoluções e vendas sem vendedor, sem expor salários e margens.
5. **Várias lojas.** Há escolha inicial de unidade. Falta a troca segura, a recuperação de vendas pendentes e o consolidado somente das lojas autorizadas, com aviso de resultado parcial.
6. **Aprovação pela Matriz.** Separar abertura e adesão à Rede. Confirmar cobertura, equipe, horários, catálogo, estoque, reservas, avisos e cobrança por empresa antes da ativação.

A regra de cinco pneus é uma entrega separada. Lite, Premium, turnos e transferências permanecem para depois do piloto.

## Conferência técnica

O banco de produção passou pelos ensaios com reversão e pelos commits das migrações 0309 e 0310. Uma segunda conexão confirmou os hashes, as colunas e as permissões. A verificação pública registrou a versão 310, com 311 entradas no histórico, sem falhas críticas. O aplicativo ainda executava 092d4b6a nesse momento. Conferir o campo commit após a publicação.

As provas locais cobriram 4.093 testes unitários e 127 casos de integração com reexecuções, dados fictícios e o banco restrito do parceiro. A interface foi conferida em 320 × 640, 390 × 844, 768 × 1024 e 820 × 1180.

A primeira verificação do GitHub ainda exigia as três permissões de tabela retiradas pela 0309. O contrato atualizado exige 72 permissões de tabela e sete leituras de coluna para associar avatares a entregas e retiradas. A auditoria em produção, em modo de leitura, confirmou a lista e o hash esperados, sem privilégios sensíveis adicionais.
