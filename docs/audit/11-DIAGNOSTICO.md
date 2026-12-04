# Diagnóstico técnico

## Completas (operacionais no código)

- CRM local: contatos, mensagens, funil, pedidos, produtos, despesas, agenda (CRUD).
- WhatsApp (WuzAPI) connect/QR/send/receive texto.
- BYOK multi-provider para reply WA e plano reasoner.
- Tracking link → ZF code → first-touch.
- Pix EMV + envio.
- Catálogo 116 + hitCatalog + UI biblioteca/conectadas.
- Consulta: rotas públicas, dossiês CNPJ/domínio, CRM intel, reasoner/tools, FTS+embed local, learnings, graph, histórico chats.
- MCP server com tools reais de CRM/WA.

## Parciais

- Agentes WA: prompts ok; `tools_json` não executa.
- Voice: TTS outbound ok; inbound STT / autoVoiceReply não.
- Meet URLs: placeholders frequentes.
- Workflows: editor sem runner.
- Embeddings “semânticos”: hash local (útil) ≠ modelo neural; API embed só com chave.
- Orquestrador Consulta: multi-agente scripted, não LLM collaborative.
- Reconnect WA automático: incompleto.
- custom_tools vs Consulta runtime: desacoplados.

## Simuladas / decorativas

- Nós do WorkflowCanvas (trigger/agent/followup) sem engine.
- Algumas APIs `stable:false` (DataJud) — “integradas” mas frequentemente falham upstream.
- cat_webhook / httpbin: demo.

## Sem integração real

- Google Calendar API, Meta Ads API, WhatsApp Cloud API oficial.
- Multi-tenant / login.
- Fila de jobs / workers.
- Transcrição de áudio inbound.

## Duplicação

- `hitCatalog` em `consult.mjs` e `intel/catalog-runtime.mjs`.
- Soft refuse / method refuse sobrepostos conceitualmente.
- Mindmap estático fallback ainda referenciado se graph falhar.

## Gargalos

- Who-is / dossiê: fan-out HTTP sequencial/paralelo no request do usuário.
- Reindex FTS+embeddings no boot / writes.
- SQLite single-writer sob load LAN multi-aba.
- Bundle frontend grande (aviso Vite >500kB).

## Escalabilidade

- Desenhado para **uma operação local**, não SaaS multi-tenant.
- (Resolvido na troca para a WuzAPI: a sessão do WhatsApp saiu do processo do Express.)
- Sem horizontal scaling session-aware.

## Oportunidades de reutilização

- Tool registry da Consulta poderia alimentar agentes WA (hoje não).
- Context Engine já junta msgs/orders/origem — base para AI OS.
- MCP tools ≈ subset do que a Consulta já faz via registry.
- Tracking origin_* já alimenta CRM intel/campanhas.

## Não confundir arquivo ≠ feature

| Arquivo existe | Feature runtime |
|---|---|
| `WorkflowCanvas.tsx` | Persistência visual only |
| `agents.tools_json` | Labels |
| `voice_config.autoVoiceReply` | Setting morta |
| `consult-corpus.jsonl` | Ajuda match utterances; não é LLM training online |
| 117 `custom_tools` | UI/teste; Consulta usa catálogo JS |
