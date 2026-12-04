# WhatsApp via WuzAPI

Decisão: [ADR 0001](../adr/0001-wuzapi-substitui-baileys.md). Estado anterior: [audit 04](../audit/04-WHATSAPP-COMUNICACAO.md).

## Componentes

- **ZapFlow** (Node/Express): UI de conexão, dispatcher, webhook, CRM, IA.
- **`server/providers/wuzapi/`** (código nosso, isolado):
  - cliente HTTP (envio, status, QR, conectar/desconectar, configurar webhook)
  - tradutor de webhook para o formato interno de mensagem
  - verificação de HMAC
  - conversão de áudio (ffmpeg) e download de mídia
- **Dispatcher** (`server/whatsapp-dispatcher.mjs`): escolhe o provedor ativo; WuzAPI entra como mais um.
- **WuzAPI** (`bf-wuzapi`, Go/whatsmeow, Docker): uma instância por número, cada uma com 1 proxy.

## Fluxo de envio

1. Inbox/IA/Pix/MCP chama o envio unificado do dispatcher.
2. Telefone normalizado (BR 9º dígito).
3. Fila por instância: um envio por vez, intervalo entre mensagens, presença "digitando" antes do texto.
4. Cliente WuzAPI chama o endpoint de envio com o token da instância.
5. Áudio: TTS (mp3) → ffmpeg → ogg/opus → endpoint de áudio.
6. Resposta registra o id do provedor em `messages.meta_json` (base da dedup do eco).

## Fluxo de recebimento

1. WuzAPI faz POST no webhook do ZapFlow pela rede interna, com assinatura HMAC.
2. ZapFlow valida o HMAC e responde 200 na hora.
3. Processa depois: dedup atômica por id, ignora grupos/status.
4. `fromMe` (humano respondeu pelo celular): grava a mensagem e pausa a IA no contato.
5. Resolve contato por telefone normalizado (LID resolvido para número).
6. Mídia: baixa na hora (URL pré-assinada ~1 h) e guarda localmente.
7. Insere em `messages`; se auto-resposta ligada, chama a IA e envia pelo fluxo de envio.

```mermaid
sequenceDiagram
  participant WA as WhatsApp
  participant W as WuzAPI
  participant Z as ZapFlow webhook
  participant Q as Processamento
  participant DB as SQLite
  participant IA as IA
  WA->>W: mensagem
  W->>Z: POST evento + HMAC (rede interna)
  Z->>Z: valida HMAC
  Z-->>W: 200 imediato
  Z->>Q: enfileira evento
  Q->>DB: dedup atomica por id
  alt duplicado
    Q-->>Q: descarta
  else fromMe
    Q->>DB: grava mensagem e pausa IA
  else cliente
    Q->>W: baixa midia (URL pre-assinada)
    Q->>DB: resolve contato e grava mensagem
    Q->>IA: auto-resposta se ligada
    IA->>Q: texto
    Q->>W: envio (fila, digitando)
    W->>WA: mensagem
  end
```

## Contrato HTTP usado (WuzAPI)

Autenticação por token da instância no header; rotas de admin só na criação da instância.

- Sessão: conectar, desconectar, status, QR (o ZapFlow exibe o QR na ConnectionsHub/Onboarding).
- Webhook: configurar URL e eventos da instância (mensagens, recibos, conexão).
- Envio: texto, imagem, documento, áudio (ogg/opus), presença "digitando".
- Mídia recebida: URL pré-assinada vinda no evento.
- Webhook recebido: evento de mensagem (remetente, id, fromMe, tipo, mídia), de conexão e de QR/pareamento.

Nomes exatos de rota e campos ficam no módulo `server/providers/wuzapi/` e nos testes, que são a fonte de verdade.

## Operação

- **`WEBHOOK_FORMAT=json` obrigatório** no gateway. O formato `form` não é suportado: o webhook recebe 415 e o status mostra "Configure WEBHOOK_FORMAT=json no gateway".
- Salvar a configuração (token, HMAC, URLs) reaplica webhook e HMAC no gateway sem pedir novo QR; se falhar, a tela avisa "Reconecte para aplicar".
- Primeiro envio a celular BR sem JID conhecido consulta `/user/check`, grava o JID real em `whatsapp_jids` (pode não ter o 9º dígito) e falha com motivo claro se o número não está no WhatsApp.
- "Desconectar" só derruba a conexão; "Desvincular aparelho" faz logout e exige novo QR.
- O webhook da WuzAPI aceita corpo de até 40 MB (mídia em base64).

## Segurança

- Token de instância e segredo HMAC ficam em configuração cifrada do ZapFlow (`getDecryptedConnectionConfig`); nunca em docs, logs ou git.
- HMAC obrigatório no webhook; comparação em tempo constante; sem HMAC válido, 401.
- Rede: WuzAPI não é publicada; ZapFlow entra na rede `bf-wuzapi_internal` e usa `http://wuzapi:8080`.
- Webhook da WuzAPI aponta para o ZapFlow pela rede interna, nunca por URL pública.
- Token do webhook do ZapFlow (já existente) segue valendo para os demais provedores.
- Proxy por instância; prospecção isolada de números valiosos.

## Convivência com o original

- Todo código novo em `server/providers/wuzapi/` e testes `scripts/test-wuzapi-*.mjs`.
- Ganchos pequenos e localizados: entrada em `CONNECTION_GROUPS`, ramo no dispatcher, rota de webhook, textos de UI.
- Correções genéricas ficam em branch própria (`fix/robustez-whatsapp`), sem referência à WuzAPI, para PR no original.
- Remoção do Baileys é só no fork; o PR ao original não inclui essa remoção.
- Sincronizar com o original por merge frequente; conflitos concentrados nos ganchos.
