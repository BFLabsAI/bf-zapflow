// Endereço de resposta de cada contato no WhatsApp, quando ele não é o "<telefone>@s.whatsapp.net" óbvio:
//  - conversa @lid sem o número real: o contato fica com os dígitos do LID e a resposta vai para o JID @lid;
//  - conta BR cujo JID real não tem o 9º dígito: responde no JID real;
//  - o LID de um contato com telefone, para achar quem é o chat @lid de uma mensagem enviada pelo celular.
import { db } from './db.mjs';
import { normalizePhone } from './phone.mjs';

/** Cria a tabela e traz o que havia na antiga `wa_jids` (do transporte removido). Idempotente. */
export function migrateJidTable(database = db) {
  database.exec('CREATE TABLE IF NOT EXISTS whatsapp_jids (phone TEXT PRIMARY KEY, jid TEXT NOT NULL, lid TEXT, updated_at TEXT NOT NULL)');
  database.exec('CREATE INDEX IF NOT EXISTS idx_whatsapp_jids_lid ON whatsapp_jids(lid)');
  const old = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wa_jids'").get();
  if (!old) return { migrated: 0 };
  database.exec('BEGIN');
  try {
    const res = database
      .prepare("INSERT OR IGNORE INTO whatsapp_jids (phone, jid, lid, updated_at) SELECT phone, jid, CASE WHEN jid LIKE '%@lid' THEN jid END, updated_at FROM wa_jids")
      .run();
    database.exec('DROP TABLE wa_jids');
    database.exec('COMMIT');
    return { migrated: Number(res.changes) };
  } catch (err) {
    try {
      database.exec('ROLLBACK');
    } catch {}
    throw err;
  }
}
migrateJidTable();

// Chave única do contato: telefone normalizado (com o 9º dígito BR) ou, sem telefone, os dígitos do LID.
const digits = (v) => normalizePhone(v) || String(v ?? '').replace(/\D/g, '');

/** Guarda para onde responder `phone` (jid) e, se conhecido, o LID dele. Valor vazio não apaga o que já existe. */
export function rememberJid(phone, jid, lid = null) {
  const p = digits(phone);
  if (!p || !jid) return;
  db.prepare(
    'INSERT INTO whatsapp_jids (phone, jid, lid, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(phone) DO UPDATE SET jid = excluded.jid, lid = COALESCE(excluded.lid, lid), updated_at = excluded.updated_at'
  ).run(p, jid, lid, new Date().toISOString());
}

/** Destino do envio: o JID guardado ou só os dígitos (a WuzAPI aceita telefone puro). */
export function destinationFor(phone) {
  const p = digits(phone);
  return db.prepare('SELECT jid FROM whatsapp_jids WHERE phone = ?').get(p)?.jid || p;
}

/** Telefone do contato dono deste LID (mensagem enviada pelo celular numa conversa @lid). */
export function phoneForLid(lid) {
  return db.prepare('SELECT phone FROM whatsapp_jids WHERE lid = ? OR jid = ? LIMIT 1').get(lid, lid)?.phone || null;
}
