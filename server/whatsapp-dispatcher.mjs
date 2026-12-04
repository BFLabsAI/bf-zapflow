import crypto from 'crypto';
import { getSetting, setSetting } from './db.mjs';
import { getDecryptedConnectionConfig } from './garimpo-system.mjs';
import {
  isWuzapiConfigured, getWuzapiCachedStatus, getWuzapiStatus, connectWuzapi, disconnectWuzapi,
  sendWuzapiText, sendWuzapiAudio, wuzapiPresence,
} from './whatsapp-wuzapi.mjs';
import { sendWhatsAppText as sendBaileysText, sendWhatsAppAudio as sendBaileysAudio, sendPresence as sendBaileysPresence, getWhatsAppStatus, connectWhatsApp, disconnectWhatsApp } from './baileys.mjs';
import { normalizePhone, parseWhatsAppId, firstPhone } from './phone.mjs';
import { sendHumanized, rememberSentId, wasSentByZapFlow } from './whatsapp-send-queue.mjs';

// Segredo do webhook: vai na URL cadastrada no gateway (?token=) ou no header X-ZapFlow-Token.
// Sem ele (ou sem a assinatura da Meta), qualquer um que alcançasse o servidor injetava mensagens
// e fazia o número conectado responder para qualquer telefone.
export function getWebhookToken() {
  let t = String(getSetting('webhook_token', '') || '');
  if (!t) {
    t = 'zwh_' + crypto.randomBytes(20).toString('hex');
    setSetting('webhook_token', t);
  }
  return t;
}

function hasValidWebhookToken(req) {
  const provided = String(req.query?.token || req.headers['x-zapflow-token'] || '');
  const t = getWebhookToken();
  const a = Buffer.from(provided);
  const b = Buffer.from(t);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function cleanDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

/** Id da mensagem devolvido pelo gateway (o formato muda de um provedor para outro). */
function extractMessageId(json) {
  const j = json && typeof json === 'object' ? json : {};
  const id = j.messages?.[0]?.id || j.key?.id || j.data?.key?.id || j.messageId || j.messageid || j.zaapId || j.id?.id || j.id || j.data?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
}

/** Resposta de um gateway HTTP: lê o corpo JSON (se houver) e padroniza o resultado. */
async function httpResult(resp, provider, label) {
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) return { sent: false, provider, official: false, reason: json?.error?.message || json?.message || `${label} HTTP ${resp.status}` };
  return { sent: true, provider, official: false, messageId: extractMessageId(json) };
}

/** Acrescenta o nome antigo do campo (`sentViaWhatsApp`) para o front que ainda o lê. */
export function withLegacyAlias(result) {
  return { ...result, sentViaWhatsApp: Boolean(result?.sent) };
}

export function getActiveWhatsAppProvider() {
  const store = getSetting('garimpo_connections', {}) || {};
  const explicit = store.active?.whatsapp;
  if (explicit) return explicit;
  const metaCfg = getDecryptedConnectionConfig('whatsapp', 'meta');
  if (metaCfg.phoneNumberId && metaCfg.token) return 'meta';
  return 'wuzapi';
}

/** Guarda o id do que foi enviado: o gateway devolve a mensagem como eco (fromMe) e ela não é "do celular". */
function lembrarEnvio(result) {
  if (result?.sent && result.messageId) rememberSentId(result.messageId);
  return result;
}

/** Por que o provedor não consegue enviar agora (null = pronto). Checado antes de entrar na fila. */
function notReadyReason(provider) {
  if (provider === 'wuzapi') return isWuzapiConfigured() ? null : 'WuzAPI não configurada (salvo na inbox local).';
  if (provider === 'baileys') return getWhatsAppStatus().status === 'connected' ? null : 'WhatsApp não conectado (salvo na inbox local).';
  const cfg = getDecryptedConnectionConfig('whatsapp', provider);
  if (provider === 'meta') return cfg.phoneNumberId && cfg.token ? null : 'API Oficial da Meta não configurada (Phone Number ID ou Token ausente).';
  if (provider === 'evolution') return cfg.url && cfg.apiKey && cfg.instancia ? null : 'Evolution API incompleta.';
  if (provider === 'zapi') return cfg.instancia && cfg.token ? null : 'Z-API incompleta.';
  if (provider === 'uazapi') return cfg.url && cfg.token ? null : 'UAZAPI incompleta.';
  if (provider === 'waha') return cfg.url ? null : 'WAHA não configurado.';
  return `Provedor de WhatsApp desconhecido: ${provider}.`;
}

/** Presença opcional por provedor: Baileys e WuzAPI mostram "digitando..."; os HTTP apenas esperam o atraso. */
function presenceFor(provider, digits) {
  if (provider === 'wuzapi') return wuzapiPresence(digits);
  return provider === 'baileys' ? (state) => sendBaileysPresence(digits, state) : undefined;
}

// Envio de texto de verdade, um provedor por vez. Roda dentro da fila do destinatário.
async function postText(provider, digits, text) {
  const cfg = getDecryptedConnectionConfig('whatsapp', provider);
  const timeout = AbortSignal.timeout(12000);
  try {
    if (provider === 'meta') {
      const resp = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(cfg.phoneNumberId)}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: digits,
          type: 'text',
          text: { preview_url: false, body: String(text) },
        }),
        signal: timeout,
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) return { sent: false, provider, official: true, reason: json?.error?.message || `Meta Cloud API HTTP ${resp.status}` };
      return { sent: true, provider, official: true, messageId: json?.messages?.[0]?.id || null };
    }
    if (provider === 'evolution') {
      const base = cfg.url.replace(/\/+$/, '');
      const resp = await fetch(`${base}/message/sendText/${encodeURIComponent(cfg.instancia)}`, {
        method: 'POST',
        headers: { apikey: cfg.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: digits, text: String(text) }),
        signal: timeout,
      });
      return await httpResult(resp, provider, 'Evolution');
    }
    if (provider === 'zapi') {
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.clientToken) headers['Client-Token'] = cfg.clientToken;
      const resp = await fetch(
        `https://api.z-api.io/instances/${encodeURIComponent(cfg.instancia)}/token/${encodeURIComponent(cfg.token)}/send-text`,
        { method: 'POST', headers, body: JSON.stringify({ phone: digits, message: String(text) }), signal: timeout }
      );
      return await httpResult(resp, provider, 'Z-API');
    }
    if (provider === 'uazapi') {
      const base = cfg.url.replace(/\/+$/, '');
      const resp = await fetch(`${base}/send/text`, {
        method: 'POST',
        headers: { token: cfg.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: digits, text: String(text) }),
        signal: timeout,
      });
      return await httpResult(resp, provider, 'UAZAPI');
    }
    if (provider === 'waha') {
      const base = cfg.url.replace(/\/+$/, '');
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.apiKey) headers['X-Api-Key'] = cfg.apiKey;
      const resp = await fetch(`${base}/api/sendText`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ session: cfg.session || 'default', chatId: `${digits}@c.us`, text: String(text) }),
        signal: timeout,
      });
      return await httpResult(resp, provider, 'WAHA');
    }
    if (provider === 'wuzapi') return await sendWuzapiText(digits, text);
    // Baileys local (não oficial)
    const res = await sendBaileysText(digits, text);
    return { sent: Boolean(res.sentViaWhatsApp), provider: 'baileys', official: false, messageId: res.waId || null, ...(res.reason ? { reason: res.reason } : {}) };
  } catch (err) {
    return { sent: false, provider, official: provider === 'meta', reason: err?.message || `Erro de rede (${provider}).` };
  }
}

/**
 * Texto pelo provedor ativo, na fila do destinatário e com o atraso de "digitando...".
 * @param {{ typing?: boolean }} [opts] typing=false: escrito por uma pessoa, sai sem simular digitação.
 */
export async function sendWhatsAppTextUnified(phone, text, opts = {}) {
  const digits = cleanDigits(phone);
  if (!digits || !text) return { sent: false, reason: 'Telefone ou mensagem vazios.' };
  const provider = getActiveWhatsAppProvider();
  const official = provider === 'meta';
  const reason = notReadyReason(provider);
  if (reason) return { sent: false, provider, official, reason };
  const typing = opts.typing !== false;
  // A fila e o reconhecimento do eco usam a mesma chave do inbound: o telefone normalizado.
  return sendHumanized(normalizePhone(phone) || digits, async () => lembrarEnvio(await postText(provider, digits, text)), {
    text,
    textLength: typing ? String(text).length : -1,
    sendPresence: presenceFor(provider, digits),
  }).catch((err) => ({ sent: false, provider, official, reason: err?.message || 'Erro ao enviar.' }));
}

/**
 * Áudio (nota de voz) pelo provedor ativo. Só o Baileys e a WuzAPI enviam arquivo de áudio hoje; os demais
 * devolvem sent:false com o motivo, no mesmo formato do envio de texto.
 */
export async function sendWhatsAppAudioUnified(phone, filePath) {
  const digits = cleanDigits(phone);
  if (!digits || !filePath) return { sent: false, reason: 'Telefone ou arquivo de áudio vazios.' };
  const provider = getActiveWhatsAppProvider();
  if (provider !== 'baileys' && provider !== 'wuzapi') {
    return { sent: false, provider, official: provider === 'meta', reason: `O provedor "${provider}" ainda não envia áudio por aqui (a nota de voz fica salva só na conversa).` };
  }
  const reason = notReadyReason(provider);
  if (reason) return { sent: false, provider, official: false, reason: reason.replace('salvo na inbox local', 'áudio salvo na conversa local') };
  if (provider === 'wuzapi') {
    return sendHumanized(normalizePhone(phone) || digits, async () => lembrarEnvio(await sendWuzapiAudio(digits, filePath)), {
      textLength: 40, presence: 'recording', sendPresence: wuzapiPresence(digits, 'audio'),
    }).catch((err) => ({ sent: false, provider, official: false, reason: err?.message || 'Erro ao enviar áudio.' }));
  }
  return sendHumanized(normalizePhone(phone) || digits, async () => {
    const res = await sendBaileysAudio(digits, filePath);
    return lembrarEnvio({ sent: Boolean(res.sentViaWhatsApp), provider, official: false, messageId: res.waId || null, ...(res.reason ? { reason: res.reason } : {}) });
  }, { textLength: 40, presence: 'recording', sendPresence: presenceFor(provider, digits) }).catch((err) => ({ sent: false, provider, official: false, reason: err?.message || 'Erro ao enviar áudio.' }));
}

/** O provedor ativo está pronto para enviar? (Baileys: sessão conectada; os demais: credenciais preenchidas.) */
export function isWhatsAppReady() {
  return notReadyReason(getActiveWhatsAppProvider()) === null;
}

export function getWhatsAppStatusUnified() {
  const activeProvider = getActiveWhatsAppProvider();
  const base = activeProvider === 'wuzapi' ? getWuzapiCachedStatus() : getWhatsAppStatus();
  if (activeProvider === 'meta') {
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    const configured = Boolean(cfg.phoneNumberId && cfg.token);
    return {
      ...base,
      activeProvider: 'meta',
      official: true,
      status: configured ? 'connected' : 'disconnected',
      connectedUser: configured ? { id: cfg.phoneNumberId, name: `Meta Cloud API (${cfg.phoneNumberId})` } : null,
    };
  }
  return {
    ...base,
    activeProvider,
    official: false,
  };
}

/** Status consultando o gateway (WuzAPI responde pela rede); os demais provedores devolvem o último conhecido. */
export async function refreshWhatsAppStatusUnified() {
  if (getActiveWhatsAppProvider() === 'wuzapi') await getWuzapiStatus();
  return getWhatsAppStatusUnified();
}

/** Botão "Gerar QR Code": inicia a sessão do provedor ativo (WuzAPI ou Baileys). */
export async function connectWhatsAppUnified() {
  if (getActiveWhatsAppProvider() === 'wuzapi') await connectWuzapi();
  else if (getActiveWhatsAppProvider() === 'baileys') await connectWhatsApp();
  return getWhatsAppStatusUnified();
}

export async function disconnectWhatsAppUnified({ wipe = false } = {}) {
  if (getActiveWhatsAppProvider() === 'wuzapi') await disconnectWuzapi({ logout: wipe });
  else if (getActiveWhatsAppProvider() === 'baileys') await disconnectWhatsApp(wipe);
  return getWhatsAppStatusUnified();
}

export function registerWhatsAppWebhookRoutes(app, { onIncomingMessage, onOutgoingFromPhone }) {
  // Official Meta Cloud API Webhook Verification
  app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
    if (mode === 'subscribe' && cfg.verifyToken && token === cfg.verifyToken) {
      return res.status(200).send(String(challenge || ''));
    }
    return res.status(403).json({ error: 'Verify token inválido para o webhook da Meta.' });
  });

  // URL do webhook com o token, para o painel (rota autenticada: só a /api/whatsapp/webhook é pública).
  app.get('/api/whatsapp/webhook-info', (req, res) => {
    res.json({ ok: true, token: getWebhookToken(), path: '/api/whatsapp/webhook' });
  });

  // Official Meta Cloud API Webhook Receiver (+ generic JSON webhook for Evolution/Z-API/WAHA)
  app.post('/api/whatsapp/webhook', async (req, res) => {
    try {
      const cfg = getDecryptedConnectionConfig('whatsapp', 'meta');
      const sig = req.headers['x-hub-signature-256'];
      // Aceita a assinatura da Meta (com o App Secret configurado) OU o token do webhook. Antes, sem o
      // header de assinatura, nada era conferido.
      let signedByMeta = false;
      if (cfg.appSecret && sig && req.body) {
        const expected = 'sha256=' + crypto.createHmac('sha256', cfg.appSecret).update(req.rawBody || Buffer.from(JSON.stringify(req.body))).digest('hex');
        if (String(sig).length !== expected.length || !crypto.timingSafeEqual(Buffer.from(String(sig)), Buffer.from(expected))) {
          return res.status(401).json({ error: 'Assinatura X-Hub-Signature-256 inválida.' });
        }
        signedByMeta = true;
      }
      if (!signedByMeta && !hasValidWebhookToken(req)) {
        return res.status(401).json({ error: 'Webhook sem assinatura da Meta e sem token válido. Use a URL mostrada em Conexões → WhatsApp.' });
      }

      // Responde 200 já: o gateway (Meta, Evolution, WAHA...) reenvia o webhook quando a resposta demora,
      // e a IA pode levar segundos. O processamento segue depois, com erro registrado no log.
      const body = req.body || {};
      const { provider, events } = parseWebhookBody(body);
      res.status(200).json({ ok: true, provider });
      setImmediate(() => {
        processWebhookEvents(events, { onIncomingMessage, onOutgoingFromPhone }).catch((err) => {
          console.error('[whatsapp] erro ao processar webhook:', err?.message || err);
        });
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || 'Erro ao processar webhook do WhatsApp.' });
    }
  });
}

/**
 * Converte o corpo do webhook (Meta, WAHA ou genérico Evolution/Z-API/UAZAPI) numa lista de eventos
 * { direction: 'in' | 'out', phone, name, text, waId, provider }.
 */
export function parseWebhookBody(body) {
  const events = [];
  // 1) Official Meta Cloud API payload
  if (Array.isArray(body.entry)) {
    for (const entry of body.entry) {
      for (const change of entry.changes || []) {
        const val = change.value || {};
        const contacts = val.contacts || [];
        for (const msg of val.messages || []) {
          const from = normalizePhone(msg.from);
          const text = msg.text?.body || msg.button?.text || msg.interactive?.button_reply?.title || '';
          if (!from || !text) continue;
          const contactName = contacts.find((c) => normalizePhone(c.wa_id) === from)?.profile?.name || from;
          events.push({ direction: 'in', phone: from, name: contactName, text, waId: msg.id, provider: 'meta' });
        }
      }
    }
    return { provider: 'meta', events };
  }

  // 2) WAHA (qualquer motor: WEBJS, NOWEB, GOWS):
  //    { event: 'message', session, payload: { id, from: '5566...@c.us', to, fromMe, body } }
  //    https://waha.devlike.pro/docs/how-to/events/
  if (typeof body.event === 'string' && body.payload && typeof body.payload === 'object') {
    const p = body.payload;
    // Em mensagem nossa o cliente é o destinatário. @lid não traz o número do cliente; grupos e
    // status não são conversa de atendimento.
    const jid = String(p.fromMe ? p.to || '' : p.from || '');
    const direct = parseWhatsAppId(jid).kind === 'phone' && jid.includes('@');
    if ((body.event === 'message' || body.event === 'message.any') && direct && p.body) {
      const phone = normalizePhone(jid);
      events.push({
        direction: p.fromMe ? 'out' : 'in',
        phone,
        name: p._data?.notifyName || p._data?.pushName || phone,
        text: String(p.body),
        waId: p.id,
        provider: 'waha',
      });
    }
    return { provider: 'waha', events };
  }

  // 3) Generic webhook payload (Evolution / Z-API / UAZAPI)
  const fromMe = Boolean(body.fromMe || body.data?.key?.fromMe || body.message?.fromMe);
  const remoteJid = body.data?.key?.remoteJid || body.message?.chatid || body.chatId || '';
  // Em mensagem nossa, "from" é o nosso número: o cliente é o chat.
  // Só telefone de verdade serve de identidade: um @lid (identificador interno) não vira contato.
  const key = body.data?.key || {};
  const phone = fromMe
    ? firstPhone(remoteJid, key.remoteJidAlt, body.phone, body.to)
    : firstPhone(body.phone, body.from, key.remoteJidAlt, key.senderPn, remoteJid);
  const text =
    body.text?.message ||
    body.message?.conversation ||
    body.data?.message?.conversation ||
    body.data?.message?.extendedTextMessage?.text ||
    body.body ||
    '';
  // Grupo, status e canal não são atendimento: responder geraria a IA falando dentro de grupo.
  const chat = String(remoteJid || body.phone || body.from || '');
  const notChat = Boolean(body.isGroup || body.message?.isGroup) || /@g\.us$|@broadcast$|@newsletter$|-group$/i.test(chat);
  if (!notChat && phone && text) {
    events.push({
      direction: fromMe ? 'out' : 'in',
      phone,
      name: body.pushName || body.senderName || phone,
      text: String(text),
      waId: body.data?.key?.id || body.messageId || body.id || undefined,
      provider: getActiveWhatsAppProvider(),
    });
  }
  return { provider: undefined, events };
}

async function processWebhookEvents(events, { onIncomingMessage, onOutgoingFromPhone }) {
  for (const ev of events) {
    try {
      if (ev.direction === 'out') {
        // Resposta do atendente pelo celular (ou eco do que o próprio ZapFlow enviou): entra na conversa
        // como humana e pausa a IA, sem duplicar o que o ZapFlow já registrou.
        if (typeof onOutgoingFromPhone === 'function' && !wasSentByZapFlow(ev.waId)) {
          await onOutgoingFromPhone({ phone: ev.phone, text: ev.text, waId: ev.waId });
        }
      } else if (typeof onIncomingMessage === 'function') {
        await onIncomingMessage({ phone: ev.phone, name: ev.name, text: ev.text, waId: ev.waId, provider: ev.provider });
      }
    } catch (err) {
      console.error('[whatsapp] erro ao processar mensagem do webhook:', err?.message || err);
    }
  }
}
