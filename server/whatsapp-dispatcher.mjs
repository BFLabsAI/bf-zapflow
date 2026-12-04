import crypto from 'crypto';
import { getSetting, setSetting } from './db.mjs';
import { getDecryptedConnectionConfig } from './garimpo-system.mjs';
import { sendWhatsAppText as sendBaileysText, sendWhatsAppAudio as sendBaileysAudio, sendPresence as sendBaileysPresence, getWhatsAppStatus } from './baileys.mjs';
import { sendHumanized } from './whatsapp-send-queue.mjs';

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
  return 'baileys';
}

/** Por que o provedor não consegue enviar agora (null = pronto). Checado antes de entrar na fila. */
function notReadyReason(provider) {
  if (provider === 'baileys') return getWhatsAppStatus().status === 'connected' ? null : 'WhatsApp não conectado (salvo na inbox local).';
  const cfg = getDecryptedConnectionConfig('whatsapp', provider);
  if (provider === 'meta') return cfg.phoneNumberId && cfg.token ? null : 'API Oficial da Meta não configurada (Phone Number ID ou Token ausente).';
  if (provider === 'evolution') return cfg.url && cfg.apiKey && cfg.instancia ? null : 'Evolution API incompleta.';
  if (provider === 'zapi') return cfg.instancia && cfg.token ? null : 'Z-API incompleta.';
  if (provider === 'uazapi') return cfg.url && cfg.token ? null : 'UAZAPI incompleta.';
  if (provider === 'waha') return cfg.url ? null : 'WAHA não configurado.';
  return `Provedor de WhatsApp desconhecido: ${provider}.`;
}

/** Presença opcional por provedor: só o Baileys mostra "digitando..."; os HTTP apenas esperam o atraso. */
function presenceFor(provider, digits) {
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
  return sendHumanized(digits, () => postText(provider, digits, text), {
    textLength: typing ? String(text).length : -1,
    sendPresence: presenceFor(provider, digits),
  }).catch((err) => ({ sent: false, provider, official, reason: err?.message || 'Erro ao enviar.' }));
}

/**
 * Áudio (nota de voz) pelo provedor ativo. Só o Baileys envia arquivo de áudio hoje; os demais
 * devolvem sent:false com o motivo, no mesmo formato do envio de texto.
 */
export async function sendWhatsAppAudioUnified(phone, filePath) {
  const digits = cleanDigits(phone);
  if (!digits || !filePath) return { sent: false, reason: 'Telefone ou arquivo de áudio vazios.' };
  const provider = getActiveWhatsAppProvider();
  if (provider !== 'baileys') {
    return { sent: false, provider, official: provider === 'meta', reason: `O provedor "${provider}" ainda não envia áudio por aqui (a nota de voz fica salva só na conversa).` };
  }
  const reason = notReadyReason(provider);
  if (reason) return { sent: false, provider, official: false, reason: reason.replace('salvo na inbox local', 'áudio salvo na conversa local') };
  return sendHumanized(digits, async () => {
    const res = await sendBaileysAudio(digits, filePath);
    return { sent: Boolean(res.sentViaWhatsApp), provider, official: false, messageId: res.waId || null, ...(res.reason ? { reason: res.reason } : {}) };
  }, { textLength: 40, presence: 'recording', sendPresence: presenceFor(provider, digits) }).catch((err) => ({ sent: false, provider, official: false, reason: err?.message || 'Erro ao enviar áudio.' }));
}

/** O provedor ativo está pronto para enviar? (Baileys: sessão conectada; os demais: credenciais preenchidas.) */
export function isWhatsAppReady() {
  return notReadyReason(getActiveWhatsAppProvider()) === null;
}

export function getWhatsAppStatusUnified() {
  const base = getWhatsAppStatus();
  const activeProvider = getActiveWhatsAppProvider();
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

export function registerWhatsAppWebhookRoutes(app, { onIncomingMessage }) {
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

      const body = req.body || {};
      // 1) Official Meta Cloud API payload
      if (Array.isArray(body.entry)) {
        for (const entry of body.entry) {
          for (const change of entry.changes || []) {
            const val = change.value || {};
            const contacts = val.contacts || [];
            for (const msg of val.messages || []) {
              const from = cleanDigits(msg.from);
              const text = msg.text?.body || msg.button?.text || msg.interactive?.button_reply?.title || '';
              if (!from || !text) continue;
              const contactName = contacts.find((c) => cleanDigits(c.wa_id) === from)?.profile?.name || from;
              if (typeof onIncomingMessage === 'function') {
                await onIncomingMessage({ phone: from, name: contactName, text, waId: msg.id, provider: 'meta' });
              }
            }
          }
        }
        return res.status(200).json({ ok: true, provider: 'meta' });
      }

      // 2) WAHA (qualquer motor: WEBJS, NOWEB, GOWS):
      //    { event: 'message', session, payload: { id, from: '5566...@c.us', fromMe, body } }
      //    https://waha.devlike.pro/docs/how-to/events/
      if (typeof body.event === 'string' && body.payload && typeof body.payload === 'object') {
        const p = body.payload;
        const jid = String(p.from || '');
        // @lid não traz o número do cliente; grupos e status não são conversa de atendimento.
        const direct = jid.endsWith('@c.us') || jid.endsWith('@s.whatsapp.net');
        if (body.event === 'message' && !p.fromMe && direct && p.body && typeof onIncomingMessage === 'function') {
          const phone = cleanDigits(jid.split('@')[0]);
          await onIncomingMessage({
            phone,
            name: p._data?.notifyName || p._data?.pushName || phone,
            text: String(p.body),
            waId: p.id,
            provider: 'waha',
          });
        }
        return res.status(200).json({ ok: true, provider: 'waha' });
      }

      // 3) Generic webhook payload (Evolution / Z-API / UAZAPI)
      const phone = cleanDigits(body.phone || body.from || body.data?.key?.remoteJid || '');
      const text =
        body.text?.message ||
        body.message?.conversation ||
        body.data?.message?.conversation ||
        body.data?.message?.extendedTextMessage?.text ||
        body.body ||
        '';
      // Grupo, status, canal e mensagem que o próprio número mandou não são atendimento:
      // responder geraria conversa em laço ou a IA falando dentro de grupo.
      const chat = String(body.data?.key?.remoteJid || body.message?.chatid || body.chatId || body.phone || body.from || '');
      const fromMe = Boolean(body.fromMe || body.data?.key?.fromMe || body.message?.fromMe);
      const notChat = Boolean(body.isGroup || body.message?.isGroup) || /@g\.us$|@broadcast$|@newsletter$|-group$/i.test(chat);
      if (!fromMe && !notChat && phone && text && typeof onIncomingMessage === 'function') {
        await onIncomingMessage({
          phone,
          name: body.pushName || body.senderName || phone,
          text: String(text),
          waId: body.data?.key?.id || body.messageId || body.id || undefined,
          provider: getActiveWhatsAppProvider(),
        });
      }
      return res.status(200).json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: err?.message || 'Erro ao processar webhook do WhatsApp.' });
    }
  });
}
