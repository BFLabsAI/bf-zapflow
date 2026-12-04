/**
 * WuzAPI: reaplicar webhook/HMAC ao salvar a config, corpo grande no webhook, JID real de celular BR
 * (/user/check), desconectar x desvincular, status "conectado" pelo webhook e webhook fora do formato JSON.
 *   node scripts/test-wuzapi-correcoes.mjs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestServer } from './lib/servidor-de-teste.mjs';
import { startFakeWuzapi, ativarWuzapiFalsa, eventoMensagem, postarWebhook, TOKEN_FALSO, HMAC_FALSO } from './lib/wuzapi-falso.mjs';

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
const pedidos = (path) => gw.requests.filter((r) => r.path === path);

try {
  await ativarWuzapiFalsa(api, gw);
  await api('/api/whatsapp/connect', { method: 'POST' });
  const token = gw.webhookToken();
  const conexoes = pedidos('/session/connect').length;

  // 1) Salvar a config de novo reaplica webhook e HMAC no gateway (sem nova conexão/QR); falha vira aviso.
  const novoHmac = 'n'.repeat(40);
  const salvo = await api('/api/system/connections/whatsapp/wuzapi', {
    method: 'POST',
    body: { fields: { baseUrl: gw.url, token: TOKEN_FALSO, hmacSecret: novoHmac, webhookBaseUrl: 'http://zapflow:9999' }, activate: true },
  });
  assert.equal(salvo.status, 200);
  assert.equal(salvo.json.aviso, undefined);
  assert.equal(gw.state.hmac, novoHmac, 'HMAC novo no gateway');
  assert.equal(gw.state.webhook, `http://zapflow:9999/api/whatsapp/webhook/wuzapi?token=${token}`, 'mesmo token, URL nova');
  assert.equal(pedidos('/session/connect').length, conexoes, 'sem reconectar');
  assert.equal((await postarWebhook(base, token, eventoMensagem({ id: 'R1', chat: '5566900000400@s.whatsapp.net', text: 'oi' }), { hmac: novoHmac })).status, 200, 'o webhook assinado com o segredo novo passa');
  assert.equal((await postarWebhook(base, token, eventoMensagem({ id: 'R2', chat: '5566900000400@s.whatsapp.net', text: 'oi' }), { hmac: HMAC_FALSO })).status, 401);
  const fora = await api('/api/system/connections/whatsapp/wuzapi', {
    method: 'POST',
    body: { fields: { baseUrl: 'http://127.0.0.1:1', token: TOKEN_FALSO, hmacSecret: novoHmac }, activate: true },
  });
  assert.match(fora.json.aviso, /Reconecte para aplicar/);
  await api('/api/system/connections/whatsapp/wuzapi', { method: 'POST', body: { fields: { baseUrl: gw.url, token: TOKEN_FALSO, hmacSecret: novoHmac }, activate: true } });

  // 2) Corpo grande (mídia em base64 acima dos 10 MB do parser global) e caminho em maiúsculas.
  const grande = eventoMensagem({ id: 'G1', chat: '5566900000401@s.whatsapp.net', media: { part: 'audioMessage', mimeType: 'audio/ogg', base64: Buffer.concat([Buffer.from('OggS'), crypto.randomBytes(12 * 1024 * 1024)]).toString('base64') } });
  const raw = JSON.stringify(grande);
  const resp = await fetch(`${base}/API/whatsapp/webhook/wuzapi?token=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-hmac-signature': crypto.createHmac('sha256', novoHmac).update(raw).digest('hex') },
    body: raw,
  });
  assert.equal(resp.status, 200, 'webhook de ~16 MB aceito, inclusive em /API/...');
  assert.ok(await esperar(() => contato('5566900000401')), 'a mensagem com a mídia grande foi processada');

  // 3) Celular BR sem JID conhecido: o gateway diz qual é o JID real (sem o 9) e ele é gravado e reutilizado.
  gw.state.check = { '5566900000500': null, '556600000500': '556600000500@s.whatsapp.net' };
  const ana = (await api('/api/contacts', { method: 'POST', body: { name: 'Ana', phone: '5566900000500' } })).json;
  const e1 = await api(`/api/contacts/${ana.id}/send`, { method: 'POST', body: { text: 'Oi Ana' } });
  assert.equal(e1.json.sent, true, JSON.stringify(e1.json));
  assert.equal(gw.sends('text').at(-1).body.Phone, '556600000500@s.whatsapp.net');
  const consultas = pedidos('/user/check').length;
  assert.deepEqual(pedidos('/user/check').at(-1).body, { Phone: ['5566900000500', '556600000500'] });
  await api(`/api/contacts/${ana.id}/send`, { method: 'POST', body: { text: 'Segunda' } });
  assert.equal(pedidos('/user/check').length, consultas, 'JID gravado: não consulta de novo');
  assert.equal(gw.sends('text').at(-1).body.Phone, '556600000500@s.whatsapp.net');
  // Número fora do WhatsApp: falha clara, sem enviar, e a negativa fica em cache.
  gw.state.check = {};
  const nao = (await api('/api/contacts', { method: 'POST', body: { name: 'Nao', phone: '5566900000501' } })).json;
  const enviosAntes = gw.sends('text').length;
  const e2 = await api(`/api/contacts/${nao.id}/send`, { method: 'POST', body: { text: 'Oi' } });
  assert.equal(e2.json.sent, false);
  assert.match(e2.json.reason, /não está no WhatsApp/);
  assert.equal(gw.sends('text').length, enviosAntes);
  const consultas2 = pedidos('/user/check').length;
  await api(`/api/contacts/${nao.id}/send`, { method: 'POST', body: { text: 'Oi de novo' } });
  assert.equal(pedidos('/user/check').length, consultas2, 'negativa em cache');

  // 4) Desconectar mantém o aparelho vinculado; desvincular faz logout.
  await api('/api/whatsapp/disconnect', { method: 'POST', body: { wipe: false } });
  assert.equal(pedidos('/session/disconnect').length, 1);
  assert.equal(pedidos('/session/logout').length, 0);
  // Desvincular com a sessão desligada: liga antes (o gateway recusa logout desconectado) e desvincula de verdade.
  gw.state.loggedIn = true;
  const desv = await api('/api/whatsapp/disconnect', { method: 'POST', body: { wipe: true } });
  assert.equal(pedidos('/session/logout').length, 1);
  assert.equal(desv.json.ok, true, JSON.stringify(desv.json));
  assert.equal(gw.state.loggedIn, false);

  // 5) Evento "Connected" do webhook: a tela passa a mostrar conectado, com a conta, sem esperar novo polling.
  await api('/api/whatsapp/connect', { method: 'POST' });
  assert.equal((await api('/api/bootstrap')).json.whatsapp.status, 'qr');
  gw.pair();
  await postarWebhook(base, token, { type: 'Connected', instanceName: 'zapflow', event: {} }, { hmac: novoHmac });
  assert.ok(await esperar(async () => {
    const wa = (await api('/api/bootstrap')).json.whatsapp;
    return wa.status === 'connected' && wa.connectedUser?.name;
  }), 'conectado, com connectedUser preenchido');

  // 6) Gateway em formato não JSON: 415 e aviso claro no status; um webhook JSON válido limpa o aviso.
  const form = await fetch(`${base}/api/whatsapp/webhook/wuzapi?token=${token}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'jsonData=%7B%7D' });
  assert.equal(form.status, 415);
  assert.match((await api('/api/whatsapp/status')).json.lastError, /WEBHOOK_FORMAT=json/);
  assert.equal((await fetch(`${base}/api/whatsapp/webhook/wuzapi?token=errado`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'a=1' })).status, 401, 'sem token nem o aviso é gravado');
  await postarWebhook(base, token, eventoMensagem({ id: 'R3', chat: '5566900000400@s.whatsapp.net', text: 'ok' }), { hmac: novoHmac });
  assert.equal((await api('/api/whatsapp/status')).json.lastError, null);

  console.log('✅ WuzAPI: reaplica webhook ao salvar, corpo grande, JID real BR, desvincular e status pelo webhook.');
} finally {
  stop();
  gw.stop();
}
