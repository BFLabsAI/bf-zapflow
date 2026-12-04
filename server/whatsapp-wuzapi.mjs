// Ligação do ZapFlow com a WuzAPI: configuração (Conexões → WhatsApp), provider em cache, status/QR e
// webhook de entrada. O protocolo em si (cliente, parser, HMAC, mídia, áudio) fica em providers/wuzapi/.
import crypto from 'node:crypto';
import { db } from './db.mjs';
import { getDecryptedConnectionConfig, saveConnectionSecret } from './garimpo-system.mjs';
import { createWuzapiProvider, parseWebhook, validateWebhook, downloadMedia, MediaTooLargeError } from './providers/wuzapi/index.mjs';
import { transcribeAudio } from './transcribe.mjs';
import { normalizePhone } from './phone.mjs';
import { destinationFor, rememberJid, phoneForLid } from './whatsapp-jids.mjs';

export const WUZAPI_WEBHOOK_PATH = '/api/whatsapp/webhook/wuzapi';
export const WUZAPI_EVENTS = ['Message', 'ReadReceipt', 'Connected', 'Disconnected', 'LoggedOut', 'QR'];
const NOT_CONFIGURED = 'WuzAPI não configurada (URL, token e segredo HMAC em Conexões → WhatsApp).';
const OFFLINE = { status: 'disconnected', qrDataUrl: null, connectedUser: null, lastError: NOT_CONFIGURED };

/** Configuração salva em Conexões, com os padrões da rede interna do Docker. O token do webhook nasce na primeira leitura. */
export function getWuzapiConfig() {
  const c = getDecryptedConnectionConfig('whatsapp', 'wuzapi');
  let webhookToken = c.webhookToken || '';
  if (c.token && !webhookToken) {
    webhookToken = 'zwz_' + crypto.randomBytes(24).toString('hex');
    saveConnectionSecret('whatsapp', 'wuzapi', 'webhookToken', webhookToken);
  }
  return {
    baseUrl: (c.baseUrl || 'http://wuzapi:8080').replace(/\/+$/, ''),
    token: c.token || '',
    hmacSecret: c.hmacSecret || '',
    webhookToken,
    webhookBaseUrl: (c.webhookBaseUrl || `http://zapflow:${process.env.PORT || 4180}`).replace(/\/+$/, ''),
  };
}

export const isWuzapiConfigured = () => {
  const c = getDecryptedConnectionConfig('whatsapp', 'wuzapi');
  return Boolean(c.token && c.hmacSecret);
};

let cache = { key: '', provider: null };
/** Um provider por configuração: muda URL ou token e ele é recriado. */
export function getWuzapiProvider() {
  const c = getWuzapiConfig();
  if (!c.token) return null;
  const key = `${c.baseUrl}|${c.token}`;
  if (cache.key !== key) cache = { key, provider: createWuzapiProvider({ baseUrl: c.baseUrl, token: c.token }) };
  return cache.provider;
}

export const getWuzapiCachedStatus = () => getWuzapiProvider()?.getCachedStatus() || OFFLINE;
export const getWuzapiStatus = async () => (await getWuzapiProvider()?.getStatus()) || OFFLINE;

/** O que o gateway precisa ter cadastrado: URL do webhook (com o token), segredo HMAC e eventos. */
function webhookRegistration() {
  const c = getWuzapiConfig();
  return { webhookUrl: `${c.webhookBaseUrl}${WUZAPI_WEBHOOK_PATH}?token=${encodeURIComponent(c.webhookToken)}`, hmacSecret: c.hmacSecret, events: WUZAPI_EVENTS };
}

/** Registra webhook (com o token na URL), segredo HMAC e eventos, inicia a sessão e devolve status e QR. */
export async function connectWuzapi() {
  const p = getWuzapiProvider();
  if (!p || !isWuzapiConfigured()) return OFFLINE;
  return p.connect(webhookRegistration());
}

/** Depois de salvar a configuração: reaplica webhook e HMAC no gateway, sem novo QR. Falha vira aviso para a tela. */
export async function reapplyWuzapiRegistration() {
  const p = getWuzapiProvider();
  if (!p || !isWuzapiConfigured()) return { ok: true, skipped: true };
  try {
    await p.registerWebhook(webhookRegistration());
    return { ok: true };
  } catch (err) {
    return { ok: false, warning: `Configuração salva, mas não consegui atualizar o webhook na WuzAPI (${err?.message || err}). Reconecte para aplicar.` };
  }
}

/** logout=true desvincula o aparelho (a próxima conexão pede novo QR). */
export async function disconnectWuzapi({ logout = false } = {}) {
  return (await getWuzapiProvider()?.disconnect({ logout })) || OFFLINE;
}

const notConfigured = () => ({ sent: false, provider: 'wuzapi', official: false, reason: NOT_CONFIGURED });

const verified = new Set(); // celulares BR já conferidos nesta execução (quem nos escreveu já está no WhatsApp)
const notOnWhatsApp = new Map(); // telefone -> até quando lembrar que não está no WhatsApp
const NOT_FOUND_MS = 10 * 60_000;
export const markWuzapiVerified = (phone) => verified.add(normalizePhone(phone));

/**
 * Para onde enviar. Celular BR sem JID conhecido: o JID real pode ter ou não o 9º dígito, então o gateway é
 * consultado uma vez (/user/check), o JID real é gravado e o número que não está no WhatsApp falha com motivo claro.
 * @returns {Promise<{dest: string} | {error: string}>}
 */
export async function resolveWuzapiDestination(phone) {
  const p = getWuzapiProvider();
  const known = destinationFor(phone);
  const norm = normalizePhone(phone);
  if (!p || known.includes('@') || verified.has(norm) || !/^55\d{2}9\d{8}$/.test(norm)) return { dest: known };
  if ((notOnWhatsApp.get(norm) || 0) > Date.now()) return { error: `O número ${norm} não está no WhatsApp.` };
  let users;
  try {
    users = await p.client.checkUser([norm, norm.slice(0, 4) + norm.slice(5)]);
  } catch {
    return { dest: known }; // sem conseguir conferir, tenta enviar assim mesmo
  }
  const hit = users.filter((u) => u.isIn && u.jid).sort((a, b) => Number(b.query === norm) - Number(a.query === norm))[0];
  if (!hit) {
    if (!users.length) return { dest: known };
    notOnWhatsApp.set(norm, Date.now() + NOT_FOUND_MS);
    return { error: `O número ${norm} não está no WhatsApp.` };
  }
  verified.add(norm);
  const user = hit.jid.split(/[:@]/)[0];
  if (user === norm) return { dest: norm };
  rememberJid(norm, `${user}@s.whatsapp.net`);
  return { dest: `${user}@s.whatsapp.net` };
}

async function withDestination(phone, send) {
  const p = getWuzapiProvider();
  if (!p) return notConfigured();
  const r = await resolveWuzapiDestination(phone);
  if (r.error) return { sent: false, provider: 'wuzapi', official: false, reason: r.error };
  return send(p, r.dest);
}
export const sendWuzapiText = (phone, text) => withDestination(phone, (p, dest) => p.sendText(dest, text, { typing: false }));
export const sendWuzapiAudio = (phone, file) => withDestination(phone, (p, dest) => p.sendAudio(dest, file, { typing: false }));

/** "digitando…"/"gravando áudio…" para a fila do dispatcher (que também cuida da pausa). */
export function wuzapiPresence(phone, media = '') {
  const p = getWuzapiProvider();
  if (!p) return undefined;
  return async (state) => {
    const r = await resolveWuzapiDestination(phone);
    if (r.error) return;
    return state === 'recording' ? p.client.sendPresence(r.dest, 'composing', 'audio') : p.client.sendPresence(r.dest, state, media);
  };
}

// --- Entrada ---------------------------------------------------------------------------------------

/** Texto e meta da conversa para uma mídia recebida; o áudio é transcrito (Conexões → Transcrição). */
async function readMedia(ev, { download, transcribe }) {
  const m = ev.media;
  const caption = ev.text.trim();
  let saved;
  try {
    saved = await download({ id: ev.waId, url: m.url, base64: m.base64, mimeType: m.mimeType });
  } catch (err) {
    if (err instanceof MediaTooLargeError) return { text: `📎 ${m.fileName || 'Arquivo'} (${Math.round(err.bytes / 1048576)} MB): grande demais, veja no celular`, hasText: false, meta: {} };
    console.error('[wuzapi] falha ao baixar mídia recebida:', err?.message || err);
    return { text: '📎 Mídia recebida (não foi possível baixar)', hasText: false, meta: {} };
  }
  if (m.type === 'audio') {
    let transcription = null;
    try {
      transcription = await transcribe(saved.buffer, saved.mimeType || 'audio/ogg');
    } catch (err) {
      console.error('[wuzapi] falha ao transcrever áudio:', err?.message || err);
    }
    return { text: transcription || '🎤 Áudio recebido (sem transcrição)', hasText: Boolean(transcription), meta: { audioUrl: saved.url, transcription } };
  }
  if (m.type === 'image') return { text: caption || '📷 Imagem recebida', hasText: Boolean(caption), meta: { imageUrl: saved.url, caption } };
  const label = m.type === 'video' ? '🎞️ Vídeo recebido' : m.type === 'sticker' ? '🖼️ Figurinha recebida' : `📄 ${m.fileName || 'Documento recebido'}`;
  return { text: caption || label, hasText: Boolean(caption), meta: { fileUrl: saved.url, fileName: m.fileName || '' } };
}

/** Telefone do contato e, no caminho, guarda para onde responder (LID, 9º dígito). Null: não dá para identificar. */
function resolvePhone(ev) {
  const chatUser = ev.chatJid.split(/[:@]/)[0];
  if (ev.phone) {
    const phone = normalizePhone(ev.phone);
    const realJid = `${ev.phone}@s.whatsapp.net`;
    if (ev.lid || chatUser !== phone) rememberJid(phone, ev.lid ? realJid : `${chatUser}@s.whatsapp.net`, ev.lid);
    return phone;
  }
  if (!ev.lid) return null;
  if (ev.fromMe) return phoneForLid(ev.lid); // enviada pelo celular numa conversa @lid: só vale se já conhecemos o contato
  const phone = normalizePhone(ev.lid);
  rememberJid(phone, ev.lid, ev.lid);
  return phone;
}

/**
 * Um evento já traduzido por parseWebhook -> mesmo pipeline dos outros provedores.
 * @param {{ handleInbound: Function, recordOutgoing: Function, send: (phone: string, text: string) => Promise<any>, download?: Function, transcribe?: Function }} deps
 */
export async function processWuzapiEvent(ev, deps) {
  const { handleInbound, recordOutgoing, send, download = downloadMedia, transcribe = transcribeAudio } = deps;
  if (ev.kind === 'status') {
    const p = getWuzapiProvider();
    p?.noteStatus(ev.state);
    if (ev.state === 'connected') p?.getStatus().catch(() => {}); // completa o nome/número da conta conectada
    return { status: ev.state };
  }
  if (ev.kind !== 'message') return { ignored: ev.reason };
  const phone = resolvePhone(ev);
  if (!phone) return { ignored: 'sem telefone nem contato conhecido' };
  markWuzapiVerified(phone);

  if (ev.fromMe) {
    // Resposta do atendente pelo celular (ou eco do que o ZapFlow enviou: o pipeline reconhece e ignora).
    if (!ev.text.trim()) return { ignored: 'mídia enviada pelo celular' };
    return recordOutgoing({ phone, text: ev.text, waId: ev.waId });
  }
  // Reentrega do mesmo webhook: nem baixa a mídia de novo.
  if (ev.waId && db.prepare('SELECT 1 FROM messages WHERE wa_id = ?').get(ev.waId)) return { duplicate: true };

  let text = ev.text;
  let meta = {};
  let skipAutomation = false;
  if (ev.media) {
    const media = await readMedia(ev, { download: (m) => download({ ...m, id: ev.waId }), transcribe });
    text = media.text;
    meta = media.meta;
    skipAutomation = !media.hasText; // sem texto não há o que a IA responder: fica para o atendente
  }
  return handleInbound({ phone, name: ev.name, text, waId: ev.waId, meta, skipAutomation, send: (reply) => send(phone, reply) });
}

/** POST /api/whatsapp/webhook/wuzapi: token na URL + HMAC sobre o corpo cru; 200 na hora, processa depois. */
export function registerWuzapiWebhookRoute(app, deps) {
  app.post(WUZAPI_WEBHOOK_PATH, (req, res) => {
    const c = getWuzapiConfig();
    if (!req.rawBody) {
      // Corpo que não é JSON (gateway com WEBHOOK_FORMAT=form): sem corpo cru não há HMAC para conferir.
      const t = validateWebhook({ rawBody: '', headers: req.headers, query: req.query, token: c.webhookToken });
      if (!t.ok) return res.status(t.status).json({ ok: false, error: t.reason });
      getWuzapiProvider()?.noteWebhookError('A WuzAPI está enviando o webhook fora do formato JSON. Configure WEBHOOK_FORMAT=json no gateway e reinicie.');
      return res.status(415).json({ ok: false, error: 'Webhook não JSON: configure WEBHOOK_FORMAT=json no gateway.' });
    }
    if (!c.hmacSecret) return res.status(503).json({ ok: false, error: 'Webhook sem segredo HMAC configurado: recusado.' });
    const v = validateWebhook({ rawBody: req.rawBody, headers: req.headers, query: req.query, token: c.webhookToken, hmacSecret: c.hmacSecret });
    if (!v.ok) return res.status(v.status).json({ ok: false, error: v.reason });
    res.status(200).json({ ok: true });
    getWuzapiProvider()?.noteWebhookError(null);
    setImmediate(() => {
      processWuzapiEvent(parseWebhook(req.body), deps).catch((err) => console.error('[wuzapi] erro ao processar webhook:', err?.message || err));
    });
  });
}
