# TODO

Ideias para abordar no futuro. Nada aqui está implementado.

## Buscar imagens pelo nome do item (tela item/edit)

**Status:** possível, não priorizado. Registrado em 13/12/2026.

### Ideia

Um botão **Buscar imagens** na tela `item/edit` que usa o nome do item (ex.: "console Nintendo Switch") para mostrar 2 ou 3 imagens relacionadas. A imagem escolhida vira a foto do item.

### Fluxo proposto

1. Botão ao lado de "Câmera" e "Arquivo", na seção de foto.
2. Front chama o back end, algo como `GET /Inventory/item/image-search?name=...`.
3. Back end consulta a API de busca e devolve 3 miniaturas.
4. Ao escolher uma, o back end baixa a imagem e ela vai para `imageDataUrl`.
5. O botão **Salvar** faz o upload como hoje. Banco e endpoint de upload não mudam.

### Por que passar pelo back end

- A chave da API ficaria exposta no Angular.
- Muitos sites bloqueiam o download direto pelo navegador (CORS).

### Pontos de atenção

- **SSRF:** o back end só deve baixar URLs que ele mesmo retornou na busca, nunca uma URL qualquer enviada pelo front. Limitar tamanho e tipo do arquivo.
- **Formato:** `uploadImage` nomeia como `.jpg` tudo que não é PNG. Converter para JPEG ou PNG antes do upload (ex.: imagens WebP).
- **Cadastro em lote:** com quantidade maior que 1 a seção de foto fica oculta, então o botão também fica.
- **Direitos autorais:** as imagens têm dono. Evitar usá-las em anúncios de revenda.
- **Provedor isolado:** deixar a busca atrás de uma interface no back end, para trocar de API sem mexer no front.

### APIs avaliadas (dez/2026)

Preços vêm de sites de terceiros. Confirmar antes de criar a conta.

| Opção | Custo | Observação |
|---|---|---|
| [Serper](https://serper.dev) | 2.500 buscas grátis (uma única vez), depois US$ 50 por 50 mil, com validade de 6 meses | Resultados do Google Imagens, sem cartão no cadastro. Termos ainda não lidos |
| [Brave Search API](https://api-dashboard.search.brave.com) | Cerca de US$ 5 por mil, com US$ 5 de crédito por mês; pede cartão | [Os termos](https://api-dashboard.search.brave.com/terms-of-service) proíbem armazenar resultados |
| Google Custom Search | Não usar | [Fechada para novos clientes, encerra em 01/01/2027](https://brave.com/learn/google-api-shutdown/) |

Preferência inicial: **Serper**.

### Alternativa sem API

Um botão que abre o Google Imagens com o nome do item em outra aba, mais a opção de colar a imagem copiada (Ctrl+V) na tela de edição.

### Onde mexer

- Front: `src/app/pages/item/item-edit/` (botão e modal de seleção) e `src/app/services/item-api.ts`.
- Back (repositório UniqueServer): `UniqueServer/Controllers/InventoryController.cs` e um serviço novo para a busca; chave da API na configuração.

### A decidir antes de começar

- [ ] Busca integrada (API) ou alternativa sem API?
- [ ] Se integrada: qual provedor? Ler os termos antes.

## Identificar o item por foto (tela item/edit)

**Status:** possível, não priorizado. Registrado em 13/12/2026. Provedor escolhido em 16/12/2026: Claude Haiku 5.5. A integração ainda não foi implementada.

### Ideia

Tirar uma foto do item com a câmera do celular e usar uma API de reconhecimento de imagem para sugerir o nome. Uma única foto preenche os campos e já vira a foto do item, sem problema de direitos autorais, porque a foto é própria.

### Fluxo proposto

1. A foto é tirada no modal de câmera que já existe (`modal-camera`).
2. O front reduz a imagem e a envia ao back end, algo como `POST /Inventory/item/identify`.
3. O back end consulta a API de visão e devolve nome, descrição técnica e categoria sugerida (escolhida entre as categorias do usuário).
4. Os campos são preenchidos como sugestão, para revisar antes de salvar.
5. A mesma foto é salva como imagem do item, pelo upload atual.

### APIs avaliadas (dez/2026)

Custos aproximados. Confirmar antes de criar a conta.

| Opção | Custo | Observação |
|---|---|---|
| Claude (modelo de visão) | Cerca de US$ 0,01 por foto com o Opus 5.5; cerca de US$ 0,0003 com o Haiku 5.5 (estimativas) | Devolve os campos já estruturados; tem SDK para C# |
| [Gemini Flash-Lite](https://ai.google.dev/gemini-api/docs/pricing) | Nível gratuito, com limite de uso | No gratuito, o Google pode usar as fotos para melhorar os produtos |
| [Cloud Vision](https://cloud.google.com/vision/pricing) | 1.000 grátis por mês em cada recurso | Tende a devolver rótulos genéricos, e o nome teria que ser montado |

**Escolha:** **Claude Haiku 5.5** (`claude-haiku-5-5`) com esforço baixo.

### Teste feito

Uma foto de um Steam Deck no estojo, com Haiku 5.5 no esforço baixo: acertou marca e produto e não arriscou dizer se era LCD ou OLED. É um item fácil (o botão "STEAM" aparece), então falta testar itens sem marca aparente, com versões parecidas e com pouca luz.

### Ajustes no texto enviado ao modelo

- Não informar especificações que dependam de uma versão incerta. No teste, a resposta afirmou tela de 7 polegadas sem saber se era LCD ou OLED (a OLED tem 7,4").
- Não mencionar a foto na descrição técnica (ex.: "apagada na foto").
- Devolver as dúvidas em um campo separado, mostrado na tela junto das sugestões.

### Custo estimado (50 fotos por mês)

Com o Haiku 5.5, cerca de US$ 0,02 a 0,03 por mês. Estimativa, não medição.

### Pontos de atenção

- **Versões parecidas:** pode errar a variante (ex.: Switch OLED ou comum) se não houver texto ou detalhe visível. O nome precisa continuar editável.
- **Privacidade:** a foto é enviada a um serviço externo. Evitar enquadrar documentos ou pessoas.
- **Tamanho:** o modal captura na resolução cheia do vídeo. Reduzir antes de enviar.
- **Chave da API:** fica na configuração do back end, nunca no front.
- **Código de barras:** complemento possível para itens na caixa. Depende de uma base de produtos com boa cobertura no Brasil, ainda não pesquisada.

### Relação com a busca de imagens

Com a identificação por foto, a busca de imagens fica menos necessária. Ela serve para quando o item não está à mão para fotografar.

### A decidir antes de começar

- [x] Qual provedor? Claude Haiku 5.5.
- [ ] Testar o Haiku com mais fotos, incluindo os casos difíceis.
- [ ] Fazer antes ou depois da busca de imagens?

## Uso da API do Claude no UniqueServer

Decisões de 16/12/2026. Valem para a identificação por foto e para outras ideias no back end. Nada implementado.

- **Um serviço único** no back end para falar com o Claude, usado por todas as funcionalidades.
- **Registro de consumo** por funcionalidade.
- **Limite por usuário:** toda chamada sai do mesmo saldo.
- **Recarga automática desligada:** sem saldo, as chamadas param em vez de gerar cobrança.
- **Limite de gasto:** usar um workspace próprio no Console, com limite mensal (o workspace padrão não permite definir limite).
- **Chave fora do repositório:** no computador, `user-secrets` do .NET (chave `Anthropic:ApiKey`); no servidor, variável de ambiente `Anthropic__ApiKey` ou o cofre de segredos da hospedagem. Nunca no Angular nem em arquivo commitado.
- **Créditos:** acumulam no saldo, expiram um ano após a compra e não têm reembolso.
