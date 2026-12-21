// Cliente HTTP fino da WuzAPI (fork BF Labs do whatsmeow). Sem estado e sem dependências:
// o `fetch` é injetável para teste. O token da instância só vai no header `token`
// e nunca aparece em mensagem de erro nem em log.

export class WuzapiError extends Error {
  /** @param {string} message @param {{status?: number, endpoint?: string, kind?: 'http'|'network'|'timeout'|'invalid'}} [info] */
  constructor(message, { status = 0, endpoint = '', kind = 'http' } = {}) {
    super(message);
    this.name = 'WuzapiError';
    this.status = status;
    this.endpoint = endpoint;
    this.kind = kind;
  }
}

const DEFAULT_EVENTS = ['Message', 'Connected', 'Disconnected', 'LoggedOut', 'ReadReceipt'];

/**
 * @param {{ baseUrl: string, token: string, timeoutMs?: number, fetch?: typeof fetch }} cfg
 * Em produção `baseUrl` é a rede interna do docker (http://wuzapi:8080).
 */
export function createWuzapiClient({ baseUrl, token, timeoutMs = 15_000, fetch: fetchImpl = globalThis.fetch } = {}) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new WuzapiError('WuzAPI: URL base não configurada.', { kind: 'invalid' });
  if (!token) throw new WuzapiError('WuzAPI: token da instância não configurado.', { kind: 'invalid' });

  async function request(method, endpoint, body, { timeout = timeoutMs } = {}) {
    let res;
    try {
      res = await fetchImpl(`${base}${endpoint}`, {
        method,
        headers: { token, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      const msg = timedOut ? `WuzAPI não respondeu em ${Math.round(timeout / 1000)}s (${endpoint}).` : `WuzAPI inacessível (${endpoint}): ${err?.cause?.code || err?.message || 'erro de rede'}`;
      throw new WuzapiError(msg, { endpoint, kind: timedOut ? 'timeout' : 'network' });
    }
    const text = await res.text().catch(() => '');
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    // Envelope do gateway: {code, success, data} ou {code, success:false, error}.
    if (!res.ok || json?.success === false) {
      const detail = json?.error || (typeof json?.data === 'string' ? json.data : '') || `HTTP ${res.status}`;
      throw new WuzapiError(`WuzAPI ${endpoint}: ${detail}`, { status: res.status, endpoint });
    }
    return json && 'data' in json ? json.data : json;
  }

  const post = (endpoint, body = {}, opts) => request('POST', endpoint, body, opts);

  return {
    request,
    /** Inicia a sessão. 409 "already connected" não é erro para quem só quer garantir a conexão. */
    async connect({ subscribe = DEFAULT_EVENTS } = {}) {
      try {
        return await post('/session/connect', { Subscribe: subscribe, Immediate: true });
      } catch (err) {
        if (err instanceof WuzapiError && err.status === 409) return { alreadyConnected: true };
        throw err;
      }
    },
    /** QR como data URL. O gateway responde 500 ("not connected"/"already logged in") fora do estado de pareamento. */
    async qr() {
      const data = await request('GET', '/session/qr');
      return { qrDataUrl: data?.QRCode || null, passkeyPending: Boolean(data?.passkeyPending) };
    },
    /** {connected, loggedIn, jid, name, webhook, events, hmacConfigured} */
    async status() {
      const d = (await request('GET', '/session/status')) || {};
      return { connected: Boolean(d.connected), loggedIn: Boolean(d.loggedIn), jid: d.jid || '', name: d.name || '', webhook: d.webhook || '', events: d.events || '', hmacConfigured: Boolean(d.hmac_configured) };
    },
    disconnect: () => post('/session/disconnect'),
    logout: () => post('/session/logout'),
    /** @returns {Promise<{id: string, timestamp: number}>} */
    async sendText(phone, body, { id } = {}) {
      const d = await post('/chat/send/text', { Phone: phone, Body: body, ...(id ? { Id: id } : {}) });
      return { id: d?.Id || id || '', timestamp: Number(d?.Timestamp) || 0 };
    },
    /** @param {string} audio data URL "data:audio/ogg;base64,..." */
    async sendAudio(phone, audio, { ptt = true, mimetype, id } = {}) {
      const payload = { Phone: phone, Audio: audio, PTT: ptt, ...(mimetype ? { MimeType: mimetype } : {}), ...(id ? { Id: id } : {}) };
      const d = await post('/chat/send/audio', payload, { timeout: Math.max(timeoutMs, 60_000) });
      return { id: d?.Id || id || '', timestamp: Number(d?.Timestamp) || 0 };
    },
    /** state: 'composing' | 'paused'; media: 'audio' para "gravando áudio...". */
    sendPresence(phone, state = 'composing', media = '') {
      return post('/chat/presence', { Phone: phone, State: state, ...(media ? { Media: media } : {}) });
    },
    /** Cadastra a URL do webhook e os eventos assinados (nomes de supportedEventTypes do gateway). */
    setWebhook(url, events = DEFAULT_EVENTS) {
      return post('/webhook', { webhookurl: url, events });
    },
    /**
     * Quais destes números estão no WhatsApp e com qual JID (POST /user/check; o gateway devolve o JSON como texto).
     * @returns {Promise<{query: string, isIn: boolean, jid: string}[]>}
     */
    async checkUser(phones) {
      let d = await post('/user/check', { Phone: phones });
      if (typeof d === 'string') {
        try {
          d = JSON.parse(d);
        } catch {
          d = null;
        }
      }
      return (d?.Users || []).map((u) => ({ query: String(u.Query || ''), isIn: Boolean(u.IsInWhatsapp), jid: String(u.JID || '') }));
    },
    /** O gateway exige segredo com pelo menos 32 caracteres. */
    setHmac(secret) {
      if (String(secret || '').length < 32) throw new WuzapiError('WuzAPI: o segredo HMAC precisa ter pelo menos 32 caracteres.', { kind: 'invalid' });
      return post('/session/hmac/config', { hmac_key: secret });
    },
  };
}
