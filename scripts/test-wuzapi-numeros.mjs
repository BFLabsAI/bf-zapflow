/**
 * WuzAPI como provedor de um número de WhatsApp, de ponta a ponta contra um gateway falso:
 * cadastro (padrão, Baileys escondido, segredos), conectar (QR + webhook do número), webhook assinado
 * (token do número + HMAC), dedup, fromMe, eco do próprio envio, LID, envio de texto/áudio, mídia,
 * reaplicar o webhook ao editar, desconectar x desvincular, 9º dígito (/user/check) e dois números/unidades.
 *   node scripts/test-wuzapi-numeros.mjs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './lib/servidor-de-teste.mjs';
import { startFakeWuzapi, criarNumeroWuzapi, eventoMensagem, postarWebhook, TOKEN_FALSO, HMAC_FALSO } from './lib/wuzapi-falso.mjs';

const gw = await startFakeWuzapi();
const gw2 = await startFakeWuzapi();
const pastaWa = fs.mkdtempSync(path.join(os.tmpdir(), 'zf-wuzapi-'));
const { api, raw, base, stop } = await startTestServer({ env: { ZAPFLOW_TESTE_PASTA_WA: pastaWa, ZAPFLOW_WUZAPI_GAP_MS: '0', ZAPFLOW_LIMITE_API: '5000' } });
const esperar = async (cond, ms = 4000) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; ) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
};
const na = (u) => (u ? { 'x-zapflow-unidade': u } : {});
const contatos = async (u) => (await api('/api/contacts', { headers: na(u) })).json;
const contato = async (phone, u) => (await contatos(u)).find((c) => c.phone === phone);
const mensagens = async (id, u) => (await api(`/api/contacts/${id}/messages`, { headers: na(u) })).json;
const pedidos = (g, p) => g.requests.filter((r) => r.path === p);
const numeroDe = async (id, u) => (await api('/api/whatsapp/numeros', { headers: na(u) })).json.numeros.find((n) => n.id === id);

try {
  // 1) Lista de provedores: WuzAPI recomendada e primeira; Baileys não é oferecido.
  const lista = (await api('/api/whatsapp/numeros')).json;
  assert.equal(lista.provedores[0].id, 'wuzapi');
  assert.equal(lista.provedores[0].recomendado, true);
  assert.equal(lista.provedores[0].qr, true);
  assert.ok(!lista.provedores.some((p) => p.id === 'baileys'), 'Baileys escondido da tela');
  assert.deepEqual(lista.provedores[0].campos.map((c) => c.id), ['baseUrl', 'token', 'hmacSecret', 'webhookBaseUrl']);

  // 2) Cadastro: o token da instância é obrigatório, segredo curto é recusado, nada secreto volta para a tela.
  assert.equal((await api('/api/whatsapp/numeros', { method: 'POST', body: { nome: 'Sem token', cor: '#16a34a', provedor: 'wuzapi', config: {} } })).status, 200, 'cria mesmo sem token (fica desconectado, pedindo os dados)');
  const semToken = (await api('/api/whatsapp/numeros')).json.numeros[0];
  assert.equal(semToken.status, 'disconnected');
  assert.match(semToken.erro, /Preencha/);
  await api(`/api/whatsapp/numeros/${semToken.id}`, { method: 'DELETE' });
  assert.equal((await api('/api/whatsapp/numeros', { method: 'POST', body: { nome: 'HMAC curto', cor: '#16a34a', provedor: 'wuzapi', config: { token: 'x', hmacSecret: 'curto' } } })).status, 400);
  assert.equal((await api('/api/whatsapp/numeros')).json.numeros.length, 0, 'nada ficou salvo');

  // 3) Conectar: devolve o QR e registra no gateway o webhook DO NÚMERO (?n=&token=), o HMAC e os eventos.
  const principal = await criarNumeroWuzapi(api, gw, { nome: 'Principal', conectar: false });
  assert.equal(principal.padrao, true);
  assert.equal(principal.provedor, 'wuzapi');
  assert.equal(JSON.stringify(principal).includes(TOKEN_FALSO), false, 'o token da instância nunca volta para a tela');
  assert.equal(principal.segredos.token, true);
  assert.equal(principal.webhook, null, 'WuzAPI registra o webhook sozinha: sem URL para copiar');
  const conectar = await api(`/api/whatsapp/numeros/${principal.id}/conectar`, { method: 'POST' });
  assert.equal(conectar.status, 200, conectar.text);
  assert.equal(conectar.json.numero.status, 'qr');
  assert.equal(conectar.json.numero.qrDataUrl, 'data:image/png;base64,QRFALSO');
  const hook = new URL(gw.state.webhook);
  assert.equal(`${hook.origin}${hook.pathname}`, 'http://zapflow:4180/api/whatsapp/webhook/wuzapi');
  assert.equal(gw.webhookNumero(), principal.id, 'o webhook identifica o número');
  const token = gw.webhookToken();
  assert.ok(token && token.length >= 20);
  assert.equal(gw.state.hmac, HMAC_FALSO);
  const reg = pedidos(gw, '/webhook').at(-1);
  for (const e of ['Message', 'ReadReceipt', 'Connected', 'Disconnected', 'LoggedOut', 'QR']) assert.ok(reg.body.events.includes(e), `evento ${e} assinado`);

  // 4) Pareou no celular: a lista já mostra conectado, com o telefone da conta.
  gw.pair();
  const conectado = await numeroDe(principal.id);
  assert.equal(conectado.status, 'connected');
  assert.equal(conectado.qrDataUrl, null);
  assert.equal(conectado.telefone, '5566999990000');
  assert.equal((await api('/api/whatsapp/status')).json.status, 'connected', 'o status antigo (onboarding) enxerga o número padrão');

  // 5) Webhook: token do número + HMAC criam contato + mensagem (ligada ao número) e disparam a resposta automática.
  const chat = '5566900000200@s.whatsapp.net';
  const r1 = await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: 'W1', chat, text: 'Oi, quanto custa?', name: 'Dani' }));
  assert.equal(r1.status, 200);
  assert.ok(await esperar(() => gw.sends('text').length >= 1), 'a resposta automática saiu pelo gateway');
  const dani = await contato('5566900000200');
  assert.equal(dani.name, 'Dani');
  assert.equal(dani.wa_numero_id, principal.id);
  assert.equal(gw.sends('text')[0].body.Phone, chat, 'responde no chat de onde veio');
  assert.equal(gw.sends('text')[0].token, TOKEN_FALSO);

  // 6) Recusas: sem token, token errado, número errado, sem HMAC, HMAC errado.
  const corpo = eventoMensagem({ id: 'W2', chat: '5566900000201@s.whatsapp.net', text: 'invasor' });
  assert.equal((await postarWebhook(base, null, corpo)).status, 401);
  assert.equal((await postarWebhook(base, 'errado', corpo)).status, 401);
  assert.equal((await postarWebhook(base, `http://x/api/whatsapp/webhook/wuzapi?n=wan_outro&token=${token}`, corpo)).status, 401);
  assert.equal((await postarWebhook(base, gw.webhookUrl(), corpo, { hmac: '' })).status, 401);
  assert.equal((await postarWebhook(base, gw.webhookUrl(), corpo, { hmac: 'x'.repeat(40) })).status, 401);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(await contato('5566900000201'), undefined, 'nada recusado vira contato');

  // 7) Reentrega do mesmo webhook: continua 1 mensagem do cliente.
  await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: 'W1', chat, text: 'Oi, quanto custa?', name: 'Dani' }));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await mensagens(dani.id)).filter((m) => m.sender === 'client').length, 1, 'mensagem repetida não duplica');

  // 7b) Endereço antigo (só ?token=, sem ?n=, de antes dos números): continua valendo e cai no número dono do token.
  assert.equal((await postarWebhook(base, token, eventoMensagem({ id: 'OLD1', chat: '5566900000220@s.whatsapp.net', text: 'pelo endereço antigo', name: 'Antigo' }))).status, 200);
  assert.ok(await esperar(async () => (await contato('5566900000220'))?.wa_numero_id === principal.id), 'entrou pelo número do token');

  // 8) Atendente respondeu pelo celular (fromMe): grava como humano e pausa a IA.
  await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: 'W3', chat, fromMe: true, text: 'Já te respondo!' }));
  assert.ok(await esperar(async () => (await mensagens(dani.id)).some((m) => m.sender === 'human' && m.body === 'Já te respondo!')));
  assert.ok((await contato('5566900000200')).ai_paused_until, 'a automação pausou neste contato');

  // 8b) Pausada, a IA não responde nem à simulação de cliente (só por API: a tela não oferece mais "Simular cliente").
  const simulado = await api(`/api/contacts/${dani.id}/send`, { method: 'POST', body: { text: 'teste como cliente', mode: 'simulate_client' } });
  assert.equal(simulado.json.simulated, true);
  assert.equal(simulado.json.aiReply, null, 'a pausa da IA vale também para a simulação');

  // 9) Envio do atendente: sai pelo número da conversa, com o id da mensagem; o eco dele NÃO vira "celular".
  const lia = (await api('/api/contacts', { method: 'POST', body: { name: 'Lia', phone: '5566900000210' } })).json;
  const antes = gw.sends('text').length;
  const envio = await api(`/api/contacts/${lia.id}/send`, { method: 'POST', body: { text: 'Pedido confirmado!' } });
  assert.equal(envio.json.sent, true, JSON.stringify(envio.json));
  assert.equal(envio.json.provider, 'wuzapi');
  assert.equal(envio.json.numeroId, principal.id);
  assert.equal(gw.sends('text').length, antes + 1, 'um envio só');
  const enviado = gw.sends('text').at(-1).body;
  assert.equal(enviado.Phone, '5566900000210');
  assert.equal(enviado.Body, 'Pedido confirmado!');
  assert.match(enviado.Id, /^3EB0[0-9A-F]{32}$/, 'o id é nosso, criado antes do envio');
  assert.equal(envio.json.waId, enviado.Id, 'o id fica na mensagem (o eco é reconhecido mesmo depois de reiniciar)');
  const chatLia = '5566900000210@s.whatsapp.net';
  await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: enviado.Id, chat: chatLia, fromMe: true, text: 'Pedido confirmado!' }));
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await mensagens(lia.id)).filter((m) => m.agent_name === 'Celular').length, 0, 'o eco não vira "Celular"');
  assert.equal((await mensagens(lia.id)).filter((m) => m.sender === 'human').length, 1, 'só a original');
  assert.equal((await api('/api/whatsapp/numeros')).json.numeros[0].id, principal.id);

  // 10) LID sem telefone: não descarta, e a resposta vai para o JID @lid.
  const lidChat = '987654321098765@lid';
  await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: 'L1', chat: lidChat, text: 'Oi, tudo bem?', name: 'Beto' }));
  assert.ok(await esperar(() => gw.sends('text').some((s) => s.body.Phone === lidChat), 9000), 'resposta para o @lid');
  assert.ok(await contato('987654321098765'), 'contato guardado pelos dígitos do LID');
  // Resposta digitada no celular nessa conversa @lid cai no contato certo.
  await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: 'L1b', chat: lidChat, fromMe: true, text: 'Beto, já vou ver' }));
  assert.ok(await esperar(async () => (await mensagens((await contato('987654321098765')).id)).some((m) => m.body === 'Beto, já vou ver' && m.sender === 'human')));
  // fromMe em @lid desconhecido é ignorado, sem erro.
  assert.equal((await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: 'L9', chat: '111111111111111@lid', fromMe: true, text: 'quem é?' }))).status, 200);
  // @lid com o número real (SenderAlt): contato pelo telefone.
  await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: 'L2', chat: '111222333444555@lid', senderAlt: '5566999990001@s.whatsapp.net', text: 'Olá', name: 'Cris', }));
  assert.ok(await esperar(async () => (await contato('5566999990001'))?.name === 'Cris'));
  await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: 'L3', chat: '111222333444555@lid', fromMe: true, text: 'Oi Cris, respondi no celular' }));
  assert.ok(await esperar(async () => (await mensagens((await contato('5566999990001')).id)).some((m) => m.body === 'Oi Cris, respondi no celular' && m.sender === 'human')), 'o LID foi ligado ao telefone');

  // 11) Grupo e canal: ignorados.
  await postarWebhook(base, gw.webhookUrl(), { type: 'Message', event: { Info: { Chat: '120363@g.us', IsGroup: true, ID: 'G1', PushName: 'Grupo' }, Message: { conversation: 'oi grupo' } } });
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!(await contatos()).some((c) => c.name === 'Grupo'));

  // 12) Áudio gravado sai como nota de voz ogg/opus para o contato.
  const audio = await api(`/api/contacts/${lia.id}/audio-upload`, { method: 'POST', body: { dataUrl: `data:audio/ogg;base64,${Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24)]).toString('base64')}` } });
  assert.equal(audio.status, 200, audio.text);
  assert.equal(audio.json.wa.sentViaWhatsApp, true, JSON.stringify(audio.json.wa));
  const envioAudio = gw.sends('audio').at(-1).body;
  assert.equal(envioAudio.Phone, '5566900000210');
  assert.equal(envioAudio.PTT, true);
  assert.match(envioAudio.Audio, /^data:audio\/ogg;base64,/);
  assert.ok(gw.requests.some((r) => r.path === '/chat/presence' && r.body.Media === 'audio'), 'gravando áudio...');

  // 13) Mídia recebida (base64): imagem abre na página; arquivo que não é o que diz ser só baixa; sempre nosniff.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: 'M1', chat, media: { part: 'imageMessage', mimeType: 'image/png', base64: png.toString('base64') } }));
  await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: 'M2', chat, media: { part: 'imageMessage', mimeType: 'image/png', base64: Buffer.from('<script>alert(1)</script>').toString('base64') } }));
  const metaDe = async (id) => (await mensagens(dani.id)).map((m) => JSON.parse(m.meta_json || '{}')).find((m) => m.waId === id);
  assert.ok(await esperar(async () => (await metaDe('M1'))?.imageUrl && (await metaDe('M2'))?.fileUrl));
  const img = await raw((await metaDe('M1')).imageUrl);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
  const falso = await raw((await metaDe('M2')).fileUrl);
  assert.match(falso.headers.get('content-disposition') || '', /^attachment/, 'HTML disfarçado de imagem só baixa');
  assert.equal((await metaDe('M2')).unverified, true);

  // 14) Editar o número reaplica webhook e HMAC no gateway, sem reconectar nem novo QR; falha vira aviso.
  const conexoes = pedidos(gw, '/session/connect').length;
  const novoHmac = 'n'.repeat(40);
  const edit = await api(`/api/whatsapp/numeros/${principal.id}`, { method: 'PATCH', body: { config: { hmacSecret: novoHmac, webhookBaseUrl: 'http://zapflow:9999' } } });
  assert.equal(edit.status, 200, edit.text);
  assert.equal(edit.json.aviso, undefined);
  assert.equal(gw.state.hmac, novoHmac);
  assert.equal(gw.state.webhook, `http://zapflow:9999/api/whatsapp/webhook/wuzapi?n=${principal.id}&token=${token}`, 'mesmo token, URL nova');
  assert.equal(pedidos(gw, '/session/connect').length, conexoes, 'sem reconectar');
  assert.equal((await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: 'R1', chat: '5566900000400@s.whatsapp.net', text: 'oi' }), { hmac: novoHmac })).status, 200, 'o segredo novo passa');
  assert.equal((await postarWebhook(base, gw.webhookUrl(), eventoMensagem({ id: 'R2', chat: '5566900000400@s.whatsapp.net', text: 'oi' }), { hmac: HMAC_FALSO })).status, 401, 'o antigo não passa mais');
  const fora = await api(`/api/whatsapp/numeros/${principal.id}`, { method: 'PATCH', body: { config: { baseUrl: 'http://127.0.0.1:1', token: TOKEN_FALSO } } });
  assert.match(fora.json.aviso, /Conecte de novo/);
  assert.equal((await numeroDe(principal.id)).config.baseUrl, 'http://127.0.0.1:1');
  await api(`/api/whatsapp/numeros/${principal.id}`, { method: 'PATCH', body: { config: { baseUrl: gw.url, token: TOKEN_FALSO, hmacSecret: novoHmac } } });
  assert.equal((await numeroDe(principal.id)).segredos.hmacSecret, true);

  // 15) Corpo grande (mídia acima dos 10 MB do parser global).
  const grande = JSON.stringify(eventoMensagem({ id: 'G2', chat: '5566900000401@s.whatsapp.net', media: { part: 'audioMessage', mimeType: 'audio/ogg', base64: Buffer.concat([Buffer.from('OggS'), crypto.randomBytes(12 * 1024 * 1024)]).toString('base64') } }));
  const u = new URL(gw.webhookUrl());
  const resp = await fetch(`${base}/api/whatsapp/webhook/wuzapi${u.search}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hmac-signature': crypto.createHmac('sha256', novoHmac).update(grande).digest('hex') }, body: grande });
  assert.equal(resp.status, 200, 'webhook de ~16 MB aceito (acima dos 10 MB do parser global)');
  assert.ok(await esperar(() => contato('5566900000401')));

  // 16) Celular BR sem JID conhecido: o gateway diz qual é o JID real (sem o 9), que é gravado e reutilizado.
  gw.state.check = { '5566900000500': null, '556600000500': '556600000500@s.whatsapp.net' };
  const ana = (await api('/api/contacts', { method: 'POST', body: { name: 'Ana', phone: '5566900000500' } })).json;
  const e1 = await api(`/api/contacts/${ana.id}/send`, { method: 'POST', body: { text: 'Oi Ana' } });
  assert.equal(e1.json.sent, true, JSON.stringify(e1.json));
  assert.equal(gw.sends('text').at(-1).body.Phone, '556600000500@s.whatsapp.net');
  const consultas = pedidos(gw, '/user/check').length;
  assert.deepEqual(pedidos(gw, '/user/check').at(-1).body, { Phone: ['5566900000500', '556600000500'] });
  await api(`/api/contacts/${ana.id}/send`, { method: 'POST', body: { text: 'Segunda' } });
  assert.equal(pedidos(gw, '/user/check').length, consultas, 'JID gravado: não consulta de novo');
  gw.state.check = {};
  const nao = (await api('/api/contacts', { method: 'POST', body: { name: 'Nao', phone: '5566900000501' } })).json;
  const enviosAntes = gw.sends('text').length;
  const e2 = await api(`/api/contacts/${nao.id}/send`, { method: 'POST', body: { text: 'Oi' } });
  assert.equal(e2.json.sent, false);
  assert.match(e2.json.reason, /não está no WhatsApp/);
  assert.equal(gw.sends('text').length, enviosAntes);

  // 17) Envios seguidos ao mesmo contato saem na ordem, um por vez.
  gw.state.check = null;
  const ordem = (await api('/api/contacts', { method: 'POST', body: { name: 'Ordem', phone: '5566900000600' } })).json;
  const inicio = gw.sends('text').length;
  await Promise.all(['um', 'dois', 'tres'].map((t) => api(`/api/contacts/${ordem.id}/send`, { method: 'POST', body: { text: t } })));
  assert.equal(gw.sends('text').length - inicio, 3);
  assert.deepEqual(gw.sends('text').slice(inicio).map((s) => s.body.Body).sort(), ['dois', 'tres', 'um']);

  // 18) Desconectar mantém o aparelho vinculado; desvincular faz logout (e a conexão volta pedindo QR).
  const d1 = await api(`/api/whatsapp/numeros/${principal.id}/desconectar`, { method: 'POST', body: {} });
  assert.equal(d1.status, 200, d1.text);
  assert.equal(pedidos(gw, '/session/disconnect').length, 1);
  assert.equal(pedidos(gw, '/session/logout').length, 0);
  assert.equal(d1.json.numero.status, 'disconnected');
  gw.state.loggedIn = true;
  const d2 = await api(`/api/whatsapp/numeros/${principal.id}/desconectar`, { method: 'POST', body: { apagarSessao: true } });
  assert.equal(d2.status, 200, d2.text);
  assert.equal(pedidos(gw, '/session/logout').length, 1);
  assert.equal(gw.state.loggedIn, false);
  await api(`/api/whatsapp/numeros/${principal.id}/conectar`, { method: 'POST' });
  assert.equal((await numeroDe(principal.id)).status, 'qr');

  // 19) Evento "Connected" do webhook: a lista passa a mostrar conectado sem esperar o próximo polling.
  gw.pair();
  await postarWebhook(base, gw.webhookUrl(), { type: 'Connected', instanceName: 'zapflow', event: {} }, { hmac: novoHmac });
  assert.ok(await esperar(async () => (await numeroDe(principal.id)).status === 'connected'));

  // 20) Gateway em formato não JSON: 415 e aviso claro no número; sem token nem o aviso é gravado.
  const form = await fetch(`${base}/api/whatsapp/webhook/wuzapi${u.search}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'jsonData=%7B%7D' });
  assert.equal(form.status, 415);
  assert.match((await numeroDe(principal.id)).erro, /WEBHOOK_FORMAT=json/);
  assert.equal((await fetch(`${base}/api/whatsapp/webhook/wuzapi?token=errado`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'a=1' })).status, 401);

  // 21) Dois números (WuzAPI) e outra unidade: cada webhook entra só no número dele.
  const U2 = (await api('/api/rede/empresas', { method: 'POST', body: { nome: 'Loja Dois', unidade: { nome: 'Norte' } } })).json.unidade.id;
  const vendas = await criarNumeroWuzapi(api, gw2, { nome: 'Vendas', unidade: U2, hmacSecret: null, respostaAutomatica: false });
  assert.equal(gw2.webhookNumero(), vendas.id);
  assert.ok(gw2.webhookUrl().includes(`u=${U2}`), 'o webhook de outra unidade leva ?u=');
  assert.equal(gw2.state.hmac.length, 48, 'sem segredo informado, o ZapFlow gera um de 48 caracteres');
  assert.equal((await numeroDe(vendas.id, U2)).segredos.hmacSecret, true);
  gw2.pair();
  await postarWebhook(base, gw2.webhookUrl(), eventoMensagem({ id: 'V1', chat: '5531900000001@s.whatsapp.net', text: 'oi, sou da norte', name: 'Vera' }), { hmac: gw2.state.hmac });
  assert.ok(await esperar(async () => (await contato('5531900000001', U2))?.wa_numero_id === vendas.id));
  assert.equal(await contato('5531900000001'), undefined, 'não aparece na unidade principal');
  assert.equal(gw2.sends('text').length, 0, 'número com resposta automática desligada não responde sozinho');
  // O token de um número não abre o webhook do outro.
  const cruzado = `http://x/api/whatsapp/webhook/wuzapi?n=${vendas.id}&token=${token}&u=${U2}`;
  assert.equal((await postarWebhook(base, cruzado, eventoMensagem({ id: 'V2', chat: '5531900000002@s.whatsapp.net', text: 'x' }), { hmac: gw2.state.hmac })).status, 401);

  // 22) Remover o número derruba a conexão (sem desvincular o aparelho) e solta as conversas.
  const rm = await api(`/api/whatsapp/numeros/${vendas.id}`, { method: 'DELETE', headers: na(U2) });
  assert.equal(rm.status, 200, rm.text);
  assert.equal(pedidos(gw2, '/session/logout').length, 0);
  assert.equal(pedidos(gw2, '/session/disconnect').length, 1);

  console.log('✅ WuzAPI como número: conexão, webhook por número, HMAC, dedup, fromMe, eco, LID, mídia, envios e unidades.');
} finally {
  stop();
  gw.stop();
  gw2.stop();
  fs.rmSync(pastaWa, { recursive: true, force: true });
}
