# Farejador | Gestão de lojas e login único

## Revisão 18 · 14 de dezembro de 2026

**Antes de programar**, conferir o código, as telas, o banco e os testes do fluxo. Reproduzir primeiro em ambiente isolado. Manter o que já funciona, melhorar as partes incompletas e criar apenas o que faltar. Usar os componentes do painel moderno e o padrão visual 2W do app. Preservar a separação entre Matriz, lojas e perfis. Só considerar uma publicação concluída após conferir a revisão em /readyz e as funções publicadas.

### Plano principal

| Etapa | Entrega | Conferência que permanece |
| --- | --- | --- |
| 1. Comissões e privacidade | A folha da Matriz e a das lojas respeitam a data de saída. A equipe vê os dados permitidos por vínculo. Conversas do bot e da Milly permanecem fora do parceiro. | Observar uma entrada real do WhatsApp com resposta confirmada. |
| 2. Login único | O seletor fica dentro do sistema. Suspender o acesso de uma unidade preserva a relação de trabalho. Convite pessoal de 48 horas para outra loja da mesma empresa. | Testar a troca na conexão móvel e o envio privado de foto com conta de demonstração. |
| 3. Contrato e salário | Adesão explícita à folha mensal compartilhada da mesma empresa. Uma pagadora e comissões por loja de origem. Edição da comissão por tipo no moderno. | Revisar vínculos antigos individualmente. Manter os critérios atuais para a semana inicial e o mês parcial enquanto não houver decisão. |
| 4. Gestão da loja | Resumo, Pedidos, Balcão, Vendas e Gestão para o dono no app. Gerente por unidade com permissões específicas para preço, cancelamento, margem e financeiro. Vendedor vê seus próprios resultados. | Piloto por perfil com casos de venda e devolução. O proprietário deve revisar quem já podia negociar e cancelar. |
| 5. Várias unidades | Consulta comparativa autorizada, aviso de resultado parcial, origens identificadas. Cada operação grava na loja selecionada. | Comparar com duas lojas físicas, inclusive interrupção da rede e reabertura de venda na origem. |
| 6. Aprovação da Rede | Pedido do dono, revisão e decisão exclusiva da Matriz. Configuração de endereço, horários, atendimento e cobertura no moderno. | A primeira filial real precisa passar pela revisão comercial. O deploy não cria nem aprova uma filial. |

### O que mudou na última revisão

- Perfis com apenas Clientes, Pedidos ou Avisos entram no painel moderno e encontram sua função. A lista de pedidos não entrega telefone, preço ou conversa. O servidor confere o cliente na loja da venda. A indicação manual 2W exige proprietário, filial habilitada e justificativa.
- O gráfico considera o dia da entrega ou retirada em São Paulo. No teste de virada do mês, duas vendas somaram R$ 225 no dia correto. O histórico preserva a data de criação. A partir de 500 registros, o painel avisa que os indicadores podem ser parciais.
- O Financeiro pede confirmação antes de receber, registrar perda ou recuperar dinheiro. Sair da janela não movimenta caixa. Uma segunda operação com saldo desatualizado é recusada. O saldo recuperável desconta os valores já recuperados. O painel preserva a origem dos títulos de compra, folha e Matriz.
- Uma conta de R$ 100 com pagamento parcial de R$ 40 deve permanecer aberta em R$ 60 mesmo se outra tela tentar editar ou cancelar. O servidor verifica os eventos após obter a trava da conta.
- A 0318 preserva negociação e cancelamento para vínculos antigos de venda com permissão registrada. Novos vínculos começam sem essas duas ações. Conferir no perfil de cada funcionário. A 0319 permite ao gatilho verificar a origem de uma conta sem dar ao portal leitura da tabela de salários. A 0318 deve entrar antes do novo servidor. A 0319 só entra após confirmar em /readyz a publicação do código que bloqueia edição e cancelamento depois de uma baixa e a retirada do processo antigo no Coolify. O código anterior não protege essa disputa.
- Mantidos o clássico e o modo atual de confirmação do bot. Antes de retirar o clássico, validar relatórios completos por período, estoque, fotos, filas e o piloto. Planejar Lite e Premium após a validação das operações. A regra de estoque de cinco pneus exige teste separado com a configuração do atendimento. A falha de sincronização da Meta é independente.

**Sequência de publicação** — validar os testes no GitHub, conferir a versão da base, integrar a revisão aprovada, aplicar a 0318 em transação, publicar no Coolify e conferir o commit. Aplicar a 0319 em transação após a troca, conferir as duas assinaturas, as permissões e os erros. Se já houver contratos compartilhados ou delegação em uso, não retornar a uma versão que ignore esses controles. Preservar a estrutura e corrigir com versão compatível.

As revisões abaixo são o histórico do projeto. As informações sobre publicação e validação correspondem ao momento de cada registro.

## Revisão 17 · 14 de dezembro de 2026

**Regra para todas as próximas tarefas** — conferir o código, as telas, as migrações e os testes antes de implementar. Reproduzir com dados fictícios. Se já estiver correto, registrar e manter. Se estiver incompleto, melhorar a solução existente primeiro. Reusar os componentes do painel moderno e o padrão 2W em metal e verde no app. Conferir celular, tablet em pé e deitado e computador.

| Etapa | O que foi conferido | Pendência de validação |
| --- | --- | --- |
| 1. Comissões e privacidade | #187 no ar em b67535f. A saída da pessoa limita o salário da Matriz à vigência correta. Abertura de conversas do bot ou da Milly segue bloqueada para o parceiro. | Próxima entrada natural e resposta do WhatsApp. |
| 2. Login | Entrada comum e troca de loja com revalidação. #188 acrescentou suspensão temporária e último acesso. #189 acrescentou convites e o cargo de gerente. | Entrada em aparelho físico, fotos privadas com conta de teste e conexão lenta. |
| 3. Equipe | Folha optativa da mesma empresa no #190. Contrato e pagamento não dependem de suspender o acesso. | Conferir vínculos antigos caso a caso. Manter a regra de pagamento integral atual até decisão sobre proporcionalidade. |
| 4. Loja | Gestão do proprietário no app e na web. Revisão de preço, cancelamento e margem por vínculo, sem elevação automática por cargo. | Piloto com gerente e vendedor da loja. |
| 5. Várias lojas | Resumo autorizado com aviso de falha parcial, recuperação de venda na origem. | Conferir o piloto com duas unidades em aparelhos reais. |
| 6. Rede | #190 introduziu análise e aprovação de filiais pela Matriz. O moderno completa o cadastro com endereço, atendimento, horários e cobertura. | Primeira filial real deve ser revisada pelo dono e aprovada pela Matriz. |

As versões [#188](https://github.com/financaswall-beep/farejador-pneus/pull/188), [#189](https://github.com/financaswall-beep/farejador-pneus/pull/189) e [#190](https://github.com/financaswall-beep/farejador-pneus/pull/190) passaram nos testes e foram integradas até 56dd304b. Banco 0317 conferido por leitura independente. Confirmar a publicação em /readyz. Os estados descritos nas revisões anteriores correspondem ao momento de cada registro.

**Configurações e permissões** — o moderno reutiliza as APIs da loja. Editar o endereço preserva o horário semanal. Duas gravações simultâneas da mesma cobertura produzem um sucesso e um conflito. A revisão também cobre coordenadas, preservação de bairros, limites de acesso no caixa, recuperação da venda, cancelamento e visibilidade dos custos no Resumo e no Financeiro. Sem autorização para compras, a consulta de estoque não libera o catálogo de aquisição da Matriz.

A 0318 preserva as ações de negociar e cancelar de quem já vendia, sujeitas à revisão do proprietário. Novos vínculos começam sem essas ações. Margens de funcionário exigem autorização nova, Resumo e Faturamento. Resultado líquido exige também Financeiro. No teste, faturamento de R$ 275 e custo de R$ 160 geraram resultado bruto de R$ 115. Custo pendente continua sem resultado confirmado. Passaram localmente 4.275 testes, compilação, tipos e paridade. A publicação dessa revisão depende da validação do GitHub e da 0318.

**Antes de retirar o clássico** — concluir e homologar equivalência de clientes, relatórios por período, filas e edição de estoque, envio de fotos, comissões por tipo de item e atribuição de indicação 2W. Lite e Premium ficam após o piloto. Nenhuma atualização cria contratos reais, aprova uma filial ou faz pagamentos automaticamente.

## Revisão 16 · Contratos e filiais · 14 de dezembro de 2026

- Antes da implementação, conferimos as proteções de remuneração da 0312, o ciclo de comissões da 0310, a cobrança por empresa e a chave de recebimento de pedidos da Rede. O que faltava era uma adesão explícita à folha compartilhada e um pedido de filial com análise pela Matriz.
- No painel moderno, o proprietário com vínculo nas unidades pode abrir **Colaboradores → Contratos**. Ele escolhe uma pessoa já vinculada e uma pagadora. O acordo fixa o salário e os benefícios mensais aprovados até o encerramento. Para reajustar, encerrar e iniciar o acordo seguinte. Contratos semanais e comissões semanais continuam no fluxo local. Não agrupar cadastros por nome.
- **Desligar da unidade** encerra o período de trabalho local. **Suspender acesso** bloqueia a entrada local. A folha compartilhada continua até encerramento específico na aba Contratos. O mês posterior ao fim volta a usar as condições locais. Uma transferência de loja para outro empregador exige conferência do acordo. A regra atual de semana inicial e mês parcial foi preservada.
- No Resumo, **Minhas filiais** cria uma loja local da mesma empresa e bloqueia pedidos da Rede até decisão da Matriz. Após entrar de novo, selecionar a unidade e completar o cadastro, a área, os horários e o estoque. Em **Rede → Parceiros → Analisar filiais**, o proprietário da Matriz pode devolver com motivo ou aprovar quando as verificações passarem. Reavaliar os requisitos antes de reativar uma filial pausada.
- Provas em banco descartável com três lojas, salário, benefícios e comissões identificadas pela origem. Um título de R$ 5.300, saldo R$ 4.800 após R$ 500, sem duplicação em repetição e fechamento concorrente. Venda local da filial pendente liberada. Pedido da Rede impedido antes da aprovação e uma cobrança por empresa. Na versão local, 4.245 testes unitários, tipos, compilação, paridade das 642 rotas e testes visuais em navegador passaram.
- As migrações 0316 e 0317 dependem das 0313 a 0315. Conferir as assinaturas e o estado do banco antes e depois. A criação dessas estruturas não cadastra contratos nem ativa filiais. Preservar as telas antigas enquanto houver função sem equivalente e até a conferência do piloto.

## Revisão 15 · Provas e publicação de 14 de dezembro de 2026

A conferência do existente continua obrigatória em cada entrega. Os resultados abaixo separam o que já entrou em produção das mudanças da branch.

| Entrega | Resultado | Situação no momento do registro |
| --- | --- | --- |
| [#187](https://github.com/financaswall-beep/farejador-pneus/pull/187) | Teste reproduziu R$ 3.000 em vez de R$ 2.500. A prévia e o fechamento respeitam agora a última data de trabalho no mês. Testes com retorno, semanal e reexecução preservaram os históricos. | Publicado em b67535f. Saúde sem alertas, sem migração. |
| [#188](https://github.com/financaswall-beep/farejador-pneus/pull/188) | Suspensão individual por unidade, último acesso, Resumo e Gestão do proprietário e comparação mensal com autorização e aviso de dados parciais. O clássico indica o estado e direciona a suspensão ao app. | Exige 0313 antes do deploy. Provas locais de login, isolamento e folha. Interface com dados fictícios em 320, 390, 768, 1024 e 1366 px. |
| Convites | O proprietário das duas lojas envia o convite de Funcionários. A pessoa aceita no próprio perfil em até 48 horas. Novo ingresso pelo login comum. A senha pessoal não é copiada. | Exige 0314. Testes de recusa, expiração, isolamento e preservação de conta. |
| Cargo de gerente | O cargo é da unidade. O modelo de permissões é revisável. Alterar só a função não concede acesso adicional. | Exige 0315. Nenhum perfil antigo é promovido automaticamente. |
| Recuperação de venda | Após uma falha, consultar o envio pela mesma chave, no mesmo navegador, com a conta e a unidade de origem. O navegador conserva a chave, sem o corpo da venda nem telefone do cliente. | Prova local de concorrência no servidor e simulações de falha de rede e recarga no app e na web. |

Os convites não consolidam contratos ou pagamentos. A unificação da folha exige autorização explícita de quem responde pelas unidades e preservação de todas as origens. As aprovações de filiais e a conferência de equivalência do clássico continuam independentes.

## Revisão 14 · 14 de dezembro de 2026

**Antes de escrever código em cada tarefa**, conferir o que já existe no servidor, nos painéis, no banco e nos testes. Tentar reproduzir a situação com dados fictícios. Se o comportamento já estiver correto, preservar e registrar a evidência. Se faltar uma parte, melhorar o fluxo existente e testar a diferença. Criar uma tela ou regra só quando houver uma lacuna comprovada. Usar os mesmos componentes, tipografia, acabamento e estados das telas aprovadas no respectivo app e painel. Conferir celular, tablet em pé e deitado e computador.

- **Ponto de partida** — PR #186 publicado em 880e796b. Banco 0312 confirmado. As 24 consultas de equipe e financeiro de duas unidades de demonstração responderam. A conferência do servidor não substitui o teste visual autenticado. Faltam fotos privadas, troca em aparelho físico com rede lenta e uma conversa natural de WhatsApp com resposta recebida.
- **Folha da Matriz** — no ensaio de julho, a saída dia 10 deve preservar R$ 2.500 se o reajuste para R$ 3.000 começa no dia 20. Conferir prévia, fechamento, pessoa ativa, recontratada e histórico encerrado. A 0312 protege a folha do parceiro.
- **Acessos** — distinguir sair de todas as sessões da unidade, suspender temporariamente e desligar. Preservar remuneração, trabalho e entrada nas outras lojas. Mostrar o último acesso e separar cargo das autorizações.
- **Contratos** — vincular uma conta pessoal existente com autorização. Identificar empregador e pagadora. Preservar comissões por unidade. Esperar um pagamento de R$ 5.300 no exemplo das três lojas sem somar o salário novamente. Conservar o cálculo em vigor até decisão sobre semana inicial e mês parcial.
- **Painéis** — validar primeiro o proprietário no moderno e no app, depois o gerente e vendedor por vínculo. Somar apenas unidades autorizadas em consulta, indicar resultado incompleto, recuperar venda na origem e verificar o que ainda depende do clássico antes da retirada.
- **Rede** — separar cadastro de filial e aprovação pela Matriz para receber pedidos do bot. Conferir cobertura, horários, equipe, catálogo, preços, reservas, estoque e cobrança por empresa. Lite e Premium ficam após o piloto.
- **Prova por entrega** — conferir tipos, testes, build, isolamento e regressões. Registrar PR, migração quando cabível, revisão publicada, logs e validação pós-publicação. Preservar históricos, a privacidade do bot e o funcionamento das lojas.

## Histórico da revisão 10

Revisão 10, 13 de dezembro de 2026. A versão online de referência antes da publicação é [a02b6e9a](https://github.com/financaswall-beep/farejador-pneus/commit/a02b6e9aa2d83c7acfa12db4b534427ffcc59c36) com o banco na 0310. Esta entrega inclui as correções das etapas 1 e 2 e a migração 0311. A publicação pelo Coolify é manual e exige validação dos perfis depois do deploy.

## Login único em quatro passos

1. **Regra de acesso no servidor — em produção.** O portal, a Central e a Operação conferem a conta pessoal e os vínculos ativos. Funcionários precisam de ao menos uma permissão efetiva no canal de destino.
2. **Página única e seletor — implementados.** Em `/login`, a pessoa informa usuário e senha e entra direto na unidade. Com vários locais autorizados, o nome da unidade no cabeçalho abre **Minhas unidades**. A Matriz só aparece para quem também tem vínculo e permissão nela.
3. **Recuperação pessoal implementada localmente.** A pessoa gera uma reserva com a senha atual. Se esquecer a senha, pode redefini-la com o código. A troca invalida as sessões na Matriz e nas lojas. O gestor de uma unidade continua impedido de redefinir a senha usada por vários vínculos.
4. **Retirada dos formulários antigos implementada localmente.** O atalho `/admin/login` redireciona para `/login` quando a Matriz já tem proprietário. A primeira configuração protegida continua disponível em uma instalação nova. `/admin/painel`, `/parceiro/{loja}/` e `/operacao` são destinos autenticados.

### Como funciona a nova página

- O formulário envia as credenciais uma vez a `/admin/api/auth/login` com `entry=unified`. O navegador sugere `preferred_channel`, sem coletar o modelo do aparelho. O servidor abre a última unidade escolhida se ainda estiver autorizada. Sem essa preferência, prioriza a Matriz, depois uma loja própria e, em seguida, a primeira loja autorizada em ordem de nome. Um retorno válido do Dot prioriza a Matriz quando disponível.
- A Central usa o cookie protegido da Matriz. Para o parceiro, a chave de sessão da loja fica na aba atual. A Operação recebe a sessão na mesma aba, apaga a transferência e confirma a conta com o servidor antes de abrir. O endereço nunca transporta a senha ou o token de sessão.
- No celular e no tablet, o login prioriza a Operação. No computador, prioriza o painel conforme a versão habilitada pela loja. Se o perfil só puder entrar por um caminho, ele é usado em qualquer aparelho. Com apenas o caixa da Matriz habilitado, a Operação permanece restrita ao vendedor ativo da área de vendas da Matriz. O retorno válido do Dot prioriza o painel.
- O navegador considera indicadores de dispositivo móvel, iPad com navegador de computador e interação por toque sem mouse. Reduzir a janela do computador não muda o acesso. No primeiro acesso do dono em `/login?primeiro=1`, o sistema usa a sessão da ativação e respeita a disponibilidade do aplicativo. O botão de saída dos painéis volta à entrada comum. O antigo aplicativo móvel permanece desativado.
- O perfil da Matriz com apenas Retiradas mantém a permissão após a validação da sessão. Nenhuma permissão de venda é acrescentada.
- O retorno do Dot permite apenas os destinos de autorização e conexões da mesma origem. As consultas de retorno não entram nos registros do servidor. Os atalhos de Vendas e Entregas voltam à aba correspondente quando o usuário tem acesso. O seletor depende de uma sessão iniciada por `/login`.

### Troca de unidade

- O app, a Central e os dois painéis do parceiro usam `parceiro/public/login-unidades.js`. Uma conta com um único destino não recebe seletor. O app bloqueia a troca enquanto houver venda em andamento, pedido no carrinho ou confirmação pendente. A tela indica o que precisa ser resolvido antes de sair.
- O servidor em `src/admin/workplace-switch.ts` consulta os vínculos em `POST /admin/api/auth/unidades`. A prova de acesso é vinculada à sessão e ao vínculo atual, com limite de 12 horas. Cada opção vale por dois minutos. Em `POST /admin/api/auth/unidades/trocar`, o servidor revalida origem, destino, vínculo, papel e permissões. Os nomes e identificadores enviados pelo navegador não concedem acesso.
- Em uma transação, o servidor cria a sessão de destino sem estender o prazo anterior, encerra a sessão de origem e registra `workplace.switched` em `audit.events`, com os identificadores e canais de origem e destino. Se a troca for recusada, a sessão anterior é preservada. Essa auditoria permite lembrar a preferência da pessoa entre dispositivos.
- A tela recarrega com as permissões da nova unidade. A troca não consolida faturamento, não transfere vendas e não modifica a distribuição de pedidos nem o atendimento do bot.

## Regras da primeira entrega

- A Matriz mantém o acesso à Central por função e módulos de painel. Uma administradora com acesso somente a Clientes pode entrar na web sem abrir o caixa. Um vendedor com acesso apenas operacional não recebe acesso administrativo.
- As permissões de Pedidos ou Clientes do parceiro valem na web sem conceder o Balcão no app. O Resumo exige Faturamento. O histórico de conversas do bot e da Milly continua protegido.
- Se a pessoa perde o vínculo durante a escolha da loja, a entrada é recusada. Um novo vínculo na mesma loja exige outra autenticação. Se apenas as telas permitidas mudarem, valem as atuais.
- A conferência agregada em produção encontrou nove vínculos de loja ativos com senha. Todos tinham conta pessoal ativa e o mesmo nome de usuário. Nenhum dependia exclusivamente do login local por loja.
- As regras de base estão em `src/parceiro/permissions.ts`, `src/parceiro/login-stores.ts`, `src/admin/caixa/operation-auth.ts` e nas rotas de entrada.

## O que foi implementado localmente na revisão 10

- **Comissões.** Meu desempenho calcula o mês inteiro antes de limitar o histórico a 200 linhas. O cenário com 201 vendas e um ajuste de −R$ 15,00 passou com R$ 20.120,10 em vendas e R$ 1.997,01 em comissão. O gráfico semanal continua usando a criação do pedido. A comissão segue a efetivação. Entregas e retiradas que cruzam semanas podem aparecer em períodos diferentes.
- **Privacidade.** O Resumo usa a mesma permissão do Financeiro para exibir pagamentos de comissão. O filtro é aplicado antes de escolher os oito eventos mais recentes. Despesas comuns, reembolsos autorizados e saldo oficial permanecem disponíveis.
- **Entrada.** A senha só abre sessão pelo fluxo comum de `/admin/api/auth/login` com `entry=unified`. O acesso por código da loja permanece separado. Os POST antigos para `/api/login`, `/api/login/escolher`, `/parceiro/:slug/api/login`, `/api/caixa/login`, `/api/caixa/login/escolher` e `/admin/api/auth/login/escolher` devolvem 410 sem repassar senha. O bloqueio do Caixa continua em vigor se os dois portais estiverem desligados.
- **Senha pessoal.** Em **Esqueci minha senha**, quem ainda conhece a senha atual pode gerar uma reserva de uso único. O código aparece uma vez e vale por 180 dias. Só o resumo criptográfico permanece no banco. Gerar outro código invalida o anterior. Alterar usuário ou senha ou revogar a conta também invalida a reserva.
- **Resgate.** O usuário informa seu nome de acesso, o código pessoal e uma nova senha com pelo menos 12 caracteres. A recuperação encerra as sessões dessa pessoa e exige novo login. Uma recuperação simultânea impede que a senha antiga emita nova sessão. O telefone do perfil não é verificado para recuperação. Sem senha e sem reserva, continua sendo necessário suporte para confirmar a identidade.
- **Publicação.** Validar a revisão no GitHub e aplicar `0311_person_recovery_code.sql` antes do deploy. A migração adiciona duas colunas opcionais e o gatilho que invalida o código. Ela foi testada em PostgreSQL descartável. Antes do deploy, confirmar a versão 311 e a presença do arquivo com o mesmo hash do manifesto em `ops.applied_migrations`. Se o registro já existir, não reaplicar o arquivo.

## O que já entrou na versão online

- O [PR 182](https://github.com/financaswall-beep/farejador-pneus/pull/182) colocou a entrada direta e o seletor no app e nos painéis. O teste online da revisão 9 confirmou a troca entre duas lojas pelo dono e o retorno à última unidade. O gerente foi vinculado somente à primeira loja. A segunda foi cadastrada manualmente, sem distribuição do bot. O [PR 183](https://github.com/financaswall-beep/farejador-pneus/pull/183) incluiu a cobertura da tela até confirmar a nova unidade. A versão e as referências da página foram verificadas online. A ausência de flashes foi testada em simulação local.

- Em **Minha loja → Funcionários → Permissões**, o dono controla o registro de vendas, a atribuição, as próprias vendas, o faturamento da unidade e as comissões da equipe. Atribuir exige registrar. O Resumo exige faturamento. O app, o painel clássico e o moderno usam o vínculo da pessoa com a unidade. Salvar as permissões encerra as sessões do funcionário afetado.
- A migração 0309 preserva o histórico pessoal de quem usava o Balcão e inicia faturamento e comissões da equipe desligados para funcionários. O dono deve revisar os acessos de gerentes. Sem autorização, as contas e despesas de comissão ficam fora das listas e ações do Financeiro. O saldo agregado é preservado.
- O portal do parceiro deixa de oferecer o histórico do bot ou da Milly, inclusive para o dono. Os alertas de foto da unidade continuam separados. A função de banco do parceiro perdeu a leitura e escrita das mensagens. O histórico anterior foi preservado.
- A migração 0310 aplica a regra vigente na efetivação da venda, no horário de São Paulo. O início, o encerramento, a reativação, as regras por item e os fechamentos seguem a mesma data. Nenhum título anterior foi pago ou recalculado na implantação das migrações.
- O [PR 178](https://github.com/financaswall-beep/farejador-pneus/pull/178) protegeu o retorno físico. O [PR 179](https://github.com/financaswall-beep/farejador-pneus/pull/179) preservou a origem do recebimento, o reenvio da venda e a distinção entre operador e vendedor no Balcão local imediato. A etapa 6 da numeração original foi antecipada.

## Os nove casos da revisão original

| Caso | Estado nesta revisão | Critério |
| --- | --- | --- |
| A1. Filial | Pendente | Abrir com distribuição da Rede desligada até aprovação da Matriz. |
| A2. Permissões | Parcial | Conferir os perfis e os detalhes de comissão em produção após a publicação. |
| A3. Senha | Parcial | Recuperação pessoal pronta localmente. Publicar e separar a suspensão de acesso na loja do contrato de trabalho. |
| A4. Emprego | Pendente | Suspender um acesso preserva contrato, salário, benefícios e períodos de trabalho. |
| A5. Reenvio | Corrigido | Reenvio idêntico recupera a venda. Mudança de dados gera conflito. |
| B1. Retorno | Corrigido | Só o retorno físico confirmado libera o estoque que saiu. |
| B2. Origem | Corrigido | Entrega e retirada preservam a origem do pedido. |
| C1. Início | Corrigido | Uma regra futura só gera crédito a partir da vigência. |
| C2. Término | Corrigido | O crédito continua até a suspensão e volta na reativação agendada. |

## Histórico das seis frentes na revisão 10

1. **Operação e privacidade.** Publicar as duas correções e acompanhar a próxima entrada real do Chatwoot. Às 20h24 de 13/12, Chatwoot e Farejador registravam quatro entradas em 07/12 e nenhuma posterior. Os 26 eventos do período estavam sem pendências ou falhas. O último evento chegou em 07/12 às 18h28, horário de Brasília. O aviso de inatividade continua. Não houve envio de mensagem de teste para clientes.
2. **Login único.** Publicar a versão após a migração e testar entrada, troca, expiração, ativação, recuperação, saída, atalhos e retorno Dot online.
3. **Gestão e contrato.** Separar acesso, emprego e unidade pagadora. Provar que três vínculos gerenciais podem coexistir com uma folha.
4. **Consulta de uma loja.** As consultas pessoais e o total mensal autorizado existem. Falta homologar o painel com efetivação, cancelamentos, devoluções e vendas sem vendedor, sem expor salários e margens.
5. **Várias lojas.** A troca de unidade já está implementada. Faltam recuperar vendas enviadas sem resposta na unidade de origem e consolidar em modo de consulta apenas as lojas autorizadas, com aviso de resultado parcial.
6. **Aprovação pela Matriz.** Separar abertura e adesão à Rede. Confirmar cobertura, equipe, horários, catálogo, estoque, reservas, avisos e cobrança por empresa antes da ativação.

A regra de cinco pneus é uma entrega separada. Lite, Premium, turnos e transferências permanecem para depois do piloto.

## Conferência técnica

**Revisão 10, em ambiente local.** Passaram 4.169 testes unitários e 98 testes de integração selecionados com PostgreSQL descartável. Também passaram a compilação, as 312 migrações e a conferência das 641 rotas do painel da Matriz. Os testes de integração incluíram 73 casos de autenticação e 25 de privacidade, vendas e comissões. O formulário de recuperação passou em 30 envios simulados no Chrome com cinco tamanhos de tela. A prévia do app cobriu atalhos, perfil, Balcão, saída e troca de senha em três formatos.

**Revisão 8, em ambiente local.** Passaram 4.143 testes unitários em 607 arquivos e 176 testes de integração selecionados em 12 arquivos, com PostgreSQL descartável. Dois testes unitários detectaram uma linha excedente na primeira execução. A suíte completa passou após o ajuste de formatação. Passaram também a compilação, a verificação de tipos, as 311 migrações, os contratos do painel e a paridade das 641 rotas. O Chrome confirmou 12 trocas e duas entradas em unidade única, com dados fictícios, em celular, tablet em pé e deitado e computador. No celular, simular um item no carrinho bloqueou a troca antes da requisição. O armazenamento de fotos ficou desconectado no ensaio e o app mostrou o ícone padrão. A revisão cobre a entrada no app, no painel clássico, no moderno e na Matriz.

Os testes de troca incluem acesso revogado, vínculo substituído, sessão expirada, opções adulteradas, uso da sessão anterior, retorno à última loja e duas trocas simultâneas. Os testes de credenciais cobrem a proteção de senhas pessoais na Matriz e nas lojas, inclusive sob concorrência.

**Conferência após o deploy.** Verificar a versão em [readyz](https://farejador.smarttecsolutions.com.br/readyz), entrar por [login](https://farejador.smarttecsolutions.com.br/login) com contas autorizadas e conferir uma loja, duas lojas e o perfil da Matriz. Conferir o nome no cabeçalho, a lista de unidades, a saída, o retorno à última loja e o bloqueio com venda aberta. Acompanhar a próxima mensagem natural do Chatwoot.

**Versão anterior confirmada online.** Os [testes da versão da revisão 5](https://github.com/financaswall-beep/farejador-pneus/actions/runs/49143625113) passaram. A consulta pública após o deploy confirmou 5265e257 e o banco na 0310. As três entradas responderam com HTTP 200. Permaneceu o alerta anterior de inatividade do Chatwoot.

**Revisão 5, em ambiente local.** Passaram os 4.095 testes unitários de 604 arquivos e os 77 testes de integração selecionados em 12 arquivos, com dados fictícios em PostgreSQL descartável. Na primeira execução, três casos de atendimento e de foto falharam. Passaram na reexecução isolada e na suíte completa repetida com limite de 60 segundos por teste, sem mudar o limite do projeto. A compilação, a conferência das 311 migrações e a verificação do painel passaram, com os mesmos 97 contratos e 641 endereços de API.

Os cenários de `tests/integration/login-workplaces.integration.test.ts` cobrem os acessos exclusivos da web, a recusa sem permissões, a mudança das permissões durante a escolha, a reutilização da escolha, a revogação da conta, o encerramento da unidade, a troca de papel ou de vínculo e a seleção entre Matriz e loja. Os testes de `partner-login.integration.test.ts` também conferem a função interna de autenticação, a credencial pessoal atual e o primeiro acesso do dono. A rota HTTP antiga por loja é testada em `partner-operation-profile.integration.test.ts` e não emite sessão.

**Histórico da publicação da revisão 4.**

O banco de produção passou pelos ensaios com reversão e pelos commits das migrações 0309 e 0310. Uma segunda conexão confirmou os hashes, as colunas e as permissões. A verificação pública registrou a versão 310, com 311 entradas no histórico, sem falhas críticas. Após o deploy, a versão online conferida foi 69f6255c. Os [testes da versão principal](https://github.com/financaswall-beep/farejador-pneus/actions/runs/49135202745) passaram.

Na revisão 4, as provas locais cobriram 4.093 testes unitários e 127 casos de integração com reexecuções, dados fictícios e o banco restrito do parceiro. A interface foi conferida em 320 × 640, 390 × 844, 768 × 1024 e 820 × 1180.

A primeira verificação do GitHub ainda exigia as três permissões de tabela retiradas pela 0309. O contrato atualizado exige 72 permissões de tabela e sete leituras de coluna para associar avatares a entregas e retiradas. A auditoria em produção, em modo de leitura, confirmou a lista e o hash esperados, sem privilégios sensíveis adicionais.
