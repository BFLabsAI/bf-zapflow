/**
 * Mídia recebida pela WuzAPI: o áudio é baixado, transcrito e entra como texto; sem transcrição fica para o
 * atendente; reentrega não baixa de novo; falha de download não perde a mensagem. Também o mapa de LID/JID.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-wuzapi-midia.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { db } = await import('../server/db.mjs');
const { processWuzapiEvent } = await import('../server/whatsapp-wuzapi.mjs');
const { parseWebhook, downloadMedia } = await import('../server/providers/wuzapi/index.mjs');
const { destinationFor, phoneForLid } = await import('../server/whatsapp-jids.mjs');
const { eventoMensagem } = await import('./lib/wuzapi-falso.mjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zf-midia-'));
const download = (m) => downloadMedia(m, { dir });
const chamadas = [];
const handleInbound = async (input) => (chamadas.push(input), { contactId: 'c1' });
const recordOutgoing = async (input) => (chamadas.push({ fromMe: true, ...input }), { ok: true });
const send = async () => ({ sent: true });
const evento = (o) => parseWebhook(eventoMensagem(o));
const audio = (id, extra = {}) => evento({ id, chat: '5566900000300@s.whatsapp.net', media: { part: 'audioMessage', mimeType: 'audio/ogg; codecs=opus', base64: Buffer.from('OggS-audio-de-teste').toString('base64') }, ...extra });

try {
  // 1) Áudio com provedor de transcrição: o texto transcrito vira a mensagem e a IA pode responder.
  let pedido;
  const transcribe = async (buffer, mime) => ((pedido = { bytes: buffer.length, mime }), 'quero dois bolos para sábado');
  await processWuzapiEvent(audio('A1'), { handleInbound, recordOutgoing, send, download, transcribe });
  assert.equal(chamadas[0].text, 'quero dois bolos para sábado');
  assert.equal(chamadas[0].skipAutomation, false);
  assert.equal(chamadas[0].phone, '5566900000300');
  assert.equal(chamadas[0].waId, 'A1');
  assert.equal(chamadas[0].meta.transcription, 'quero dois bolos para sábado');
  assert.match(chamadas[0].meta.audioUrl, /^\/api\/media\/wa_A1-[0-9a-f]{8}\.ogg$/);
  assert.equal(pedido.bytes, Buffer.from('OggS-audio-de-teste').length);
  assert.ok(fs.existsSync(path.join(dir, path.basename(chamadas[0].meta.audioUrl))), 'arquivo guardado');

  // 2) Sem transcrição: mensagem salva com o áudio tocável, sem resposta automática.
  await processWuzapiEvent(audio('A2'), { handleInbound, recordOutgoing, send, download, transcribe: async () => null });
  assert.equal(chamadas[1].text, '🎤 Áudio recebido (sem transcrição)');
  assert.equal(chamadas[1].skipAutomation, true);

  // 3) Falha de download não perde a mensagem.
  await processWuzapiEvent(audio('A3'), { handleInbound, recordOutgoing, send, download: async () => { throw new Error('URL expirou'); }, transcribe });
  assert.match(chamadas[2].text, /não foi possível baixar/);
  assert.equal(chamadas[2].skipAutomation, true);

  // 4) Imagem com legenda: a legenda vira o texto (a IA responde) e a imagem fica anexada.
  await processWuzapiEvent(evento({ id: 'I1', chat: '5566900000300@s.whatsapp.net', media: { part: 'imageMessage', mimeType: 'image/jpeg', caption: 'comprovante', base64: Buffer.from('jpg').toString('base64') } }), { handleInbound, recordOutgoing, send, download, transcribe });
  assert.equal(chamadas[3].text, 'comprovante');
  assert.equal(chamadas[3].skipAutomation, false);
  assert.match(chamadas[3].meta.imageUrl, /\.jpg$/);

  // 5) Reentrega (mensagem já gravada): nem baixa de novo.
  db.prepare("INSERT INTO contacts (id, name, phone, stage, niche, deal_value, dossier_json, last_message_at, created_at) VALUES ('cx', 'X', '5566900000399', 'novo', 'geral', 0, '{}', '', '')").run();
  db.prepare("INSERT INTO messages (id, contact_id, sender, body, meta_json, wa_id, created_at) VALUES ('mx', 'cx', 'client', 'oi', '{}', 'REPETIDA', '')").run();
  let baixou = false;
  const r = await processWuzapiEvent(audio('REPETIDA'), { handleInbound, recordOutgoing, send, download: async () => ((baixou = true), {}), transcribe });
  assert.equal(r.duplicate, true);
  assert.equal(baixou, false);

  // 6) LID: sem número guarda o JID para responder; com número liga o LID ao telefone; fromMe usa esse vínculo.
  await processWuzapiEvent(evento({ id: 'L1', chat: '555000111222333@lid', text: 'oi' }), { handleInbound, recordOutgoing, send });
  assert.equal(chamadas.at(-1).phone, '555000111222333');
  assert.equal(destinationFor('555000111222333'), '555000111222333@lid');
  await processWuzapiEvent(evento({ id: 'L2', chat: '999888777666555@lid', senderAlt: '556699990002@s.whatsapp.net', text: 'oi' }), { handleInbound, recordOutgoing, send });
  assert.equal(chamadas.at(-1).phone, '5566999990002');
  assert.equal(phoneForLid('999888777666555@lid'), '5566999990002');
  assert.equal(destinationFor('5566999990002'), '556699990002@s.whatsapp.net', 'responde no JID real (sem o 9º dígito)');
  await processWuzapiEvent(evento({ id: 'L3', chat: '999888777666555@lid', fromMe: true, text: 'respondi no celular' }), { handleInbound, recordOutgoing, send });
  assert.deepEqual(chamadas.at(-1), { fromMe: true, phone: '5566999990002', text: 'respondi no celular', waId: 'L3' });
  const antes = chamadas.length;
  await processWuzapiEvent(evento({ id: 'L4', chat: '111111111111111@lid', fromMe: true, text: 'quem é?' }), { handleInbound, recordOutgoing, send });
  assert.equal(chamadas.length, antes, 'fromMe em @lid desconhecido é ignorado, sem erro');

  // 7) Mensagem de grupo e evento sem texto: ignorados.
  assert.equal((await processWuzapiEvent(parseWebhook({ type: 'Message', event: { Info: { Chat: '1@g.us', IsGroup: true, ID: 'G' }, Message: { conversation: 'oi' } } }), { handleInbound, recordOutgoing, send })).ignored.length > 0, true);

  console.log('✅ Mídia, transcrição, dedup e mapa LID/JID da WuzAPI.');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
