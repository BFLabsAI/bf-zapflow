# Termos de Uso do ZapFlow OS

Última atualização: 2 de dezembro de 2026

O ZapFlow OS é um CRM para WhatsApp de código aberto, distribuído sob a [licença MIT](./LICENSE). Ele roda na sua máquina ou no seu servidor. Ao instalar ou usar o ZapFlow, você concorda com estes termos.

## 1. O que o ZapFlow é

- Um software que **você** instala e opera. O autor não hospeda a sua instalação, não tem acesso ao seu banco de dados e não recebe as suas conversas, contatos ou chaves.
- É fornecido **"no estado em que se encontra"**, sem garantia de funcionamento contínuo, de resultado comercial ou de adequação a um uso específico (veja a licença MIT).

## 2. Quem responde pelo quê

Você, como quem instala e opera o ZapFlow, é o responsável por:

- **Dados dos seus clientes.** Pela LGPD (Lei 13.709/2018) você é o *controlador* dos dados pessoais que guardar no ZapFlow: nome, telefone, conversas, áudios, fotos e histórico. Cabe a você ter base legal para tratá-los, atender pedidos de acesso e exclusão e protegê-los.
- **Segurança da instalação.** Senha forte, backup da pasta `data/`, servidor atualizado e não expor a instalação sem HTTPS. A pasta `data/` guarda a sessão do WhatsApp, o banco e a chave de criptografia: não a publique.
- **Credenciais de terceiros.** Chaves de IA, Meta, Google, Pix e outras são suas e ficam sob a sua guarda.

## 3. WhatsApp

- **O QR Code (WuzAPI) não é oficial.** Ele imita o WhatsApp Web e não tem aval da Meta. O número pode ser **restringido ou banido** pelo WhatsApp, principalmente com disparo em massa, automação agressiva ou mensagens para quem não pediu. Você assume esse risco ao usar o QR.
- **API oficial (WhatsApp Cloud API).** Ao usá-la, você também se sujeita aos [Termos do WhatsApp Business](https://www.whatsapp.com/legal/business-terms) e à [Política do WhatsApp Business](https://business.whatsapp.com/policy), incluindo opt-in do cliente e regras de modelos de mensagem.
- **Respostas automáticas** são configuradas por você. O conteúdo enviado em seu nome é de sua responsabilidade.

## 4. Uso proibido

Não use o ZapFlow para:

- spam, disparo para listas compradas ou contatos sem consentimento;
- golpe, phishing, falsa identidade ou cobrança indevida;
- conteúdo ilegal, discriminatório, de ódio ou que viole direitos de terceiros;
- coleta ou venda de dados pessoais sem base legal;
- qualquer atividade que viole a lei brasileira ou os termos das plataformas integradas.

## 5. Inteligência artificial (BYOK)

- O ZapFlow usa a **sua própria chave** do provedor de IA (Claude, OpenAI, Gemini, Grok, DeepSeek, OpenRouter ou Ollama local).
- Quando a IA está ligada, o texto das conversas necessário para gerar a resposta é **enviado ao provedor escolhido**, sob os termos e a política de privacidade dele.
- O custo de uso da IA é cobrado pelo provedor diretamente a você.
- Respostas de IA podem conter erros. Revise o que for sensível: preço, prazo, saúde, jurídico e financeiro.

## 6. Pagamentos e Pix

O ZapFlow gera cobranças Pix com a chave que você informar. Ele **não** processa, intermedeia nem guarda dinheiro, e não confirma pagamentos sozinho. Confira sempre no seu banco.

## 7. Integrações de terceiros

Google Agenda/Meet, Meta, provedores de IA e APIs públicas têm termos próprios, podem mudar ou sair do ar sem aviso, e não são controlados pelo autor do ZapFlow.

## 8. Limitação de responsabilidade

Na extensão permitida pela lei, o autor e os contribuidores **não respondem** por perdas de dados, bloqueio de números, multas, lucros cessantes, custos de API ou qualquer dano decorrente do uso ou da impossibilidade de uso do ZapFlow.

## 9. Mudanças

Estes termos podem ser atualizados junto com o projeto. A versão em vigor é a deste arquivo no repositório.

## 10. Contato

Dúvidas: [@mongarde no X](https://x.com/mongarde) ou no [grupo do WhatsApp](https://chat.whatsapp.com/Ls9XNiIPoM0LmLYgsHRfPV).

---

*Este texto é um modelo para projetos de código aberto e não substitui orientação jurídica. Se você vai operar o ZapFlow comercialmente com dados de clientes, consulte um advogado.*
