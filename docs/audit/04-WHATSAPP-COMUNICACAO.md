# WhatsApp e comunicação

Atualizado na troca do Baileys pela WuzAPI ([ADR 0001](../adr/0001-wuzapi-substitui-baileys.md), [arquitetura](../arquitetura/whatsapp-wuzapi.md)). O estado anterior (Baileys embutido, sessão em `data/`) é histórico e foi removido.

Fonte principal: `server/whatsapp-wuzapi.mjs` e `server/providers/wuzapi/`, `server/whatsapp-dispatcher.mjs`, rotas em `server/index.mjs`, TTS `server/voice.mjs`.

## Conexão

- Transporte: WuzAPI (BF Labs, fork do whatsmeow) em container; a sessão fica lá, fora do processo do ZapFlow.
- Pareamento por QR dentro de Conexões → WhatsApp (e no onboarding): `connect` cadastra webhook, HMAC e eventos e devolve o QR.
- HTTP: `GET/POST /api/whatsapp/status|connect|disconnect`; status `disconnected|connecting|qr|connected` consultado no gateway.
- Provedor padrão sem Meta configurada: `wuzapi`.

## Recepção

- Webhook `POST /api/whatsapp/webhook/wuzapi`: token na URL + HMAC (`x-hmac-signature`) sobre o corpo cru; responde 200 e processa depois.
- Dedup atômica por `messages.wa_id`; grupos e status ignorados; `fromMe` pausa a IA (eco do próprio envio é reconhecido).
- Mídia (áudio, imagem, documento) baixada na hora para `data/media`; áudio transcrito se houver provedor em Conexões → Transcrição.
- LID sem telefone: contato pelos dígitos do LID e resposta ao JID `@lid` (tabela `whatsapp_jids`).

## Envio

- Envio único pelo dispatcher (`sendWhatsAppTextUnified`, `sendWhatsAppAudioUnified`), com fila por destinatário e "digitando…".
- Áudio TTS (mp3) convertido para ogg/opus por ffmpeg e enviado como nota de voz.
- Usado por Inbox, MCP, Pix, propostas.

## Identificação de clientes

- Chave: `contacts.phone` UNIQUE (normalizado, 9º dígito BR).
- Atribuição de campanha: código `ZFxxxxx` no texto → `attributeFromText` (`tracking.mjs`).

## Provedor

- WuzAPI é não oficial: risco de bloqueio do número; usar proxy próprio por instância. Meta Cloud API segue como opção oficial.
- Evolution, Z-API, UAZAPI e WAHA continuam disponíveis pelo webhook genérico.

## Limitações

- Sem multi-device enterprise / filas de atendimento humanas avançadas.
- Sem labels/broadcast API Meta; grupo ignorado.
- Quem usava o QR local precisa parear de novo pela WuzAPI.
