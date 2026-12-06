# Estoque → Lotes

A aba **Lotes** do Estoque da Matriz lista as entradas registradas em **Comprar lote** e em **Registrar separação**. A lista permite busca, situação, seleção do lote e paginação; a aba Movimentações mostra o histórico completo, também paginado.

Os indicadores consideram todos os lotes da operação. A busca e a situação filtram a lista. Compras ainda a caminho aparecem nesse filtro com saldo zero. O disponível desconta reservas; o custo restante inclui todo o estoque físico do lote. Para lotes de compra vinculados a uma viagem, a tela soma ao custo de compra (com frete e desconto) a parcela das despesas da viagem por pneu. O rateio usa as quantidades aceitas ou, até a conferência, encomendadas de todas as compras ativas da viagem, inclusive as de catálogo. O indicador de saldo inclui somente a parcela dos pneus ainda no lote. Enquanto a viagem estiver aberta ou houver compras a conferir, o rateio é provisório. Essa composição serve à consulta em Lotes. A venda usa o custo de estoque registrado e o Financeiro reconhece as despesas na origem.

## Separação

O proprietário escolhe um pneu já disponível no estoque cadastrado, a quantidade, a descrição do lote e o motivo. A operação transfere essa quantidade para um lote sem marca/medida comercial, conservando a identificação e o custo da origem no histórico.

O servidor bloqueia a origem durante a operação, respeita reservas e calcula o custo transferido pela diferença entre o valor do estoque antes e depois, em centavos. Assim, separar em partes não perde centavos de custos como R$ 100 divididos por três pneus. A baixa no estoque e a entrada no lote são atômicas. A chave de idempotência persiste na sessão do navegador e permite reenviar após uma resposta perdida sem duplicar a separação. Não há nova compra, pagamento ou despesa. O lote permanece separado do estoque consultado pelo bot.

## Entrega desta etapa

- Migration **0231_tire_lot_separation.sql**, posterior à 0230 das compras. Aplicar antes de publicar a aplicação; nenhuma variável nova.
- Consultas limitadas ao ambiente configurado e protegidas pelo módulo Estoque. Compra de origem exige Compras. Mutações somente para o proprietário.
- Origem do lote e movimentações preservadas. A separação não entra no relatório de itens comprados.
- A terceira tela, **Venda de lote**, permanece para a próxima etapa combinada. O botão aparece na posição aprovada, desabilitado com indicação explícita; não usa a venda atual de pneus cadastrados.

Verificação: integração com PostgreSQL, incluindo compra recebida/a caminho, reservas, custo, origem, trilha da separação, ausência de novos pagamentos, isolamento de ambientes, idempotência e imutabilidade. Testes do navegador usam dados ilustrativos somente em localhost, sem registros em produção.

O verificador histórico `prova-colisoes-painel` também compara um manifesto antigo de propriedades: ele continua acusando funcionalidades adicionadas desde aquela refatoração (incluindo esta tela), sem propriedades removidas ou mudanças de tipo. A montagem real do painel e as interações de Lotes foram verificadas no navegador sem novos erros. A página completa já apresenta erros `row is not defined` em outras seções na carga inicial, presentes antes desta alteração.
