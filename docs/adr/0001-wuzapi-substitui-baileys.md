# ADR 0001 — WuzAPI própria substitui o Baileys

- Status: aceito (04/12/2026, decisão do dono)

## Contexto

- O ZapFlow conecta WhatsApp por Baileys embutido (`server/baileys.mjs`), sessão em disco, sem loop de reconexão comprovado.
- Sintomas conhecidos: envio duplicado, mensagem repetida no webhook, 9º dígito/LID quebrando identificação, ritmo sem controle (risco de bloqueio), mídia sem tratamento.
- A BF Labs mantém uma WuzAPI própria (fork Go/whatsmeow, repo privado `BFLabsAI/bf-wuzapi`) em Docker na mesma VPS, com proxy por instância e webhook assinado.
- O app já fala com outros provedores HTTP pelo dispatcher (`server/whatsapp-dispatcher.mjs`).

## Decisão

- Remover o Baileys. A WuzAPI vira o único transporte WhatsApp não oficial.
- Meta oficial, Evolution, Z-API, UAZAPI e WAHA ficam como estão.
- Pareamento por QR dentro da tela do ZapFlow; o ZapFlow chama a WuzAPI (não se usa o painel dela).
- 1 proxy próprio por instância; número de prospecção nunca divide IP com número valioso.
- Rede interna docker: o container do ZapFlow entra em `bf-wuzapi_internal` e fala com `http://wuzapi:8080`; webhook volta pela rede interna; HMAC ligado.
- Código nosso isolado em `server/providers/wuzapi/`, com ganchos pequenos no código original.
- Correções genéricas (envio único, fila/digitando, webhook 200 imediato + dedup atômica + `fromMe` pausa a IA, normalizador de telefone BR/LID) vão em branch própria e são oferecidas ao repo original em PR separado.

## Alternativas

- **Manter o Baileys como fallback**: dobra a superfície de manutenção e os bugs de duplicidade; dois transportes não oficiais no mesmo app. Rejeitada.
- **Baileys como provedor adicional**: mesmo custo, sem ganho (a WuzAPI cobre o caso). Rejeitada.
- **Só provedores de terceiros (Evolution, UAZAPI)**: sem controle de proxy, ritmo e webhook. Rejeitada; seguem disponíveis para quem quiser.

## Consequências

- Ganho: transporte controlado por nós, proxy por número, webhook assinado, sessão fora do processo do app.
- Dependência nova: container WuzAPI no ar e acessível pela rede interna.
- Áudio: TTS gera mp3, WuzAPI exige ogg/opus; imagem do ZapFlow passa a incluir ffmpeg.
- Remoção do Baileys muda dependências e a tabela `wa_jids` (migrar se ainda útil).

## Riscos

- **Dívida de merge com o original**: o fork diverge. Mitigação: módulos novos isolados, ganchos mínimos, correções genéricas em PR separado.
- **9º dígito / LID**: mensagem ligada ao contato errado ou contato duplicado. Mitigação: normalizador único, testes com casos reais.
- **Duplicidade**: webhook reentregue ou eco do envio. Mitigação: 200 imediato, dedup atômica por id, envio único.
- **Bloqueio por ritmo**: disparo rápido demais. Mitigação: fila com intervalo e "digitando", proxy por instância.
- **Mídia expirada**: URL pré-assinada vale ~1 h. Mitigação: baixar e guardar na recepção.
- **Perda da sessão atual**: quem usa Baileys precisa repareamento por QR. Mitigação: aviso na tela e na release.
