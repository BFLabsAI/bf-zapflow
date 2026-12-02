// Entrada única de mensagens do WhatsApp (Baileys/QR e API oficial/webhook).
// Salva o contato e a mensagem, roda a resposta automática por regras
// (palavra-chave, boas-vindas, fora do horário) e, se nada bater, a IA.
import { db, getSetting, setSetting, uid } from './db.mjs';
import { processIncomingMessage } from './ai.mjs';

const FUSO = 'America/Sao_Paulo';

// Busca rápida pelo id da mensagem no WhatsApp, para ignorar reentregas.
db.exec("CREATE INDEX IF NOT EXISTS idx_messages_wa_id ON messages (json_extract(meta_json, '$.waId'))");

export const AUTO_REPLY_DEFAULTS = {
  enabled: true,
  aiFallback: true,
  cooldownMin: 60,
  welcome: {
    enabled: true,
    text: 'Oi, {nome}! 👋 Recebemos sua mensagem e já vamos te atender. Enquanto isso, me conta: como posso te ajudar?',
  },
  away: {
    enabled: false,
    start: '08:00',
    end: '18:00',
    days: [1, 2, 3, 4, 5],
    text: 'Oi, {nome}! Nosso horário é de seg a sex, 08h às 18h. Deixa sua mensagem que respondemos assim que abrir. 🙏',
  },
  keywords: [
    { id: 'kw_preco', words: 'preço, valor, quanto custa', reply: 'Oi, {nome}! Já te passo os valores. Qual produto/serviço você quer saber?', enabled: true },
  ],
};

export function getAutoReplyConfig() {
  const cur = getSetting('auto_reply_rules', {}) || {};
  return {
    ...AUTO_REPLY_DEFAULTS,
    ...cur,
    welcome: { ...AUTO_REPLY_DEFAULTS.welcome, ...(cur.welcome || {}) },
    away: { ...AUTO_REPLY_DEFAULTS.away, ...(cur.away || {}) },
    keywords: Array.isArray(cur.keywords) ? cur.keywords : AUTO_REPLY_DEFAULTS.keywords,
  };
}

export function saveAutoReplyConfig(input = {}) {
  const base = getAutoReplyConfig();
  const next = {
    enabled: input.enabled ?? base.enabled,
    aiFallback: input.aiFallback ?? base.aiFallback,
    cooldownMin: Math.max(0, Number(input.cooldownMin ?? base.cooldownMin) || 0),
    welcome: { ...base.welcome, ...(input.welcome || {}) },
    away: { ...base.away, ...(input.away || {}) },
    keywords: (Array.isArray(input.keywords) ? input.keywords : base.keywords)
      .map((k) => ({
        id: k.id || uid('kw'),
        words: String(k.words || '').trim(),
        reply: String(k.reply || '').trim(),
        enabled: k.enabled !== false,
      }))
      .filter((k) => k.words && k.reply),
  };
  setSetting('auto_reply_rules', next);
  return next;
}

const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

function nowParts() {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: FUSO, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const p = Object.fromEntries(f.formatToParts(new Date()).map((x) => [x.type, x.value]));
  const dias = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { day: dias[p.weekday], minutes: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}

const toMin = (hhmm) => {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};

export function isOutsideHours(away) {
  const { day, minutes } = nowParts();
  if (!away.days?.includes(day)) return true;
  const ini = toMin(away.start);
  const fim = toMin(away.end);
  return ini <= fim ? minutes < ini || minutes >= fim : minutes < ini && minutes >= fim;
}

/** Decide qual regra responde. Retorna { kind, text } ou null. */
export function pickRuleReply({ text, name, isNew, lastAutoAt }) {
  const cfg = getAutoReplyConfig();
  if (!cfg.enabled) return null;
  const primeiro = String(name || '').split(' ')[0] || '';
  const fill = (t) => String(t).replaceAll('{nome}', primeiro).trim();
  const t = norm(text);

  for (const k of cfg.keywords) {
    if (k.enabled === false) continue;
    const words = k.words.split(',').map(norm).map((w) => w.trim()).filter(Boolean);
    if (words.some((w) => t.includes(w))) return { kind: 'palavra-chave', text: fill(k.reply) };
  }

  const emCooldown = lastAutoAt && Date.now() - lastAutoAt < cfg.cooldownMin * 60_000;
  if (cfg.away.enabled && isOutsideHours(cfg.away) && !emCooldown) return { kind: 'fora-do-horario', text: fill(cfg.away.text) };
  if (cfg.welcome.enabled && isNew) return { kind: 'boas-vindas', text: fill(cfg.welcome.text) };
  return null;
}

const lastAuto = new Map(); // contactId -> timestamp da última automática de horário

// Envia sem derrubar o fluxo, mas devolve o resultado (o erro não some).
async function sendSafely(send, text) {
  try {
    return (await send(text)) || {};
  } catch (err) {
    console.error('[inbound] falha ao enviar resposta:', err?.message || err);
    return { sent: false, reason: err?.message || 'Erro ao enviar.' };
  }
}

// Grava na mensagem se ela saiu pelo WhatsApp: a conversa mostra "não enviada" em vez de ✓.
function recordSendResult(messageId, result) {
  if (!messageId) return;
  const sent = Boolean(result.sent ?? result.sentViaWhatsApp);
  db.prepare("UPDATE messages SET meta_json = json_set(meta_json, '$.sent', json(?), '$.reason', ?) WHERE id = ?").run(
    sent ? 'true' : 'false',
    sent ? null : result.reason || 'Não enviada pelo WhatsApp.',
    messageId
  );
}

/**
 * @param {{ phone: string, name?: string, text: string, waId?: string, send: (text: string) => Promise<any> }} input
 */
export async function handleInboundMessage({ phone, name, text, waId, send }) {
  const clean = String(phone || '').replace(/\D/g, '');
  const body = String(text || '').trim();
  if (!clean || !body) return null;
  // A Meta reenvia o webhook quando não recebe 200 a tempo, e o Baileys pode reentregar
  // mensagens ao reconectar: a mesma mensagem não pode ser salva nem respondida duas vezes.
  if (waId && db.prepare("SELECT 1 FROM messages WHERE json_extract(meta_json, '$.waId') = ? LIMIT 1").get(waId)) {
    return { duplicate: true };
  }
  const now = new Date().toISOString();

  let contact = db.prepare('SELECT * FROM contacts WHERE phone = ?').get(clean);
  const isNew = !contact;
  if (!contact) {
    const cid = uid('cnt');
    db.prepare(
      "INSERT INTO contacts (id, name, phone, stage, niche, deal_value, dossier_json, last_message_at, created_at) VALUES (?, ?, ?, 'novo', 'geral', 0, '{}', ?, ?)"
    ).run(cid, name || `Lead ${clean.slice(-4)}`, clean, now, now);
    contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(cid);
  } else {
    db.prepare('UPDATE contacts SET last_message_at = ? WHERE id = ?').run(now, contact.id);
  }

  db.prepare(
    "INSERT INTO messages (id, contact_id, sender, agent_name, body, meta_json, created_at) VALUES (?, ?, 'client', NULL, ?, ?, ?)"
  ).run(uid('msg'), contact.id, body, JSON.stringify(waId ? { waId } : {}), now);

  const rule = pickRuleReply({ text: body, name: contact.name, isNew, lastAutoAt: lastAuto.get(contact.id) });
  if (rule) {
    if (rule.kind === 'fora-do-horario') lastAuto.set(contact.id, Date.now());
    const ruleMsgId = uid('msg');
    db.prepare(
      "INSERT INTO messages (id, contact_id, sender, agent_name, body, meta_json, created_at) VALUES (?, ?, 'ai', 'Resposta automática', ?, ?, ?)"
    ).run(ruleMsgId, contact.id, rule.text, JSON.stringify({ automatica: true, regra: rule.kind }), new Date().toISOString());
    recordSendResult(ruleMsgId, await sendSafely(send, rule.text));
    // Boas-vindas não bloqueia a IA; palavra-chave e fora do horário sim.
    if (rule.kind !== 'boas-vindas') return { contactId: contact.id, rule };
  }

  const cfg = getAutoReplyConfig();
  const aiCfg = getSetting('ai_config', {});
  if (cfg.aiFallback && aiCfg.autoReply !== false) {
    const reply = await processIncomingMessage(contact.id, body); // já salva a mensagem da IA
    if (reply?.replyText) recordSendResult(reply.messageId, await sendSafely(send, reply.replyText));
    return { contactId: contact.id, rule, ai: Boolean(reply?.replyText) };
  }
  return { contactId: contact.id, rule };
}
