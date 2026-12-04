/**
 * Webhook à prova de reenvio:
 *  - responde 200 na hora, sem esperar a IA/resposta automática;
 *  - o mesmo webhook entregue 2x ao mesmo tempo grava 1 mensagem e gera 1 resposta;
 *  - mensagem fromMe (atendente respondendo pelo celular) entra como "human" e pausa a IA,
 *    sem eco das mensagens que o próprio ZapFlow enviou.
 *   node scripts/test-whatsapp-webhook-reenvio.mjs
 */
import assert from 'node:assert/strict';
import { startTestServer } from './lib/servidor-de-teste.mjs';
import { startFakeGateway, ativarGatewayFalso } from './lib/gateway-falso.mjs';

const gw = await startFakeGateway({ delayMs: 500 });
const { api, base, stop } = await startTestServer();
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await ativarGatewayFalso(api, gw.url);
  const { token } = (await api('/api/whatsapp/webhook-info')).json;
  const postar = (body) =>
    fetch(`${base}/api/whatsapp/webhook?token=${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const contato = async (phone) => (await api('/api/bootstrap')).json.contacts.find((c) => c.phone === phone);
  const conversa = async (phone) => (await api(`/api/contacts/${(await contato(phone)).id}/messages`)).json;
  const ate = async (cond, ms = 4000) => {
    for (let t = 0; t < ms; t += 50) {
      if (await cond()) return true;
      await espera(50);
    }
    return false;
  };

  const entrada = (phone, id, texto) => ({ event: 'messages.upsert', data: { key: { remoteJid: `${phone}@s.whatsapp.net`, fromMe: false, id }, message: { conversation: texto }, pushName: 'Cliente' } });
  const saida = (phone, id, texto) => ({ event: 'messages.upsert', data: { key: { remoteJid: `${phone}@s.whatsapp.net`, fromMe: true, id }, message: { conversation: texto } } });

  // IA responde sem debounce (sem chave de IA devolve o texto padrão); boas-vindas e palavras-chave desligadas.
  await api('/api/settings/auto-reply', { method: 'POST', body: { aiDebounceSec: 0, welcome: { enabled: false }, keywords: [] } });

  // 1) Responde 200 antes de a resposta sair (o gateway demora 500ms para aceitar o envio).
  const t0 = Date.now();
  const r1 = await postar(entrada('5566900000301', 'WAID-1', 'oi, tudo bem?'));
  assert.equal(r1.status, 200);
  assert.ok(Date.now() - t0 < 400, `200 imediato, sem esperar o envio (${Date.now() - t0}ms)`);
  assert.ok(await ate(async () => gw.requests.length >= 1), 'a resposta sai depois, em segundo plano');

  // 2) O mesmo webhook, duas vezes ao mesmo tempo: uma mensagem, uma resposta.
  const antes = gw.requests.length;
  const [a, b] = await Promise.all([postar(entrada('5566900000302', 'WAID-2', 'quero comprar')), postar(entrada('5566900000302', 'WAID-2', 'quero comprar'))]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.ok(await ate(async () => gw.requests.length > antes), 'uma resposta saiu');
  await espera(900); // dá tempo de uma eventual segunda resposta aparecer
  const msgs = await conversa('5566900000302');
  assert.equal(msgs.filter((m) => m.sender === 'client').length, 1, 'a mensagem do cliente foi salva uma vez');
  assert.equal(msgs.filter((m) => m.sender === 'ai').length, 1, 'uma única resposta da IA');
  assert.equal(gw.requests.length - antes, 1, 'um único envio ao gateway');
  assert.equal((await api('/api/bootstrap')).json.contacts.filter((c) => c.phone === '5566900000302').length, 1, 'um contato só');

  // 3) fromMe: o atendente respondeu pelo celular -> mensagem humana e IA pausada.
  assert.equal((await postar(saida('5566900000302', 'CEL-1', 'Oi! Sou eu, o atendente.'))).status, 200);
  assert.ok(await ate(async () => (await conversa('5566900000302')).some((m) => m.agent_name === 'Celular')), 'resposta do celular entrou na conversa');
  assert.equal((await conversa('5566900000302')).filter((m) => m.agent_name === 'Celular')[0].sender, 'human');
  const pausa = (await contato('5566900000302')).ai_paused_until;
  assert.ok(pausa && Date.parse(pausa) > Date.now(), 'a IA ficou pausada neste contato');
  // reenvio do mesmo fromMe não duplica
  await postar(saida('5566900000302', 'CEL-1', 'Oi! Sou eu, o atendente.'));
  await espera(300);
  assert.equal((await conversa('5566900000302')).filter((m) => m.agent_name === 'Celular').length, 1);

  // 4) Eco do que o próprio ZapFlow enviou (id devolvido no envio) não vira "enviada pelo celular".
  const alvo = await contato('5566900000302');
  const envio = (await api(`/api/contacts/${alvo.id}/send`, { method: 'POST', body: { text: 'Mensagem pelo ZapFlow' } })).json;
  assert.ok(envio.messageId && envio.waMessageId && envio.sent === true);
  const idDoGateway = gw.requests.length; // o gateway devolveu FAKE<n>
  await postar(saida('5566900000302', `FAKE${idDoGateway}`, 'Mensagem pelo ZapFlow'));
  await espera(400);
  const depois = await conversa('5566900000302');
  assert.equal(depois.filter((m) => m.body === 'Mensagem pelo ZapFlow').length, 1, 'sem eco duplicado da mensagem enviada pelo ZapFlow');

  // 5) fromMe de número que não é contato não vira lead.
  await postar(saida('5566900000399', 'CEL-9', 'conversa pessoal'));
  await espera(300);
  assert.equal(await contato('5566900000399'), undefined);

  console.log('✅ Webhook à prova de reenvio.');
} finally {
  stop();
  gw.stop();
}
