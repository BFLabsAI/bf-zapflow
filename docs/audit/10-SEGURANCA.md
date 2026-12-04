# Segurança e governança

**Atenção:** esta seção descreve riscos observados no código. Nenhum segredo é reproduzido aqui.

## Permissões e acesso

- API REST da app: **sem autenticação**.
- CORS aberto (`cors()`).
- Bind default `0.0.0.0:4180` — acessível na LAN.
- MCP: Bearer ou query `token` comparado a `settings.mcp_token`.
- Bootstrap/`/api/mcp/info` podem expor o token MCP (observado no código de resposta).

## Isolamento multi-cliente

- **Inexistente** — um SQLite = uma operação.

## Controle de acesso às APIs

- Catálogo público: sem ACL.
- `custom_tools` podem apontar a URLs arbitrárias (SSRF risk se host exposto).
- Teste de tools pela UI sem auth de usuário.

## Segredos

Armazenados em `settings` (SQLite), tipicamente plaintext:
- `ai_config.apiKey`
- `voice_config.elevenLabsKey` / openai key
- `pix_config.key`
- `mcp_token`
- Sessão do WhatsApp fica na WuzAPI (fora do processo e do volume do ZapFlow)

UI mascara parcialmente chaves AI no bootstrap; não tratar isso como cofre.

Variáveis de ambiente: `HOST`, `PORT` — não há vault .env obrigatório no repo.

## Proteção de dados / LGPD

- Contatos e mensagens em disco local.
- DataJud: código comenta evitar dados sensíveis de partes.
- Sem consent management, retenção configurável, ou anonimização.
- `/api/audio` e `/api/media` sem auth.

## Auditoria

- Sem tabela de audit log de ações admin.
- Consulta registra tools usados na resposta (`toolsUsed` / sources) — não é audit compliance.
- MCP e action CRM não geram trilha imutável dedicada.

## Limites dos agentes

- WA: sem rate limit / spend cap / allowlist de tools reais.
- Consulta: `propose_crm_action` exige confirmação UI (`allowSensitive=false` no reasoner); `POST /api/consult/action` ainda é chamável direto sem segundo fator.

## Riscos de ações autônomas

- Auto-reply pode falar com cliente real se WA conectado + autoReply on.
- MCP `send_whatsapp_message` / `move_pipeline_stage` com token = poder total no CRM.
- Reasoner não inventa números de propósito, mas pode **interpretar mal** SQL/LIKE.

## Hardcodes sensíveis de design

- APIKey pública DataJud CNJ no catálogo/packs (pública por desenho CNJ; ainda assim versionada no código).
