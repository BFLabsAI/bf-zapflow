/**
 * Webhook da WuzAPI: token, HMAC e parser, com payloads no formato real do gateway
 * (MessageSource do whatsmeow sai achatado dentro de Info; sem token no corpo).
 *   node scripts/test-wuzapi-webhook.mjs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseWebhook, validateWebhook } from '../server/providers/wuzapi/webhook.mjs';
import { downloadMedia, MediaTooLargeError } from '../server/providers/wuzapi/media.mjs';

const PN = '5566999990000';
const info = (over = {}) => ({
  Chat: `${PN}@s.whatsapp.net`, Sender: `${PN}@s.whatsapp.net`, IsFromMe: false, IsGroup: false,
  AddressingMode: 'pn', SenderAlt: '', RecipientAlt: '', ID: '3EB0A1B2C3', Type: 'text', PushName: 'Maria', Timestamp: '2026-12-04T14:30:00-03:00', ...over,
});
const msgEvent = (i, message, extra = {}) => ({ type: 'Message', event: { Info: i, Message: message, IsEphemeral: false }, userID: 'u1', instanceName: 'zapflow', ...extra });

// Token e HMAC
{
  const raw = Buffer.from(JSON.stringify(msgEvent(info(), { conversation: 'oi' })));
  const secret = 's'.repeat(40);
  const sig = crypto.createHmac('sha256', secret).update(raw).digest('hex');

  assert.equal(validateWebhook({ rawBody: raw, query: { token: 'abc' }, token: 'abc' }).ok, true);
  assert.equal(validateWebhook({ rawBody: raw, headers: { token: 'abc' }, token: 'abc' }).ok, true);
  assert.equal(validateWebhook({ rawBody: raw, query: { token: 'abd' }, token: 'abc' }).ok, false);
  assert.equal(validateWebhook({ rawBody: raw, query: {}, token: 'abc' }).status, 401);
  assert.equal(validateWebhook({ rawBody: raw, query: { token: 'abcd' }, token: 'abc' }).ok, false, 'tamanho diferente não quebra');

  const base = { rawBody: raw, query: { token: 'abc' }, token: 'abc', hmacSecret: secret };
  assert.equal(validateWebhook({ ...base, headers: { 'x-hmac-signature': sig } }).ok, true);
  assert.equal(validateWebhook({ ...base, headers: { 'x-hmac-signature': sig.toUpperCase() } }).ok, true);
  assert.equal(validateWebhook({ ...base, headers: { 'x-hmac-signature': sig.replace(/.$/, sig.endsWith('0') ? '1' : '0') } }).ok, false, 'assinatura adulterada');
  assert.equal(validateWebhook({ ...base, headers: {} }).ok, false, 'sem assinatura');
  assert.equal(validateWebhook({ ...base, rawBody: Buffer.from(raw + ' '), headers: { 'x-hmac-signature': sig } }).ok, false, 'corpo alterado');
  assert.equal(validateWebhook({ rawBody: raw, token: 'abc', query: { token: 'abc' } }).ok, true, 'sem segredo HMAC, não exige assinatura');
}

// Texto e extendedText
{
  const r = parseWebhook(msgEvent(info(), { conversation: 'Quanto custa?' }));
  assert.equal(r.kind, 'message');
  assert.equal(r.phone, PN);
  assert.equal(r.lid, null);
  assert.equal(r.chatJid, `${PN}@s.whatsapp.net`);
  assert.equal(r.fromMe, false);
  assert.equal(r.waId, '3EB0A1B2C3');
  assert.equal(r.name, 'Maria');
  assert.equal(r.text, 'Quanto custa?');
  assert.equal(r.media, null);
  assert.equal(r.timestamp, Date.parse('2026-12-04T17:30:00Z'));

  assert.equal(parseWebhook(msgEvent(info(), { extendedTextMessage: { text: 'com link https://x.com' } })).text, 'com link https://x.com');
  // também aceita o JSON como string e o MessageSource aninhado
  const nested = parseWebhook(JSON.stringify(msgEvent({ MessageSource: { Chat: `${PN}:7@s.whatsapp.net`, IsFromMe: false, IsGroup: false }, ID: 'N1' }, { conversation: 'a' })));
  assert.equal(nested.phone, PN, 'sufixo de dispositivo é removido');
}

// Áudio com s3
{
  const r = parseWebhook(msgEvent(info({ ID: 'AUD1', Type: 'media', MediaType: 'ptt' }), { audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 5, PTT: true } }, {
    s3: { url: 'https://r2.example/users/u1/inbox/a.ogg?X-Amz-Signature=zz', key: 'users/u1/inbox/a.ogg', bucket: 'b', size: 9000, mimeType: 'audio/ogg; codecs=opus', fileName: 'a.ogg' },
  }));
  assert.equal(r.kind, 'message');
  assert.equal(r.text, '');
  assert.deepEqual(r.media, { type: 'audio', url: 'https://r2.example/users/u1/inbox/a.ogg?X-Amz-Signature=zz', base64: '', mimeType: 'audio/ogg; codecs=opus', fileName: 'a.ogg' });

  const img = parseWebhook(msgEvent(info(), { imageMessage: { mimetype: 'image/jpeg', caption: 'olha isso' } }, { s3: { url: 'https://r2/x.jpg', mimeType: 'image/jpeg', fileName: 'x.jpg' } }));
  assert.equal(img.text, 'olha isso');
  assert.equal(img.media.type, 'image');

  const doc = parseWebhook(msgEvent(info(), { documentWithCaptionMessage: { message: { documentMessage: { mimetype: 'application/pdf', fileName: 'proposta.pdf', caption: 'segue' } } } }));
  assert.equal(doc.media.type, 'document');
  assert.equal(doc.media.fileName, 'proposta.pdf');
  assert.equal(doc.text, 'segue');

  const b64 = parseWebhook(msgEvent(info(), { audioMessage: {} }, { base64: 'QUJD', mimeType: 'audio/ogg', fileName: 'v.ogg' }));
  assert.equal(b64.media.base64, 'QUJD');
}

// Enviada pelo celular, LID, grupo, status, eventos sem texto
{
  const mine = parseWebhook(msgEvent(info({ IsFromMe: true, Sender: '5566888880000:5@s.whatsapp.net' }), { conversation: 'respondi pelo celular' }));
  assert.equal(mine.fromMe, true);
  assert.equal(mine.phone, PN, 'fromMe: o contato é o chat, não o remetente');

  const lid = parseWebhook(msgEvent(info({ Chat: '203940182736451@lid', Sender: '203940182736451@lid', AddressingMode: 'lid' }), { conversation: 'oi' }));
  assert.equal(lid.phone, null);
  assert.equal(lid.lid, '203940182736451@lid');

  const lidAlt = parseWebhook(msgEvent(info({ Chat: '203940182736451@lid', Sender: '203940182736451@lid', SenderAlt: `${PN}@s.whatsapp.net` }), { conversation: 'oi' }));
  assert.equal(lidAlt.phone, PN);
  assert.equal(lidAlt.lid, '203940182736451@lid');

  const lidMine = parseWebhook(msgEvent(info({ Chat: '203940182736451@lid', IsFromMe: true, RecipientAlt: `${PN}@s.whatsapp.net` }), { conversation: 'x' }));
  assert.equal(lidMine.phone, PN);

  const group = parseWebhook(msgEvent(info({ Chat: '120363025@g.us', IsGroup: true, Sender: `${PN}@s.whatsapp.net` }), { conversation: 'oi grupo' }));
  assert.deepEqual([group.kind], ['ignored']);
  assert.equal(parseWebhook(msgEvent(info({ Chat: 'status@broadcast', Sender: `${PN}@s.whatsapp.net` }), { conversation: 'status' })).kind, 'ignored');
  assert.equal(parseWebhook(msgEvent(info({ Chat: '1203@newsletter' }), { conversation: 'canal' })).kind, 'ignored');

  assert.equal(parseWebhook(msgEvent(info(), { reactionMessage: { text: '👍' } })).kind, 'ignored');
  assert.equal(parseWebhook(msgEvent(info(), { protocolMessage: { type: 'REVOKE' } })).kind, 'ignored');
}

// Eventos de sessão e lixo
{
  assert.deepEqual(parseWebhook({ type: 'ReadReceipt', event: { Chat: 'x', MessageIDs: ['a'], Type: 'read' }, userID: 'u1' }).kind, 'ignored');
  assert.deepEqual(parseWebhook({ type: 'LoggedOut', event: { Reason: 401 }, userID: 'u1' }), { kind: 'status', state: 'logged_out' });
  assert.deepEqual(parseWebhook({ type: 'Connected', event: {}, userID: 'u1' }), { kind: 'status', state: 'connected' });
  assert.deepEqual(parseWebhook({ type: 'Disconnected', event: {} }), { kind: 'status', state: 'disconnected' });
  assert.deepEqual(parseWebhook({ type: 'QR', event: 'code', qrCodeBase64: 'data:image/png;base64,Q' }), { kind: 'status', state: 'qr' });
  assert.equal(parseWebhook('não é json').kind, 'ignored');
  assert.equal(parseWebhook(null).kind, 'ignored');
  // formato form: evento dentro de jsonData
  const form = parseWebhook({ jsonData: JSON.stringify({ type: 'Message', event: { Info: info(), Message: { conversation: 'via form' } } }), userID: 'u1', instanceName: 'z' });
  assert.equal(form.text, 'via form');
}

// Download de mídia (fetch falso, diretório temporário)
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wuzapi-media-'));
  const bytes = Buffer.from('OggS-audio-de-teste');
  const fetchOk = async () => new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } });
  const saved = await downloadMedia({ id: '3EB0/../A1', url: 'https://r2/x', mimeType: 'audio/ogg; codecs=opus' }, { dir, fetch: fetchOk });
  assert.equal(saved.file, 'wa_3EB0A1.ogg', 'id é sanitizado, extensão vem do mime');
  assert.equal(saved.url, '/api/media/wa_3EB0A1.ogg');
  assert.deepEqual(fs.readFileSync(path.join(dir, saved.file)), bytes);

  const pdf = await downloadMedia({ id: 'D1', url: 'https://r2/y', mimeType: '', fileName: 'proposta.PDF' }, { dir, fetch: fetchOk });
  assert.equal(pdf.file, 'wa_D1.pdf');

  const big = async () => new Response('x', { status: 200, headers: { 'content-length': String(26 * 1024 * 1024) } });
  await assert.rejects(downloadMedia({ id: 'B1', url: 'https://r2/z', mimeType: 'image/jpeg' }, { dir, fetch: big }), MediaTooLargeError);
  assert.ok(!fs.existsSync(path.join(dir, 'wa_B1.jpg')), 'mídia grande não é gravada');

  // sem content-length, o limite vale durante o stream
  const stream = async () => new Response(Buffer.alloc(2048), { status: 200 });
  await assert.rejects(downloadMedia({ id: 'B2', url: 'https://r2/z', mimeType: 'image/jpeg' }, { dir, fetch: stream, maxBytes: 1024 }), MediaTooLargeError);

  await assert.rejects(downloadMedia({ id: 'E1', url: 'https://r2/z' }, { dir, fetch: async () => new Response('', { status: 403 }) }), /HTTP 403/);
  await assert.rejects(downloadMedia({ id: 'E2', url: 'file:///etc/passwd' }, { dir, fetch: fetchOk }), /inválida/);

  const b64 = await downloadMedia({ id: 'C1', base64: bytes.toString('base64'), mimeType: 'audio/ogg' }, { dir });
  assert.equal(b64.bytes, bytes.length);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('✅ Webhook, HMAC, parser e download de mídia da WuzAPI ok.');
