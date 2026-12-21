/**
 * Mídia recebida pela WuzAPI num número: o áudio é baixado, transcrito e entra como texto; sem transcrição fica
 * para o atendente; reentrega não baixa de novo; falha de download não perde a mensagem; arquivo que não é o
 * que diz ser só baixa. Também o vínculo LID/telefone.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-wuzapi-midia.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'zf-midia-'));
process.env.ZAPFLOW_TESTE_PASTA_WA = pasta;

const { db } = await import('../server/db.mjs');
const { criarNumero, lerNumero } = await import('../server/wa-numeros.mjs');
const { processarEvento } = await import('../server/wa-wuzapi.mjs');
const { parseWebhook, downloadMedia, MediaTooLargeError } = await import('../server/providers/wuzapi/index.mjs');
const { eventoMensagem } = await import('./lib/wuzapi-falso.mjs');

// Resposta automática desligada: o teste só olha o que entrou na conversa.
const numero = lerNumero(criarNumero({ nome: 'Teste', cor: '#16a34a', provedor: 'wuzapi', respostaAutomatica: false, config: { token: 'tok' } }).numero.id);
const dir = path.join(pasta, 'dl');
const download = (m) => downloadMedia(m, { dir });
const evento = (o) => parseWebhook(eventoMensagem(o));
const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.from('-audio-de-teste')]);
const audio = (id, extra = {}) => evento({ id, chat: '5566900000300@s.whatsapp.net', media: { part: 'audioMessage', mimeType: 'audio/ogg; codecs=opus', base64: OGG.toString('base64') }, ...extra });
const ultima = (phone) => {
  const c = db.prepare('SELECT id FROM contacts WHERE phone = ?').get(phone);
  const m = db.prepare("SELECT body, meta_json FROM messages WHERE contact_id = ? AND sender = 'client' ORDER BY created_at DESC, rowid DESC").get(c.id);
  return { body: m.body, meta: JSON.parse(m.meta_json) };
};
const total = (phone) => db.prepare("SELECT COUNT(*) AS c FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE c.phone = ? AND m.sender = 'client'").get(phone).c;

try {
  // 1) Áudio com transcrição: o texto transcrito vira a mensagem.
  let pedido;
  const transcribe = async (buffer, mime) => ((pedido = { bytes: buffer.length, mime }), 'quero dois bolos para sábado');
  const r1 = await processarEvento(numero, audio('A1'), { download, transcribe });
  assert.ok(r1.contactId);
  const m1 = ultima('5566900000300');
  assert.equal(m1.body, 'quero dois bolos para sábado');
  assert.equal(m1.meta.waId, 'A1');
  assert.equal(m1.meta.numeroId, numero.id);
  assert.equal(m1.meta.transcription, 'quero dois bolos para sábado');
  assert.match(m1.meta.audioUrl, /^\/api\/media\/wa_A1-[0-9a-f]{8}\.ogg$/);
  assert.equal(pedido.bytes, OGG.length);
  assert.ok(fs.existsSync(path.join(dir, path.basename(m1.meta.audioUrl))), 'arquivo guardado');

  // 2) Sem transcrição: mensagem salva com o áudio tocável.
  await processarEvento(numero, audio('A2'), { download, transcribe: async () => null });
  assert.equal(ultima('5566900000300').body, '🎤 Áudio recebido (sem transcrição)');

  // 3) Falha de download não perde a mensagem.
  await processarEvento(numero, audio('A3'), { download: async () => { throw new Error('URL expirou'); }, transcribe });
  assert.match(ultima('5566900000300').body, /não foi possível baixar/);

  // 3b) Arquivo grande demais: aviso na conversa, nada baixado.
  await processarEvento(numero, audio('A4'), { download: async () => { throw new MediaTooLargeError(40 * 1048576); }, transcribe });
  assert.match(ultima('5566900000300').body, /grande demais/);

  // 4) Imagem com legenda: a legenda vira o texto e a imagem fica anexada.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await processarEvento(numero, evento({ id: 'I1', chat: '5566900000300@s.whatsapp.net', media: { part: 'imageMessage', mimeType: 'image/png', caption: 'comprovante', base64: png.toString('base64') } }), { download, transcribe });
  const m4 = ultima('5566900000300');
  assert.equal(m4.body, 'comprovante');
  assert.match(m4.meta.imageUrl, /\.png$/);

  // 4b) HTML disfarçado de imagem: vira .bin, só baixa, e não é lido como áudio.
  await processarEvento(numero, evento({ id: 'I2', chat: '5566900000300@s.whatsapp.net', media: { part: 'imageMessage', mimeType: 'image/png', base64: Buffer.from('<script>alert(1)</script>').toString('base64') } }), { download, transcribe });
  const m4b = ultima('5566900000300');
  assert.match(m4b.meta.fileUrl, /\.bin$/);
  assert.equal(m4b.meta.unverified, true);
  let transcreveu = false;
  await processarEvento(numero, evento({ id: 'I3', chat: '5566900000300@s.whatsapp.net', media: { part: 'audioMessage', mimeType: 'audio/ogg', base64: Buffer.from('<html>nao sou audio</html>').toString('base64') } }), { download, transcribe: async () => ((transcreveu = true), 'x') });
  assert.equal(transcreveu, false, 'áudio não confirmado não vai para a transcrição');

  // 4c) Vídeo e figurinha: só o aviso (nada baixado).
  let baixou = false;
  await processarEvento(numero, evento({ id: 'V1', chat: '5566900000300@s.whatsapp.net', media: { part: 'videoMessage', mimeType: 'video/mp4', base64: 'AAAA' } }), { download: async () => ((baixou = true), {}), transcribe });
  assert.match(ultima('5566900000300').body, /Vídeo recebido/);
  assert.equal(baixou, false);

  // 5) Reentrega (mensagem já gravada): nem baixa de novo, nem duplica.
  const antes = total('5566900000300');
  baixou = false;
  const r = await processarEvento(numero, audio('A1'), { download: async () => ((baixou = true), {}), transcribe });
  assert.equal(r.duplicate, true);
  assert.equal(baixou, false);
  assert.equal(total('5566900000300'), antes);

  // 6) LID: sem número, o contato fica com os dígitos do LID e o JID @lid guardado; com número, o LID vira o telefone.
  await processarEvento(numero, evento({ id: 'L1', chat: '555000111222333@lid', text: 'oi' }), {});
  assert.ok(db.prepare("SELECT 1 FROM contacts WHERE phone = '555000111222333'").get());
  assert.equal(db.prepare("SELECT jid FROM wa_jids WHERE phone = '555000111222333'").get().jid, '555000111222333@lid');
  await processarEvento(numero, evento({ id: 'L2', chat: '999888777666555@lid', senderAlt: '5566999990002@s.whatsapp.net', text: 'oi' }), {});
  assert.ok(db.prepare("SELECT 1 FROM contacts WHERE phone = '5566999990002'").get());
  assert.equal(db.prepare("SELECT phone FROM wa_lids WHERE lid = '999888777666555@lid'").get().phone, '5566999990002');
  const volta = await processarEvento(numero, evento({ id: 'L3', chat: '999888777666555@lid', fromMe: true, text: 'respondi no celular' }), {});
  assert.ok(volta.messageId, 'a resposta do celular entrou no contato dono do LID');
  assert.equal((await processarEvento(numero, evento({ id: 'L4', chat: '111111111111111@lid', fromMe: true, text: 'quem é?' }), {})).ignored.length > 0, true);

  // 7) Grupo: ignorado.
  assert.equal((await processarEvento(numero, parseWebhook({ type: 'Message', event: { Info: { Chat: '1@g.us', IsGroup: true, ID: 'G' }, Message: { conversation: 'oi' } } }), {})).ignored.length > 0, true);

  console.log('✅ Mídia, transcrição, dedup e vínculo LID/telefone da WuzAPI.');
} finally {
  fs.rmSync(pasta, { recursive: true, force: true });
}
