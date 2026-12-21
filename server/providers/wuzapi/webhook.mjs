// Validação e parser puro do webhook da WuzAPI (WEBHOOK_FORMAT=json).
// Pontos que o código Go impõe (confirmados em /root/bf-wuzapi):
// - o corpo NÃO traz o token da instância (só type, event, userID, instanceName): o segredo
//   precisa ir na URL cadastrada (?token=) ou em header de um proxy;
// - x-hmac-signature é HEX puro (sem "sha256="), HMAC-SHA256 do corpo JSON exato enviado;
// - MessageSource é embutido em Info, então o JSON sai achatado (Info.Chat, Info.IsFromMe...).
import crypto from 'node:crypto';

const sha = (v) => crypto.createHash('sha256').update(String(v)).digest();

/** Comparação em tempo constante (compara os digests, então tamanhos diferentes não vazam). */
export function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha(a), sha(b));
}

/**
 * Falha fechado: sem `token` configurado o webhook é recusado (nunca aceita "porque não há segredo").
 * Com `hmacSecret`, a assinatura também é obrigatória.
 * @returns {{ok: true} | {ok: false, status: number, reason: string}}
 */
export function validateWebhook({ rawBody, headers = {}, query = {}, token, hmacSecret } = {}) {
  if (!token) return { ok: false, status: 503, reason: 'Webhook sem token configurado: recusado.' };
  const given = query.token || headers.token || headers['x-zapflow-token'] || '';
  if (!given || !safeEqual(given, token)) return { ok: false, status: 401, reason: 'Token do webhook inválido.' };
  if (hmacSecret) {
    const sig = String(headers['x-hmac-signature'] || '').trim().toLowerCase();
    if (!sig) return { ok: false, status: 401, reason: 'Assinatura x-hmac-signature ausente.' };
    const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ''));
    const expected = crypto.createHmac('sha256', hmacSecret).update(body).digest('hex');
    if (!safeEqual(sig, expected)) return { ok: false, status: 401, reason: 'Assinatura HMAC inválida.' };
  }
  return { ok: true };
}

const STATUS_EVENTS = { Connected: 'connected', Disconnected: 'disconnected', LoggedOut: 'logged_out', QR: 'qr', PairSuccess: 'connected', ConnectFailure: 'disconnected' };
const MEDIA_PARTS = [['audioMessage', 'audio'], ['imageMessage', 'image'], ['videoMessage', 'video'], ['documentMessage', 'document'], ['stickerMessage', 'sticker']];

const ignored = (reason) => ({ kind: 'ignored', reason });

/** "5566999@s.whatsapp.net", "5566999:12@s.whatsapp.net" ou "123@lid" -> {user, server}. */
function splitJid(jid) {
  const m = /^([^:@]+)(?::\d+)?@(.+)$/.exec(String(jid || ''));
  return m ? { user: m[1], server: m[2] } : { user: String(jid || '').replace(/\D/g, ''), server: '' };
}
const isPn = (j) => ['s.whatsapp.net', 'c.us'].includes(splitJid(j).server);

/** Desembrulha efêmera / visualização única / documento com legenda / edição. */
function unwrap(msg) {
  let m = msg || {};
  for (let i = 0; i < 4; i += 1) {
    const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m.documentWithCaptionMessage?.message || m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}

/**
 * Evento do gateway -> forma neutra.
 * @returns {{kind:'message', phone:string|null, lid:string|null, chatJid:string, fromMe:boolean, isGroup:false, waId:string, name:string, text:string, media:null|{type:string,url:string,base64:string,mimeType:string,fileName:string}, timestamp:number|null}
 *  | {kind:'status', state:string} | {kind:'ignored', reason:string}}
 */
export function parseWebhook(input) {
  let body = input;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return ignored('corpo não é JSON');
    }
  }
  // Formato form (WEBHOOK_FORMAT diferente de json): o evento vem como string em jsonData.
  if (body && typeof body.jsonData === 'string') {
    try {
      body = { ...JSON.parse(body.jsonData), instanceName: body.instanceName, userID: body.userID };
    } catch {
      return ignored('jsonData inválido');
    }
  }
  if (!body || typeof body !== 'object') return ignored('corpo vazio');

  const type = String(body.type || '');
  if (STATUS_EVENTS[type]) return { kind: 'status', state: STATUS_EVENTS[type] };
  if (type !== 'Message') return ignored(`evento ${type || 'sem tipo'} não tratado`);

  const ev = body.event || {};
  const info = ev.Info || {};
  const src = info.MessageSource || info; // achatado (real) ou aninhado
  const chatJid = String(src.Chat || '');
  if (!chatJid) return ignored('mensagem sem chat');
  const chat = splitJid(chatJid);
  if (src.IsGroup || ['g.us', 'broadcast', 'newsletter'].includes(chat.server)) return ignored('grupo, status ou canal');

  const fromMe = Boolean(src.IsFromMe);
  let phone = null;
  let lid = null;
  if (isPn(chatJid)) phone = chat.user.replace(/\D/g, '') || null;
  else if (chat.server === 'lid') {
    lid = `${chat.user}@lid`;
    // O gateway não resolve LID, mas o whatsmeow costuma trazer o número no campo alternativo.
    const alt = fromMe ? src.RecipientAlt : src.SenderAlt;
    if (isPn(alt)) phone = splitJid(alt).user.replace(/\D/g, '') || null;
  } else return ignored(`chat ${chat.server || 'desconhecido'} não suportado`);

  const msg = unwrap(ev.Message);
  let text = String(msg.conversation || msg.extendedTextMessage?.text || '');
  let media = null;
  for (const [key, mtype] of MEDIA_PARTS) {
    const part = msg[key];
    if (!part) continue;
    const s3 = body.s3 || {};
    media = {
      type: mtype,
      url: String(s3.url || ''),
      base64: typeof body.base64 === 'string' ? body.base64 : '',
      mimeType: String(s3.mimeType || body.mimeType || part.mimetype || ''),
      fileName: String(s3.fileName || body.fileName || part.fileName || ''),
    };
    if (!text) text = String(part.caption || '');
    break;
  }
  if (!text.trim() && !media) return ignored('mensagem sem texto nem mídia (reação, revogação, etc.)');

  const ts = Date.parse(info.Timestamp);
  return {
    kind: 'message',
    phone,
    lid,
    chatJid,
    fromMe,
    isGroup: false,
    waId: String(info.ID || ''),
    name: String(info.PushName || ''),
    text,
    media,
    timestamp: Number.isFinite(ts) ? ts : null,
  };
}
