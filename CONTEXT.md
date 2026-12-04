# Contexto do domínio

Glossário do ZapFlow OS (fork BF Labs). Termos usados no código e nas docs.

- **Contato**: pessoa do CRM; chave por telefone normalizado (`contacts.phone`, único).
- **Mensagem**: registro em `messages`, com `sender` (`client`, `ai`, `human`) e `meta_json` (id do provedor, mídia).
- **Provedor ativo**: transporte WhatsApp escolhido em `garimpo_connections.active.whatsapp`. Um por vez.
- **Provedores HTTP**: Meta oficial, Evolution, Z-API, UAZAPI, WAHA e WuzAPI.
- **WuzAPI**: API WhatsApp própria da BF Labs (fork Go/whatsmeow, `bf-wuzapi`). Único transporte não oficial após a troca.
- **Instância**: um número WhatsApp pareado dentro da WuzAPI (1 usuário/token WuzAPI, 1 proxy próprio).
- **Pareamento**: leitura do QR dentro da tela do ZapFlow.
- **LID**: identificador interno do WhatsApp (`@lid`) que pode chegar no lugar do telefone; precisa ser resolvido para o número.
- **9º dígito**: variação de números BR (com/sem o 9 após o DDD); o normalizador unifica.
- **Pausa da IA**: quando o humano responde (`fromMe`) ou assume a conversa, a IA para de responder naquele contato.
- **Auto-resposta**: `ai_config.autoReply`; a IA responde mensagens recebidas.
- **Fila de envio**: serializa envios por instância, com ritmo e "digitando" antes do texto.
- **Dedup**: descarte atômico de evento repetido do webhook (mesmo id de mensagem).
- **Webhook**: rota que recebe eventos do provedor; responde 200 na hora e processa depois. Validada por token e, na WuzAPI, por HMAC.
- **Mídia pré-assinada**: URL temporária (~1 h) da mídia recebida; baixar na hora.
- **Prospecção**: número de disparo/baixo valor; nunca compartilha IP/proxy com número valioso.
- **Código ZF**: `ZFxxxxx` no texto, usado para atribuição de campanha (`tracking.mjs`).
