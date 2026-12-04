# Visão geral do ZapFlow OS

Documento de auditoria (somente leitura do código). Projeto em `/Users/matheus/Desktop/zapflow-ai`.

## O que é

CRM operacional local focado em WhatsApp + funil + financeiro leve + **Consulta** (console de investigação NL sobre APIs públicas e dados do próprio CRM). Marca na UI: “ZapFlow PRO / Operação local”.

## Stack

| Camada | Tecnologia |
|---|---|
| Frontend | React 19, Vite 6, TypeScript (check), CSS monolítico `src/styles.css`, Lucide, `@xyflow/react` (canvas de workflow) |
| Backend | Node.js ESM, Express 5 (`server/index.mjs`) |
| Banco | SQLite via `node:sqlite` `DatabaseSync` — arquivo `data/crm.sqlite` (WAL) |
| WhatsApp | WuzAPI (`server/providers/wuzapi/`, sessão no container da WuzAPI) |
| Áudio | `msedge-tts` (builtin), opcional ElevenLabs / OpenAI TTS / VoiceStudio URL |
| IA (BYOK) | OpenAI-compatible, Anthropic, Gemini, Ollama — config em `settings` |
| Build | `npm run build` → `dist/`; `npm start` serve API + estáticos |

Dependências relevantes: ver `package.json`. Sem Redis, sem fila, sem Postgres, sem auth framework.

## Arquitetura geral

- **Monólito local:** um processo Node escuta `HOST` (default `0.0.0.0`) porta `4180`.
- **SPA** React consome `/api/*`.
- **Módulos de domínio** em `server/*.mjs`; inteligência da Consulta em `server/intel/*`.
- **Estado UI** de navegação em `localStorage` (`zapflow-nav`, tema, prompts da Consulta).

Não há filas assíncronas dedicadas: trabalho é request/response + webhooks da WuzAPI.

## Estrutura de diretórios (relevante)

```
zapflow-ai/
  src/                 # React (App.tsx = shell + módulos)
  server/              # Express + domínio
    intel/             # Reasoner, tools, graph, memory, search
  data/                # crm.sqlite, audio, media
  scripts/             # corpus, connect-apis, test-consult-nl
  docs/audit/          # esta auditoria
  dist/                # build frontend
```

## Frontend × backend

- Shell: `src/App.tsx` — tabs `NavTab`, sidebar, bootstrap `GET /api/bootstrap`.
- Consulta: `src/components/ConsultChat.tsx` + `LeadOpsMap` + `ConsultMindMap`.
- Backend monta rotas em `server/index.mjs` e importa serviços.

## Banco

SQLite único, multi-tabela (ver `07-BANCO-DE-DADOS.md`). Sem multiempresa / multiusuário.

## Infraestrutura

- Processo local / LAN.
- Sem Docker obrigatório no repo.
- Sem CDN / cloud managed DB.

## Serviços externos

- 116 HTTP públicos do catálogo.
- Provedores BYOK (se chave configurada).
- WhatsApp via WuzAPI (não oficial) ou Meta Cloud API.
- TTS provedores conforme `voice_config`.
- MCP JSON-RPC em `/mcp` (token em settings).

## Autenticação e autorização

**Ausentes** na API da aplicação. Qualquer cliente que alcance a porta pode ler/alterar dados, enviar WhatsApp (se conectado) e mudar settings. MCP exige Bearer/`token` vs `mcp_token`.

## Multiusuário / multiempresa

**Não aplicável** no código atual — uma operação, um SQLite.

## Dúvidas / não confirmado em runtime

- Estabilidade real de cada uma das 116 APIs no momento da leitura (só flags `stable` e comentários no catálogo).
- Se a WuzAPI está pareada agora (estado da sessão no gateway; não inspecionado nesta auditoria).
