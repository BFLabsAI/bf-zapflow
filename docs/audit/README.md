# Auditoria ZapFlow OS — índice

Documentação técnica gerada por inspeção do código em `/Users/matheus/Desktop/zapflow-ai` (**sem alteração de runtime da aplicação**; apenas estes arquivos em `docs/audit/`).

Objetivo: permitir a um arquiteto entender o sistema e planejar a evolução da **Consulta**.

## Documentos

| # | Arquivo | Conteúdo |
|---|---|---|
| 00 | [00-VISAO-GERAL.md](00-VISAO-GERAL.md) | Stack, pastas, infra, auth |
| 01 | [01-ARQUITETURA.md](01-ARQUITETURA.md) | Camadas e fronteiras |
| 02 | [02-INVENTARIO-APIS.md](02-INVENTARIO-APIS.md) | **116 APIs** individuais |
| 03 | [03-MODULOS.md](03-MODULOS.md) | Navegação e telas |
| 04 | [04-WHATSAPP-COMUNICACAO.md](04-WHATSAPP-COMUNICACAO.md) | WuzAPI, msgs, áudio |
| 05 | [05-AGENTES-IA.md](05-AGENTES-IA.md) | Agentes WA + analistas Consulta |
| 06 | [06-CONSULTA-INTELLIGENCE.md](06-CONSULTA-INTELLIGENCE.md) | Pipeline intel completo |
| 07 | [07-BANCO-DE-DADOS.md](07-BANCO-DE-DADOS.md) | Tabelas e relações |
| 08 | [08-TRACKING-ATRIBUICAO.md](08-TRACKING-ATRIBUICAO.md) | UTM / ZF / conversão |
| 09 | [09-AUTOMACOES.md](09-AUTOMACOES.md) | Gatilhos reais vs canvas |
| 10 | [10-SEGURANCA.md](10-SEGURANCA.md) | Riscos, segredos, LGPD |
| 11 | [11-DIAGNOSTICO.md](11-DIAGNOSTICO.md) | Completo / parcial / fake |
| 12 | [12-DIAGRAMAS.md](12-DIAGRAMAS.md) | Mermaid |
| 13 | [13-AUDITORIA-INTELIGENCIA-CONSULTA-2.md](13-AUDITORIA-INTELIGENCIA-CONSULTA-2.md) | Stress NL + inteligência Consulta 2.0 |

## Leituras rápidas por persona

- **Arquiteto Consulta:** 06 → 11 → 02 → 05  
- **Integrações:** 02 → 04 → 08  
- **Dados:** 07 → 12  
- **Risco:** 10 → 11  

## Regras seguidas

- Baseado em código e schema reais.
- Diferencia implementado vs parcial vs decorativo.
- Credenciais não foram copiadas para a documentação.
- Contagens SQLite são snapshot do host da auditoria.

## Não verificado em runtime profundo

- Saúde HTTP live de cada uma das 116 URLs no instante da auditoria.
- Sessão da WuzAPI pareada ou não neste momento.
- Conteúdo completo de todos os `settings` (apenas chaves/estrutura).
