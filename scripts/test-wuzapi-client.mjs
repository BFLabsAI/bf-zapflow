/**
 * Cliente da WuzAPI e fachada: headers, corpo, envelope, erros tipados, token nunca vaza.
 *   node scripts/test-wuzapi-client.mjs
 */
import assert from 'node:assert/strict';
import { createWuzapiClient, WuzapiError } from '../server/providers/wuzapi/client.mjs';
import { createWuzapiProvider, toDestination } from '../server/providers/wuzapi/index.mjs';

const TOKEN = 'tok-secreto-123';
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** fetch falso: guarda as chamadas e responde conforme `routes["METHOD /path"]`. */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path: u.pathname, headers: init.headers, body });
    const r = routes[`${init.method} ${u.pathname}`];
    if (!r) return json(404, { code: 404, success: false, error: 'rota' });
    return typeof r === 'function' ? r(body) : r.clone();
  };
  fn.calls = calls;
  return fn;
}
const ok = (data) => json(200, { code: 200, success: true, data });

// 1) Cabeçalho, corpo e envelope do envio de texto.
{
  const f = fakeFetch({ 'POST /chat/send/text': ok({ Details: 'Sent', Id: 'ABC123', Timestamp: 1760000000 }) });
  const c = createWuzapiClient({ baseUrl: 'http://wuzapi:8080/', token: TOKEN, fetch: f });
  const r = await c.sendText('5566999990000', 'oi');
  assert.deepEqual(r, { id: 'ABC123', timestamp: 1760000000 });
  assert.equal(f.calls[0].headers.token, TOKEN);
  assert.deepEqual(f.calls[0].body, { Phone: '5566999990000', Body: 'oi' });
}

// 2) Áudio: data URL + PTT; presença com Media.
{
  const f = fakeFetch({ 'POST /chat/send/audio': ok({ Id: 'A1', Timestamp: 1 }), 'POST /chat/presence': ok({ Details: 'ok' }) });
  const c = createWuzapiClient({ baseUrl: 'http://x', token: TOKEN, fetch: f });
  await c.sendAudio('12345@lid', 'data:audio/ogg;base64,AAAA', { mimetype: 'audio/ogg; codecs=opus' });
  assert.deepEqual(f.calls[0].body, { Phone: '12345@lid', Audio: 'data:audio/ogg;base64,AAAA', PTT: true, MimeType: 'audio/ogg; codecs=opus' });
  await c.sendPresence('5566', 'composing', 'audio');
  assert.deepEqual(f.calls[1].body, { Phone: '5566', State: 'composing', Media: 'audio' });
}

// 3) Sessão: connect (409 não é erro), status, qr, webhook, hmac.
{
  const f = fakeFetch({
    'POST /session/connect': json(409, { code: 409, success: false, error: 'already connected' }),
    'GET /session/status': ok({ connected: true, loggedIn: false, jid: '', hmac_configured: false }),
    'GET /session/qr': ok({ QRCode: 'data:image/png;base64,QR', passkeyPending: false }),
    'POST /webhook': ok({ webhook: 'u' }),
    'POST /session/hmac/config': ok({ Details: 'ok' }),
  });
  const c = createWuzapiClient({ baseUrl: 'http://x', token: TOKEN, fetch: f });
  assert.deepEqual(await c.connect(), { alreadyConnected: true });
  assert.deepEqual(f.calls[0].body.Immediate, true);
  assert.ok(f.calls[0].body.Subscribe.includes('Message'));
  assert.equal((await c.status()).connected, true);
  assert.equal((await c.qr()).qrDataUrl, 'data:image/png;base64,QR');
  await c.setWebhook('http://zapflow/hook?token=z', ['Message']);
  assert.deepEqual(f.calls.at(-1).body, { webhookurl: 'http://zapflow/hook?token=z', events: ['Message'] });
  assert.throws(() => c.setHmac('curto'), WuzapiError);
  await c.setHmac('x'.repeat(32));
  assert.deepEqual(f.calls.at(-1).body, { hmac_key: 'x'.repeat(32) });
}

// 4) Erros tipados e sem token na mensagem.
{
  const f = fakeFetch({ 'POST /chat/send/text': json(500, { code: 500, success: false, error: 'no session' }) });
  const c = createWuzapiClient({ baseUrl: 'http://x', token: TOKEN, fetch: f });
  const err = await c.sendText('1', 'a').catch((e) => e);
  assert.ok(err instanceof WuzapiError);
  assert.equal(err.status, 500);
  assert.match(err.message, /no session/);
  assert.ok(!err.message.includes(TOKEN));

  const net = createWuzapiClient({ baseUrl: 'http://x', token: TOKEN, fetch: async () => { throw Object.assign(new Error('boom'), { cause: { code: 'ECONNREFUSED' } }); } });
  const e2 = await net.status().catch((e) => e);
  assert.equal(e2.kind, 'network');
  assert.match(e2.message, /ECONNREFUSED/);

  const slow = createWuzapiClient({ baseUrl: 'http://x', token: TOKEN, timeoutMs: 20, fetch: (u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason))) });
  const keepAlive = setInterval(() => {}, 1000); // AbortSignal.timeout não segura o processo vivo
  assert.equal((await slow.status().catch((e) => e)).kind, 'timeout');
  clearInterval(keepAlive);

  assert.throws(() => createWuzapiClient({ baseUrl: '', token: TOKEN }), /URL base/);
  assert.throws(() => createWuzapiClient({ baseUrl: 'http://x', token: '' }), /token/);
}

// 5) Fachada: contrato do dispatcher.
{
  assert.equal(toDestination('+55 (66) 99999-0000'), '5566999990000');
  assert.equal(toDestination('123@lid'), '123@lid');

  const f = fakeFetch({
    'POST /chat/presence': ok({}),
    'POST /chat/send/text': ok({ Id: 'M1', Timestamp: 1 }),
    'POST /chat/send/audio': ok({ Id: 'M2', Timestamp: 1 }),
    'GET /session/status': ok({ connected: true, loggedIn: true, jid: '5566999990000:3@s.whatsapp.net' }),
  });
  const slept = [];
  const p = createWuzapiProvider({ baseUrl: 'http://x', token: TOKEN, fetch: f, sleep: async (ms) => slept.push(ms), convertAudio: async () => Buffer.from('OggS-convertido') });
  const t = await p.sendText('5566999990000', 'olá');
  assert.deepEqual(t, { sent: true, provider: 'wuzapi', official: false, messageId: 'M1' });
  assert.deepEqual(f.calls.map((c) => c.path), ['/chat/presence', '/chat/presence', '/chat/send/text']);
  assert.equal(slept.length, 1);
  const before = f.calls.length;
  await p.sendAudio('5566999990000', Buffer.from('OggS-x'), { typing: false });
  assert.deepEqual(f.calls.slice(before).map((c) => c.path), ['/chat/send/audio'], 'typing:false no áudio não manda presença');
  assert.equal(slept.length, 1, 'nem espera');
  await p.sendText('5566999990000', 'sem digitar', { typing: false });
  assert.equal(f.calls.filter((c) => c.path === '/chat/presence').length, 2, 'typing=false não manda presença');

  const a = await p.sendAudio('5566999990000', Buffer.from('ID3-mp3'));
  assert.deepEqual(a, { sent: true, provider: 'wuzapi', official: false, messageId: 'M2' });
  const audioCall = f.calls.filter((c) => c.path === '/chat/send/audio').at(-1);
  assert.equal(audioCall.body.Audio, `data:audio/ogg;base64,${Buffer.from('OggS-convertido').toString('base64')}`);

  assert.deepEqual(await p.getStatus(), { status: 'connected', qrDataUrl: null, connectedUser: { id: '5566999990000:3@s.whatsapp.net', name: 'WhatsApp Conectado' }, lastError: null });

  const empty = await p.sendText('', 'x');
  assert.equal(empty.sent, false);

  // Falha vira {sent:false, reason}, nunca exceção.
  const bad = createWuzapiProvider({ baseUrl: 'http://x', token: TOKEN, sleep: async () => {}, fetch: fakeFetch({ 'POST /chat/presence': ok({}), 'POST /chat/send/text': json(500, { code: 500, success: false, error: 'no session' }) }) });
  const r = await bad.sendText('1', 'a');
  assert.equal(r.sent, false);
  assert.equal(r.provider, 'wuzapi');
  assert.match(r.reason, /no session/);
}

console.log('✅ Cliente e fachada da WuzAPI ok.');
