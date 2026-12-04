// Fachada da WuzAPI para o dispatcher: mesmas formas de retorno do que o dispatcher já usa
// (sendText/sendAudio -> {sent, provider, official, messageId?, reason?}; status -> {status, qrDataUrl, connectedUser, lastError}).
import fs from 'node:fs';
import { createWuzapiClient } from './client.mjs';
import { mp3ToOggOpus, isOgg } from './audio.mjs';

export { parseWebhook, validateWebhook } from './webhook.mjs';
export { downloadMedia, MediaTooLargeError } from './media.mjs';
export { WuzapiError } from './client.mjs';

const TYPING_MS_PER_CHAR = 35;
const TYPING_MAX_MS = 4000;
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Dígitos para número; JID (com @) passa como está, preservando @lid. Vazio -> ''. */
export function toDestination(phoneOrJid) {
  const raw = String(phoneOrJid || '').trim();
  return raw.includes('@') ? raw : raw.replace(/\D/g, '');
}

/**
 * @param {{ baseUrl: string, token: string, timeoutMs?: number, fetch?: typeof fetch, sleep?: (ms:number)=>Promise<void>, convertAudio?: (b:Buffer)=>Promise<Buffer> }} cfg
 */
export function createWuzapiProvider(cfg) {
  const client = createWuzapiClient(cfg);
  const sleep = cfg.sleep || defaultSleep;
  const convertAudio = cfg.convertAudio || mp3ToOggOpus;
  let lastError = null;
  let webhookError = null;
  let cached = { status: 'disconnected', qrDataUrl: null, connectedUser: null, lastError: null };

  const fail = (err) => {
    lastError = err?.message || String(err);
    return { sent: false, provider: 'wuzapi', official: false, reason: lastError };
  };
  const ok = (r) => ({ sent: true, provider: 'wuzapi', official: false, messageId: r.id || null });

  /** Presença é cosmética: falha nela nunca impede o envio. */
  async function presence(dest, state, media) {
    try {
      await client.sendPresence(dest, state, media);
    } catch {}
  }

  return {
    client,

    /**
     * typing=false desliga presença e espera (nenhuma chamada extra). A integração com o dispatcher usa
     * typing:false, porque o sendHumanized dele já cuida de "digitando..." e do intervalo.
     * @param {{typing?: boolean, id?: string}} [opts]
     */
    async sendText(phoneOrJid, text, { typing = true, id } = {}) {
      const dest = toDestination(phoneOrJid);
      if (!dest || !text) return { sent: false, provider: 'wuzapi', official: false, reason: 'Telefone ou mensagem vazios.' };
      try {
        if (typing) {
          await presence(dest, 'composing');
          await sleep(Math.min(TYPING_MAX_MS, 500 + String(text).length * TYPING_MS_PER_CHAR));
          await presence(dest, 'paused');
        }
        return ok(await client.sendText(dest, String(text), { id }));
      } catch (err) {
        return fail(err);
      }
    },

    /** @param {Buffer|string} audio Buffer ou caminho do arquivo (mp3 do TTS ou ogg); mp3 vira ogg/opus. typing=false: sem "gravando áudio...". */
    async sendAudio(phoneOrJid, audio, { typing = true, id } = {}) {
      const dest = toDestination(phoneOrJid);
      if (!dest || !audio) return { sent: false, provider: 'wuzapi', official: false, reason: 'Telefone ou áudio vazios.' };
      try {
        let buf = Buffer.isBuffer(audio) ? audio : fs.readFileSync(audio);
        if (!isOgg(buf)) buf = await convertAudio(buf);
        if (typing) {
          await presence(dest, 'composing', 'audio');
          await sleep(1000);
          await presence(dest, 'paused', 'audio');
        }
        return ok(await client.sendAudio(dest, `data:audio/ogg;base64,${buf.toString('base64')}`, { ptt: true, mimetype: 'audio/ogg; codecs=opus', id }));
      } catch (err) {
        return fail(err);
      }
    },

    /** Último status conhecido, sem rede (para rotas síncronas). */
    getCachedStatus: () => (webhookError ? { ...cached, lastError: webhookError } : cached),

    /** Problema no webhook recebido (ex.: gateway em formato não JSON); null limpa. Aparece no status até ser corrigido. */
    noteWebhookError(message) {
      webhookError = message || null;
    },

    /** Reaplica webhook e segredo HMAC no gateway sem iniciar nem derrubar a sessão (config salva depois do pareamento). */
    async registerWebhook({ webhookUrl, hmacSecret, events }) {
      await client.setWebhook(webhookUrl, events);
      await client.setHmac(hmacSecret);
    },

    /** Evento de status do webhook (connected|disconnected|logged_out|qr): atualiza o cache sem ir ao gateway. */
    noteStatus(state) {
      if (state === 'connected') cached = { ...cached, status: 'connected', qrDataUrl: null, connectedUser: cached.connectedUser || { id: '', name: 'WhatsApp Conectado' }, lastError: null };
      else if (state === 'qr') cached = { ...cached, status: cached.status === 'qr' ? 'qr' : 'connecting' };
      else if (state === 'disconnected' || state === 'logged_out') {
        cached = { status: 'disconnected', qrDataUrl: null, connectedUser: null, lastError: state === 'logged_out' ? 'Sessão desconectada no celular. Gere um novo QR Code.' : cached.lastError };
      }
      return cached;
    },

    /** Consulta o gateway e devolve no formato de getWhatsAppStatusUnified. */
    async getStatus() {
      try {
        const s = await client.status();
        if (s.connected && s.loggedIn) {
          cached = { status: 'connected', qrDataUrl: null, connectedUser: { id: s.jid, name: 'WhatsApp Conectado' }, lastError: null };
        } else if (s.connected) {
          let qrDataUrl = null;
          try {
            qrDataUrl = (await client.qr()).qrDataUrl;
          } catch {}
          cached = { status: qrDataUrl ? 'qr' : 'connecting', qrDataUrl, connectedUser: null, lastError };
        } else {
          cached = { status: 'disconnected', qrDataUrl: null, connectedUser: null, lastError };
        }
      } catch (err) {
        lastError = err.message;
        cached = { status: 'disconnected', qrDataUrl: null, connectedUser: null, lastError };
      }
      return this.getCachedStatus();
    },

    /** Inicia a sessão (idempotente) e, se `webhookUrl` vier, registra webhook e segredo HMAC. */
    async connect({ webhookUrl, hmacSecret, events } = {}) {
      let error = null;
      try {
        if (webhookUrl) await client.setWebhook(webhookUrl, events);
        if (hmacSecret) await client.setHmac(hmacSecret);
        await client.connect(events ? { subscribe: events } : {});
        lastError = null;
      } catch (err) {
        lastError = error = err.message;
      }
      // O QR só aparece alguns instantes depois do connect: espera um pouco por ele (ou pela conexão).
      let st = await this.getStatus();
      for (let i = 0; !error && st.status === 'connecting' && i < 6; i++) {
        await sleep(700);
        st = await this.getStatus();
      }
      return { ...st, ok: !error, error };
    },

    /** logout=true desvincula o aparelho (exige novo QR); false só derruba a conexão. */
    async disconnect({ logout = false } = {}) {
      let error = null;
      try {
        if (logout) {
          // O gateway só desvincula com a sessão ligada: se estiver desconectada, liga antes (sem QR, o aparelho segue vinculado).
          let s = await client.status().catch(() => ({}));
          if (!s.connected) {
            await client.connect({}).catch(() => {});
            for (let i = 0; i < 10 && !s.connected; i++) {
              await sleep(700);
              s = await client.status().catch(() => ({}));
            }
          }
          if (s.connected && !s.loggedIn) {
            // Ainda não pareado (esperando QR): não há aparelho para desvincular, só desliga.
            await client.disconnect().catch(() => {});
          } else {
            await client.logout();
          }
        } else {
          await client.disconnect();
        }
        lastError = null;
      } catch (err) {
        lastError = error = err.message;
      }
      return { ...(await this.getStatus()), ok: !error, error };
    },
  };
}
