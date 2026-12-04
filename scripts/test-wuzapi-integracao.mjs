/**
 * WuzAPI de ponta a ponta contra um gateway falso: conectar (QR + webhook cadastrado), webhook assinado,
 * dedup, fromMe, eco do próprio envio, LID, envio de texto e de áudio.
 *   node scripts/test-wuzapi-integracao.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestServer } from './lib/servidor-de-teste.mjs';
import { startFakeWuzapi, ativarWuzapiFalsa, eventoMensagem, postarWebhook, HMAC_FALSO } from './lib/wuzapi-falso.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gw = await startFakeWuzapi();
const { api, base, stop } = await startTestServer();
const esperar = async (cond, ms = 4000) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; ) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
};
const contato = async (phone) => (await api('/api/bootstrap')).json.contacts.find((c) => c.phone === phone);
const mensagens = async (id) => (await api(`/api/contacts/${id}/messages`)).json;

try {
  // 0) Sem WuzAPI configurada o webhook fecha (nunca aceita "porque não há segredo").
  assert.equal((await postarWebhook(base, 'qualquer', eventoMensagem({ id: 'X0', chat: '5566900000200@s.whatsapp.net', text: 'oi' }))).status, 503);

  // 1) Provedor ativo, sem sessão: status vem do gateway.
  const ativo = await ativarWuzapiFalsa(api, gw);
  assert.equal(ativo.status, 200, ativo.text);
  assert.equal(ativo.json.resumo.whatsapp.ativo, 'wuzapi');
  assert.equal(JSON.stringify(ativo.json).includes('tok-wuzapi'), false, 'o token nunca volta para a tela');
  assert.equal((await api('/api/whatsapp/status')).json.status, 'disconnected');

  // 2) Conectar: devolve o QR e registra webhook (token na URL), HMAC e eventos.
  const conectar = await api('/api/whatsapp/connect', { method: 'POST' });
  assert.equal(conectar.json.status, 'qr');
  assert.equal(conectar.json.qrDataUrl, 'data:image/png;base64,QRFALSO');
  assert.equal(conectar.json.activeProvider, 'wuzapi');
  const hook = new URL(gw.state.webhook);
  assert.equal(`${hook.origin}${hook.pathname}`, 'http://zapflow:4180/api/whatsapp/webhook/wuzapi');
  const token = gw.webhookToken();
  assert.ok(token && token.length >= 20, 'token do webhook gerado automaticamente');
  assert.equal(gw.state.hmac, HMAC_FALSO);
  const reg = gw.requests.find((r) => r.path === '/webhook');
  for (const e of ['Message', 'ReadReceipt', 'Connected', 'Disconnected', 'LoggedOut', 'QR']) assert.ok(reg.body.events.includes(e), `evento ${e} assinado`);

  // 3) Pareou no celular: o próximo status já mostra conectado (a tela faz polling).
  gw.pair();
  const st = (await api('/api/whatsapp/status')).json;
  assert.equal(st.status, 'connected');
  assert.equal(st.qrDataUrl, null);
  assert.equal((await api('/api/system/connections/whatsapp/wuzapi/test', { method: 'POST' })).json.ok, true);

  // 4) Webhook: token e HMAC válidos criam contato + mensagem e disparam a resposta automática.
  const chat = '5566900000200@s.whatsapp.net';
  const r1 = await postarWebhook(base, token, eventoMensagem({ id: 'W1', chat, text: 'Oi, quanto custa?', name: 'Dani' }));
  assert.equal(r1.status, 200);
  assert.ok(await esperar(() => gw.sends('text').length >= 1), 'a resposta automática saiu pelo gateway');
  const dani = await contato('5566900000200');
  assert.equal(dani.name, 'Dani');
  assert.equal(gw.sends('text')[0].body.Phone, '5566900000200');
  assert.equal(gw.sends('text')[0].token, 'tok-wuzapi-de-teste');

  // 5) Recusas: sem token, token errado, sem HMAC, HMAC errado.
  const corpo = eventoMensagem({ id: 'W2', chat: '5566900000201@s.whatsapp.net', text: 'invasor' });
  assert.equal((await postarWebhook(base, null, corpo)).status, 401);
  assert.equal((await postarWebhook(base, 'errado', corpo)).status, 401);
  assert.equal((await postarWebhook(base, token, corpo, { hmac: '' })).status, 401);
  assert.equal((await postarWebhook(base, token, corpo, { hmac: 'x'.repeat(40) })).status, 401);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(await contato('5566900000201'), undefined, 'nada recusado vira contato');

  // 6) Reentrega do mesmo webhook: continua 1 mensagem do cliente.
  await postarWebhook(base, token, eventoMensagem({ id: 'W1', chat, text: 'Oi, quanto custa?', name: 'Dani' }));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await mensagens(dani.id)).filter((m) => m.sender === 'client').length, 1, 'mensagem repetida não duplica');

  // 7) Atendente respondeu pelo celular (fromMe): grava como humano e pausa a IA.
  await postarWebhook(base, token, eventoMensagem({ id: 'W3', chat, fromMe: true, text: 'Já te respondo!' }));
  assert.ok(await esperar(async () => (await mensagens(dani.id)).some((m) => m.sender === 'human' && m.body === 'Já te respondo!')));
  assert.ok((await contato('5566900000200')).ai_paused_until, 'a automação pausou neste contato');

  // 8) Eco do que o próprio ZapFlow enviou NÃO vira "enviada pelo celular" nem duplica.
  const lia = (await api('/api/contacts', { method: 'POST', body: { name: 'Lia', phone: '5566900000210' } })).json;
  const textosAntes = gw.sends('text').length;
  const envio = await api(`/api/contacts/${lia.id}/send`, { method: 'POST', body: { text: 'Pedido confirmado!' } });
  assert.equal(envio.json.sent, true);
  assert.equal(envio.json.provider, 'wuzapi');
  assert.equal(gw.sends('text').length, textosAntes + 1);
  assert.deepEqual(gw.sends('text').at(-1).body, { Phone: '5566900000210', Body: 'Pedido confirmado!' }, 'texto sem presença dupla: só o envio');
  const chatLia = '5566900000210@s.whatsapp.net';
  await postarWebhook(base, token, eventoMensagem({ id: envio.json.waMessageId, chat: chatLia, fromMe: true, text: 'Pedido confirmado!' }));
  await postarWebhook(base, token, eventoMensagem({ id: 'ECO-SEM-ID', chat: chatLia, fromMe: true, text: 'Pedido confirmado!' }));
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await mensagens(lia.id)).filter((m) => m.sender === 'human').length, 1, 'só a original, sem "enviada pelo celular"');
  assert.equal((await mensagens(lia.id)).filter((m) => m.agent_name === 'Celular').length, 0, 'o eco não vira "Celular"');

  // 9) LID sem telefone: não descarta, e a resposta vai para o JID @lid.
  const lidChat = '987654321098765@lid';
  await postarWebhook(base, token, eventoMensagem({ id: 'L1', chat: lidChat, text: 'Oi, tudo bem?', name: 'Beto' }));
  assert.ok(await esperar(() => gw.sends('text').some((s) => s.body.Phone === lidChat)), 'resposta para o @lid');
  assert.ok(await contato('987654321098765'), 'contato guardado pelos dígitos do LID');
  // Conversa @lid com o número real (SenderAlt): contato pelo telefone.
  await postarWebhook(base, token, eventoMensagem({ id: 'L2', chat: '111222333444555@lid', senderAlt: '556699990001@s.whatsapp.net', text: 'Olá', name: 'Cris' }));
  assert.ok(await esperar(async () => (await contato('5566999990001'))?.name === 'Cris'), 'telefone vindo no SenderAlt, com 9º dígito normalizado');

  // 10) Áudio (TTS/gravado) sai como nota de voz ogg/opus para o telefone normalizado.
  const audio = await api(`/api/contacts/${lia.id}/audio-upload`, { method: 'POST', body: { dataUrl: `data:audio/ogg;base64,${Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24)]).toString('base64')}` } });
  assert.equal(audio.status, 200, audio.text);
  assert.equal(audio.json.wa.sent, true, JSON.stringify(audio.json.wa));
  assert.equal(audio.json.wa.provider, 'wuzapi');
  const envioAudio = gw.sends('audio').at(-1).body;
  assert.equal(envioAudio.Phone, '5566900000210');
  assert.equal(envioAudio.PTT, true);
  assert.match(envioAudio.Audio, /^data:audio\/ogg;base64,/);
  assert.ok(gw.requests.some((r) => r.path === '/chat/presence' && r.body.Media === 'audio'), 'gravando áudio...');

  // 11) Mídia recebida (base64 no webhook): imagem abre na página; "documento" de tipo estranho só baixa; sempre nosniff.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await postarWebhook(base, token, eventoMensagem({ id: 'M1', chat, media: { part: 'imageMessage', mimeType: 'image/png', base64: png.toString('base64') } }));
  await postarWebhook(base, token, eventoMensagem({ id: 'M2', chat, media: { part: 'documentMessage', mimeType: 'text/html', base64: Buffer.from('<script>1</script>').toString('base64') } }));
  const metaDe = async (id) => (await mensagens(dani.id)).map((m) => JSON.parse(m.meta_json || '{}')).find((m) => m.waId === id);
  assert.ok(await esperar(async () => (await metaDe('M1'))?.imageUrl && (await metaDe('M2'))?.fileUrl));
  const img = await api((await metaDe('M1')).imageUrl);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(img.headers.get('content-disposition'), null, 'imagem segura abre inline');
  const doc = await api((await metaDe('M2')).fileUrl);
  assert.equal(doc.headers.get('x-content-type-options'), 'nosniff');
  assert.match(doc.headers.get('content-disposition') || '', /^attachment/, 'tipo desconhecido só baixa');
  for (const id of ['M1', 'M2']) fs.rmSync(path.join(ROOT, 'data', 'media', path.basename((await metaDe(id)).imageUrl || (await metaDe(id)).fileUrl)), { force: true });

  console.log('✅ Integração WuzAPI: conexão, webhook assinado, dedup, fromMe, eco, LID e envios.');
} finally {
  stop();
  gw.stop();
}
