# Automações e processos

## Inventário do que roda de verdade

### 1) Auto-reply WhatsApp
- **Gatilho:** mensagem inbound (webhook WuzAPI)
- **Condição:** `ai_config.autoReply !== false`
- **Ação:** `processIncomingMessage` + `sendWhatsAppText`
- **Falha:** fallback texto se BYOK falhar; erros de rede WA não têm fila de retry dedicada

### 2) Atribuição de tracking
- **Gatilho:** texto com `ZFxxxxx` no inbound
- **Ação:** update click + origin_* first-touch

### 3) Packs heurísticos no inbound
- CNJ na mensagem → DataJud
- URL → `auditLeadWebsite`
- Preço → escolhe closer

### 4) Consulta reasoner / auto-learn
- **Gatilho:** pergunta NL / botão Auto-aprender / pós-investigação com muitos stale leads
- **Ação:** tools + possível `consult_learnings`

### 5) MCP tools/call
- **Gatilho:** cliente MCP externo autenticado
- **Ações:** listar contatos, enviar WA, mover stage, proposta, meeting, DataJud, audit site

### 6) Pix / propostas / áudio
- Disparos manuais pela UI → possíveis envios WA

## Workflow canvas

- **Persistido:** sim (`workflows`)
- **Gatilhos/condições/ações executadas:** **não** — sem runner

## Webhooks

- Catálogo `cat_webhook` / custom_tools apontando URLs: **outbound teste**, não automação de domínio.
- Sem inbound webhook genérico de eventos CRM.

## Filas / async

- Não há Bull/Rabbit/SQS.
- Timeouts em fetch (ex. 20s catalog).
- Webhook da WuzAPI event-driven (200 imediato, processa depois).

## Tratamento de falhas

- Try/catch local por rota.
- DataJud/APIs instáveis: erro devolvido ao usuário/consulta.
- Sem dead-letter / replay.
