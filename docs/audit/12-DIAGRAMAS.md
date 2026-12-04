# Diagramas (Mermaid)

## 1. Arquitetura geral

```mermaid
flowchart TB
  SPA[React_SPA]
  API[Express_4180]
  SQL[(SQLite_crm)]
  WA[WuzAPI]
  CAT[Public_API_Catalog_116]
  BYOK[BYOK_Providers]
  MCP[MCP_JSONRPC]

  SPA --> API
  API --> SQL
  API --> WA
  API --> CAT
  API --> BYOK
  API --> MCP
  WA --> SQL
```

## 2. Comunicação entre módulos

```mermaid
flowchart LR
  Track[Tracking] -->|origin_fields| Contacts
  Contacts --> Inbox
  Contacts --> Kanban
  Contacts --> Consulta
  Catalog[Products] --> AI[WA_AI]
  Catalog --> Proposals
  Consulta -->|applyConsultAction| Contacts
  Cash[Pix] -->|send| WA
  Inbox --> WA
```

## 3. Fluxo de mensagens WhatsApp

```mermaid
sequenceDiagram
  participant U as Usuario_WA
  participant B as WuzAPI
  participant API as Express
  participant DB as SQLite
  participant AI as ai.mjs

  U->>B: mensagem
  B->>API: messages.upsert
  API->>DB: upsert contact + insert message
  API->>AI: processIncomingMessage
  AI->>DB: attributeFromText / dossier
  AI->>BYOK: callBYOK
  AI->>DB: insert ai message
  AI->>B: sendWhatsAppText
  B->>U: resposta
```

## 4. Execução dos agentes WA

```mermaid
flowchart TD
  Msg[Inbound_text] --> Heur[Heuristica_CNJ_URL_preco]
  Heur --> Pick[Escolhe_1_agent]
  Pick --> Prompt[system_prompt_plus_context]
  Prompt --> LLM{callBYOK_ok?}
  LLM -->|sim| Text[LLM_text]
  LLM -->|nao| FB[Fallback_PT]
  Text --> Save[Update_dossier_Insert_msg]
  FB --> Save
  Save --> Send[sendWhatsAppText]
```

## 5. Fluxo atual da Consulta

```mermaid
flowchart TD
  Q[Pergunta] --> Typo[fixTypos]
  Typo --> Orch{orchestrate?}
  Orch -->|yes| Out
  Orch -->|no| CRM{answerCrmIntel?}
  CRM -->|yes| Out
  CRM -->|no| Focus{ops_focus?}
  Focus --> Hard{detectRoute?}
  Hard -->|no| Reason[reasoner_tools]
  Hard -->|yes| Route[executeRoute_hitCatalog]
  Reason --> Out[packOut_humanize]
  Route --> Out
  Out --> UI[ConsultChat]
```

## 6. Relacionamentos do CRM (ER lógico)

```mermaid
erDiagram
  contacts ||--o{ messages : has
  contacts ||--o{ proposals : has
  contacts ||--o{ meetings : has
  contacts ||--o{ orders : has
  contacts }o--o| products : recommended
  products }o--o| suppliers : supplied_by
  tracking_links ||--o{ tracking_clicks : generates
  tracking_clicks }o--o| contacts : attributed
  agents ||--o{ messages : named_in
  consult_chats ||--|| consult_chats : self_json
  kg_nodes ||--o{ kg_edges : src_dst
```

## 7. Aquisição e conversão

```mermaid
flowchart LR
  Ad[Anuncio_ou_post] --> Link["/r/slug"]
  Link --> Click[tracking_clicks_ZF]
  Click --> WA[wa.me_com_codigo]
  WA --> Msg[Primeira_msg]
  Msg --> Attr[origin_on_contact]
  Attr --> Funil[stages]
  Funil --> Order[orders_or_fechado]
  Order --> ROI[tracking_overview]
```
