/**
 * Webhook da WuzAPI: token, HMAC e parser, com payloads no formato real do gateway
 * (MessageSource do whatsmeow sai achatado dentro de Info; sem token no corpo).
 *   node scripts/test-wuzapi-webhook.mjs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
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
  // Falha fechado: sem token configurado, nada passa (nem com HMAC válido).
  assert.equal(validateWebhook({}).ok, false);
  assert.equal(validateWebhook().ok, false);
  assert.equal(validateWebhook({ rawBody: raw, query: { token: 'abc' } }).ok, false, 'sem token configurado');
  assert.equal(validateWebhook({ rawBody: raw, hmacSecret: secret, headers: { 'x-hmac-signature': sig } }).ok, false, 'só HMAC, sem token configurado');
  assert.equal(validateWebhook({ rawBody: raw, token: '', query: { token: '' } }).ok, false, 'token vazio');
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

// Download de mídia (safeFetch falso para o caminho feliz; o porteiro real para provar o bloqueio de SSRF)
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wuzapi-media-'));
  const bytes = Buffer.from('OggS-audio-de-teste');
  const sf = (body, status = 200) => async () => ({ res: new Response(body, { status }), url: 'x' });
  const saved = await downloadMedia({ id: '3EB0/../A1', url: 'https://r2.example/x', mimeType: 'audio/ogg; codecs=opus' }, { dir, safeFetch: sf(bytes) });
  assert.match(saved.file, /^wa_3EB0A1-[0-9a-f]{8}\.ogg$/, 'id sanitizado + hash, extensão do mime');
  assert.equal(saved.url, `/api/media/${saved.file}`);
  assert.deepEqual(fs.readFileSync(path.join(dir, saved.file)), bytes);

  // ids que sanitizam igual não colidem
  const c1 = await downloadMedia({ id: 'a/b', url: 'https://r2/x', mimeType: 'image/png' }, { dir, safeFetch: sf('1') });
  const c2 = await downloadMedia({ id: 'ab', url: 'https://r2/x', mimeType: 'image/png' }, { dir, safeFetch: sf('2') });
  assert.notEqual(c1.file, c2.file);

  // extensão nunca vem do fileName do remetente
  for (const [fileName, mimeType] of [['x.html', ''], ['x.svg', 'image/svg+xml'], ['x.php', 'text/html'], ['x.js', 'application/javascript']]) {
    const r = await downloadMedia({ id: 'X1', url: 'https://r2/x', mimeType, fileName }, { dir, safeFetch: sf('<script>') });
    assert.match(r.file, /\.bin$/, `${fileName} (${mimeType || 'sem mime'}) vira .bin`);
  }
  const pdf = await downloadMedia({ id: 'D1', url: 'https://r2/y', mimeType: 'application/pdf', fileName: 'p.html' }, { dir, safeFetch: sf('%PDF-1.4 conteudo') });
  assert.match(pdf.file, /\.pdf$/);
  assert.equal(pdf.unverified, false);

  // o tipo declarado não vale: conteúdo que não bate com ele vira .bin (só download)
  const falso = await downloadMedia({ id: 'F1', url: 'https://r2/f', kind: 'image', mimeType: 'image/png' }, { dir, safeFetch: sf('<html><script>alert(1)</script>') });
  assert.match(falso.file, /\.bin$/);
  assert.equal(falso.unverified, true);
  const tipoErrado = await downloadMedia({ id: 'F2', url: 'https://r2/f', kind: 'audio', mimeType: 'application/pdf' }, { dir, safeFetch: sf('%PDF-1.4 conteudo') });
  assert.match(tipoErrado.file, /\.bin$/, 'um PDF não vale como áudio');

  // limite de 25 MB ("grande demais" do porteiro vira MediaTooLargeError)
  const tooBig = async () => { throw new Error('Resposta grande demais (limite de 25600 KB).'); };
  await assert.rejects(downloadMedia({ id: 'B1', url: 'https://r2/z', mimeType: 'image/jpeg' }, { dir, safeFetch: tooBig }), MediaTooLargeError);
  await assert.rejects(downloadMedia({ id: 'E1', url: 'https://r2/z' }, { dir, safeFetch: sf('', 403) }), /HTTP 403/);

  // SSRF com o porteiro real: loopback, localhost, metadata da nuvem e file:// são recusados
  let hits = 0;
  const internal = http.createServer((req, res) => { hits += 1; res.end('segredo-interno'); }).listen(0, '127.0.0.1');
  await new Promise((r) => internal.once('listening', r));
  const { port } = internal.address();
  for (const [i, url] of [`http://127.0.0.1:${port}/x`, 'http://localhost/x', 'http://169.254.169.254/latest/meta-data', 'file:///etc/passwd'].entries()) {
    await assert.rejects(downloadMedia({ id: `S${i}`, url, mimeType: 'image/png' }, { dir }), /./, url);
  }
  // redirect 302 de um servidor "externo" para o interno: o porteiro confere cada salto
  const redirector = http.createServer((req, res) => { res.writeHead(302, { Location: `http://127.0.0.1:${port}/x` }).end(); }).listen(0, '127.0.0.1');
  await new Promise((r) => redirector.once('listening', r));
  await assert.rejects(downloadMedia({ id: 'S9', url: `http://127.0.0.1:${redirector.address().port}/r`, mimeType: 'image/png' }, { dir }), /./);
  redirector.close();
  assert.equal(hits, 0, 'o servidor interno nunca foi contatado');
  internal.close();
  assert.ok(!fs.readdirSync(dir).some((f) => /^wa_S\d/.test(f)), 'nada gravado nas tentativas de SSRF');

  const b64 = await downloadMedia({ id: 'C1', base64: bytes.toString('base64'), mimeType: 'audio/ogg' }, { dir });
  assert.equal(b64.bytes, bytes.length);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('✅ Webhook, HMAC, parser e download de mídia da WuzAPI ok.');
