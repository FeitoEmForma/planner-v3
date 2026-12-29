# Feito em Forma, Planner Studio v18

Esta versão junta o site atual com as mudanças do `planner-v2` (assistente de pedidos, colunas personalizadas e categorias). Ela usa o mesmo login e o mesmo banco Supabase. Nenhuma tabela é apagada ou recriada.

## Publicar

1. No site atual, use **Backup JSON (restaurável)** no menu e guarde o arquivo. No site antigo esse backup traz só os orçamentos. Estoque e financeiro têm o próprio botão de cópia.
2. No GitHub, guarde uma cópia dos arquivos atuais do repositório.
3. Descompacte o ZIP e envie **o conteúdo** dele para a raiz do repositório, onde fica o `index.html`.
4. O `config.js` já é o mesmo que você usa. Nunca publique a chave `service_role`.
5. **Só se for criar colunas novas no quadro** e ainda não tiver feito isso no planner-v2: execute uma vez `ATIVAR-COLUNAS-PERSONALIZADAS-v16.sql` no SQL Editor do Supabase. O resto funciona sem ele.
6. Abra o site e recarregue a página uma ou duas vezes, para trocar a versão guardada no aparelho.
7. Já na versão nova, abra **Backup e dados** no menu e baixe o backup completo, que inclui produtos, estoque e financeiro.

Para voltar atrás, publique de novo os arquivos que você guardou. Antes disso, mova para uma etapa padrão os pedidos que estiverem em colunas criadas por você.

## O que mudou

- **Clicar em um pedido** abre a ficha com total, quanto foi pago e quanto falta. Dá para registrar um pagamento ali mesmo, com opção de desfazer.
- **Pedidos cadastrados** tem abas (em orçamento, em produção, a receber, finalizados, stand-by) e colunas Total, Pago e Falta, que podem ser ordenadas.
- **Financeiro** mostra quem falta pagar. **Estoque** tem busca, entrada ou saída rápida e lista de compras.
- **Visual**: letra Inter (incluída em `fontes/`), fundo neutro, cartões e botões arredondados. O arquivo que define essa aparência é `visual-v21.css`.
- **Tema claro ou escuro**: botão no fim do menu. A escolha fica salva em cada aparelho.
- **Celular**: a tela não fica mais reduzida a 75%.
- **Backup**: restaurar adiciona apenas o que falta. Registros atuais não são alterados.

## Agente Claude

O agente responde perguntas sobre os seus dados, monta pedidos a partir de texto ou foto, registra pagamentos, muda etapas, lança despesas, movimenta o estoque e escreve mensagens para clientes. Ele fica em **Assistente de pedidos**. Nada é gravado sem um toque em **Confirmar** ou **Salvar pedido no quadro**, e ele não exclui nada.

Enquanto não for ativado, a tela continua com o assistente antigo.

### Ativar (uma vez)

1. **Chave da API.** Em https://platform.claude.com, crie uma conta, coloque crédito em Billing e crie uma chave em API Keys. Esta conta é separada da assinatura do Claude. Deixe a recarga automática desligada para nunca gastar mais do que o crédito colocado.
2. **Segredos.** No painel do Supabase, no projeto do Planner, abra **Edge Functions > Secrets** e salve:
   - `ANTHROPIC_API_KEY`: a chave criada no passo 1
   - `EMAILS_LIBERADOS`: os e-mails que entram no Planner e podem usar o agente, separados por vírgula
3. **Função.** Em **Edge Functions**, toque em **Deploy a new function > Via Editor**. Apague o exemplo, cole todo o conteúdo de `supabase/functions/agente/index.ts`, dê o nome **agente** (exatamente assim) e toque em **Deploy function**.
4. Recarregue o Planner e abra **Assistente de pedidos**. Se faltar algo, a tela diz o que é.

**Nunca** coloque a chave da API no `config.js`, no GitHub ou em uma conversa. Ela fica só nos segredos do Supabase.

### Custo e privacidade

- Cada pergunta gasta crédito da API. O modelo é o Claude Opus 5.6 e pode ser trocado na linha `MODEL` da função.
- O que você escreve, as fotos e os dados que o agente consulta (nomes, telefones, valores) são enviados à Anthropic, que guarda esses dados por 30 dias neste modelo.
- A conversa some quando você recarrega a página ou toca em **Nova conversa**.

## Porcentagem do revendedor

Em **Envio de orçamento**, na parte **Estratégia de venda**, preencha **Porcentagem do revendedor**. Ela é calculada sobre o preço de venda e entra no preço, para a sua margem continuar a mesma. Com 0, nada muda. O cliente não vê essa informação na proposta. O valor aparece para você no preço da peça, na viabilidade da proposta e em **Custo e lucro**, dentro do pedido.

## No celular

- **Tamanho da página**: use − e + no topo, de 60% a 130%, ou feche os dedos na tela. Tocar no número volta para 100%. A escolha fica salva no aparelho.
- **Quadro**: toque no nome da etapa para ir direto até ela, ou deslize para o lado.
- **Barra de baixo**: Quadro, Pedidos, Novo, Calcular e Mais. Em **Mais** ficam as outras telas, o tema, o backup e a saída da conta.
- **Botão voltar do aparelho**: fecha a janela aberta e depois volta para o quadro.

## Histórico mensal

- Quando o mês vira, os pedidos finalizados no mês anterior saem sozinhos do quadro e da lista. Nada é apagado nem movido no banco.
- Para não esperar a virada, use **Exportar finalizados** no Quadro de pedidos. Ele baixa o Excel e deixa esses pedidos só no Histórico. Dá para desfazer na hora ou abrir o pedido e usar **Voltar para o quadro**.
- Em **Histórico mensal**, no menu, cada mês mostra faturamento, valor recebido, quanto falta e lucro estimado. O botão **Baixar mês em Excel** gera a planilha daquele mês.
- O mês é o da última entrada na etapa Finalizado. Para corrigir, abra o pedido e altere **Finalizado em**.
- Pedido finalizado com saldo em aberto continua aparecendo na aba **A receber**.

## Pedidos cadastrados: filtrar e baixar

1. Acesse **Pedidos cadastrados** no menu e abra **Filtros**.
2. Use a busca, a prioridade, o prazo e **Todas as etapas → Finalizado**, conforme necessário.
3. Opcionalmente, escolha o **mês de finalização** que aparece após selecionar a etapa Finalizado. Sem mês definido, o filtro mostra todos os finalizados, independentemente do mês.
4. Clique em **Baixar lista em Excel**. A planilha conterá **somente os pedidos mostrados após a combinação dos filtros** (com abas Orçamentos, Resumo Financeiro, Por Etapa e Itens Calculadora).
5. O botão **Orçamentos em Excel (.xlsx)**, em Backup e dados no menu, continua exportando **todos os orçamentos**, sem considerar filtros.

O mês de finalização é calculado pela última entrada na etapa Finalizado no histórico do pedido; se não houver esse histórico, utiliza a data de última atualização. Não substitui conciliação contábil.

## Estoque: selecionar produtos salvos

1. Abra **Estoque → + Cadastrar item**.
2. No campo **Selecionar um produto já cadastrado**, selecione um item salvo anteriormente na Calculadora ou no Quadro de Pedidos. O nome, o tipo e o material são aproveitados; ajuste a quantidade real e os custos antes de salvar.
3. Se o produto já estiver no estoque, o formulário abre o registro existente para edição, evitando duplicações.
4. Para cadastrar um insumo ou peça nova que não exista na lista, deixe **Novo item / preenchimento manual** e preencha os campos.
5. Produtos vinculados sincronizam a **quantidade** com o cadastro usado pela Calculadora. O sistema não subtrai automaticamente a quantidade quando um pedido é finalizado.

**Importante:** o Catálogo não aparece mais como módulo do Planner, mas a tabela interna `studio_products` **não deve ser apagada**. Ela continua armazenando os produtos anteriores e permite a seleção no Estoque.

## Financeiro e Indicadores

- O Financeiro lê os dados dos pedidos diretamente da tabela `quotes`, mostra bruto, custo, lucro estimado, recebido e a receber, além dos lançamentos de caixa.
- Indicadores mostram os gráficos de evolução mensal de pedidos finalizados, margem estimada e distribuição por etapa.
- Os cálculos de lucro dependem dos custos registrados; não representam lucro contábil líquido de impostos ou despesas não lançadas.

## Verificações rápidas

- Entre com sua conta e confirme que não há botão de visitante, nem aba Catálogo.
- Confira o filtro de Finalizado e um mês específico; exporte o Excel e compare o número de linhas com a lista filtrada.
- Abra o Estoque, selecione um produto antigo, preencha a quantidade e salve; verifique o vínculo ao reabrir.
- Confira o Financeiro e os Indicadores sem criar pedidos duplicados.
- No celular, use **Mais**, na barra de baixo, para abrir o menu completo.

A exportação Excel é realizada no navegador e depende do carregamento da biblioteca ExcelJS; requer conexão quando a biblioteca não está em cache. Não publique planilhas com dados de clientes no repositório público.
