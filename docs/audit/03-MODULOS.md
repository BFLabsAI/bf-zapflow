# Mapa de módulos (navegação)

Fonte: `src/App.tsx` (`NavTab`, `agentsSubTab`, `connSubTab`, `cashSubTab`). Persistência de aba: `localStorage` `zapflow-nav`.

## Dashboard (`tab=dashboard`)

- Visão bento com atalhos para cash/kanban/agents/inbox.
- Widgets: `src/components/BentoWidgets.tsx`.
- Dados: bootstrap (contatos, pedidos, etc.).

## Conversas (`inbox`)

- Lista de contatos + thread de `messages`.
- Envio texto/áudio; painel de contato.
- Dependência: WuzAPI conectada para entrega real.

## Funil & Pedidos (`kanban`)

- Funil de `contacts.stage` (novo → … → fechado).
- Esteira operacional de `orders.op_stage`.
- Segmentado funil vs pedidos.

## Clientes (`customers`)

- `src/components/CustomersModule.tsx` — carteira, filtros, origem.
- Liga tracking/origem quando houver campos `origin_*`.

## Rastreamento (`tracking`)

- `src/components/TrackingModule.tsx` + `server/tracking.mjs`.
- Links, cliques, overview, CSV Google Ads offline.
- Ver `08-TRACKING-ATRIBUICAO.md`.

## Agenda (`meetings`)

- CRUD `meetings` com `meet_url` (frequentemente placeholder Meet).
- Relaciona `contact_id`.

## Financeiro (`cash`)

- Subtabs: visão, pix, custos, estoque, prévia.
- Pix: `server/pix.mjs` (EMVCo).
- Expenses, products stock, orders revenue.

## Catálogo (`catalog`)

- Produtos `products` (+ suppliers).
- Usado por AI match e propostas.

## Conexões (`connections`)

Subtabs:

| Sub | Função |
|---|---|
| `wa` | Status/QR WuzAPI |
| `voice` | voice_config TTS |
| `ai` | ai_config BYOK |
| `mcp` | token MCP / info |

## Consulta / Sistema (`agents` + subtabs)

| Subtab | UI | Papel |
|---|---|---|
| `consulta` | `ConsultChat` | Cérebro NL — ver `06-CONSULTA-INTELLIGENCE.md` |
| `biblioteca` | catálogo 116 | Browse/teste |
| `conectadas` | `custom_tools` | Ferramentas salvas |
| `agentes` | CRUD agents | Prompts WA |
| `mapa` / nichos | `NicheCrmHub` | Playbooks por nicho (`niche-playbooks.mjs`) |

Rail também expõe atalho direto “Consulta”.

## Fluxograma (`workflow`)

- `WorkflowCanvas.tsx` edita `workflows.nodes_json/edges_json`.
- **Sem executor runtime** — visual/persistência apenas.

## Outros componentes

- `ZapFlowLogo` — hero animado Consulta.
- `LeadOpsMap` — board ops na bolha.
- `ConsultMindMap` — grafo visual.
- `VoiceMessagePlayer` — playback áudio.
- `origin.tsx` — helper origem (se usado no shell).

## Relacionamentos entre módulos

```
Tracking → Contacts.origin_* → Inbox/Clientes/Consulta
Inbox messages → AI agents → Contacts.dossier
Catalog products → Proposals / AI recommend
Consulta → applyConsultAction → Contacts/Kanban
Cash Pix → WhatsApp send
```
