import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import makeWASocket, { DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion } from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { handleInboundMessage } from './inbound.mjs';
import { db } from './db.mjs';

// Conversa @lid sem o número real (senderPn): o contato fica com os dígitos do LID e a resposta
// tem que ir para o JID @lid, não para "<dígitos>@s.whatsapp.net" (que é outro número ou nenhum).
db.exec('CREATE TABLE IF NOT EXISTS wa_jids (phone TEXT PRIMARY KEY, jid TEXT NOT NULL, updated_at TEXT NOT NULL)');

export function rememberJid(phone, jid) {
  db.prepare('INSERT INTO wa_jids (phone, jid, updated_at) VALUES (?, ?, ?) ON CONFLICT(phone) DO UPDATE SET jid = excluded.jid, updated_at = excluded.updated_at').run(
    phone,
    jid,
    new Date().toISOString()
  );
}

export function jidForPhone(phone) {
  const clean = String(phone || '').replace(/\D/g, '');
  return db.prepare('SELECT jid FROM wa_jids WHERE phone = ?').get(clean)?.jid || `${clean}@s.whatsapp.net`;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUTH_DIR = path.resolve(__dirname, '..', 'data', 'baileys-auth');

let sock = null;
let status = 'disconnected'; // 'disconnected' | 'connecting' | 'qr' | 'connected'
let qrDataUrl = null;
let connectedUser = null;
let lastError = null;
let reconnectTries = 0;
let manualStop = false;

export function getWhatsAppStatus() {
  return {
    status,
    qrDataUrl,
    connectedUser,
    lastError,
  };
}

export async function connectWhatsApp() {
  if (status === 'connecting' || status === 'connected') {
    return getWhatsAppStatus();
  }
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  manualStop = false;
  status = 'connecting';
  qrDataUrl = null;
  lastError = null;

  try {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    let version;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
    } catch {
      version = undefined;
    }

    sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      logger: pino({ level: 'silent' }),
      browser: ['ZapFlow OS', 'Chrome', '1.0.0'],
      syncFullHistory: false,
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        status = 'qr';
        try {
          qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 1 });
        } catch (err) {
          lastError = err.message;
        }
      }
      if (connection === 'open') {
        status = 'connected';
        reconnectTries = 0;
        qrDataUrl = null;
        lastError = null;
        connectedUser = {
          id: sock?.user?.id || '',
          name: sock?.user?.name || 'WhatsApp Conectado',
        };
      }
      if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = code !== DisconnectReason.loggedOut;
        status = 'disconnected';
        qrDataUrl = null;
        connectedUser = null;
        sock = null;
        if (code === DisconnectReason.loggedOut) {
          lastError = 'Sessão desconectada no celular. Clique em Conectar para gerar novo QR.';
        } else if (shouldReconnect && !manualStop) {
          // 515 (restartRequired) é normal logo depois de ler o QR: reconecta sozinho.
          lastError = code === DisconnectReason.restartRequired ? null : `Conexão interrompida (código ${code || 'desconhecido'}). Reconectando…`;
          reconnectTries += 1;
          const wait = Math.min(30_000, 1000 * 2 ** Math.min(reconnectTries, 5));
          setTimeout(() => connectWhatsApp().catch(() => {}), code === DisconnectReason.restartRequired ? 500 : wait);
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const m of messages) {
        if (!m.message || m.key.fromMe) continue;
        const remoteJid = m.key.remoteJid || '';
        if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast') continue;

        const body =
          m.message.conversation ||
          m.message.extendedTextMessage?.text ||
          m.message.imageMessage?.caption ||
          '';
        if (!body.trim()) continue;

        // Contas novas chegam como @lid: o número real vem em senderPn.
        const pnJid = remoteJid.endsWith('@lid') ? m.key.senderPn || remoteJid : remoteJid;
        const phone = pnJid.replace(/[:@].+$/, '');
        if (pnJid.endsWith('@lid')) rememberJid(phone, remoteJid);
        try {
          await handleInboundMessage({
            phone,
            name: m.pushName,
            text: body,
            waId: m.key.id,
            send: async (text) => {
              if (!sock || status !== 'connected') return { sent: false, reason: 'WhatsApp não conectado (salvo na inbox local).' };
              await sock.sendMessage(remoteJid, { text });
              return { sent: true };
            },
          });
        } catch (err) {
          console.error('[baileys] erro ao processar mensagem:', err?.message || err);
        }
      }
    });
  } catch (err) {
    status = 'disconnected';
    lastError = err.message;
  }

  return getWhatsAppStatus();
}

// Ao subir o servidor: se há sessão do QR salva, reconecta sem precisar clicar em "Conectar".
export function hasSavedSession() {
  return fs.existsSync(path.join(AUTH_DIR, 'creds.json'));
}

export async function resumeSavedSession() {
  if (!hasSavedSession()) return getWhatsAppStatus();
  return connectWhatsApp();
}

export async function disconnectWhatsApp(wipeSession = false) {
  manualStop = true;
  try {
    if (sock) {
      await sock.logout().catch(() => {});
      sock.end(undefined);
    }
  } catch {}
  sock = null;
  status = 'disconnected';
  qrDataUrl = null;
  connectedUser = null;
  if (wipeSession && fs.existsSync(AUTH_DIR)) {
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  }
  return getWhatsAppStatus();
}

export async function sendWhatsAppText(phone, text) {
  const clean = String(phone || '').replace(/\D/g, '');
  if (!sock || status !== 'connected') {
    return { sentViaWhatsApp: false, reason: 'WhatsApp não conectado (salvo na inbox local).' };
  }
  try {
    await sock.sendMessage(jidForPhone(clean), { text });
    return { sentViaWhatsApp: true };
  } catch (err) {
    return { sentViaWhatsApp: false, reason: err.message };
  }
}

export async function sendWhatsAppAudio(phone, filePath) {
  const clean = String(phone || '').replace(/\D/g, '');
  if (!sock || status !== 'connected') {
    return { sentViaWhatsApp: false, reason: 'WhatsApp não conectado (áudio salvo na conversa local).' };
  }
  try {
    const buf = fs.readFileSync(filePath);
    await sock.sendMessage(jidForPhone(clean), {
      audio: buf,
      mimetype: 'audio/mpeg',
      ptt: true,
    });
    return { sentViaWhatsApp: true };
  } catch (err) {
    return { sentViaWhatsApp: false, reason: err.message };
  }
}
