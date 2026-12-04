# Arquitetura

## Estilo

Monólito full-stack local: UI React + API Express + SQLite + socket WhatsApp no mesmo processo.

## Camadas

1. **Apresentação** — `src/App.tsx` e componentes.
2. **API HTTP** — `server/index.mjs` (REST + MCP + estáticos).
3. **Domínio** — `whatsapp-wuzapi`, `ai`, `tracking`, `pix`, `voice`, `consult*`, `mcp`, `packs`.
4. **Intel Consulta** — `server/intel/*` (reasoner, tools, search, graph, memory).
5. **Persistência** — `server/db.mjs` + `data/crm.sqlite`.

## Padrões observados

- Settings key/value JSON em `settings`.
- IDs string com prefixo (`cnt_`, `ag_`, `lrn_`, …) via `uid()`.
- Bootstrap único hidrata a SPA.
- Consulta: pipeline em funil (atalhos → CRM intel → reasoner → rotas → soft refuse).

## Fronteiras

| Sistema | Entrada | Saída |
|---|---|---|
| Inbox WA | webhook WuzAPI | SQL messages + opcional reply |
| Consulta | POST `/api/consult` | JSON answer + board meta |
| Tracking | GET `/r/:slug` | click + redirect wa.me |
| MCP | POST `/mcp` | tools/call side effects |
| Pix | rotas cash | EMV / envio texto/áudio |

## O que não existe

- Message bus / workers.
- Camada de autorização por papel.
- Executor de `workflows.nodes_json`.
- Tool-calling nativo dos agentes WhatsApp (`tools_json` é metadado).

## Diagrama

Ver `12-DIAGRAMAS.md` (arquitetura geral e módulos).
