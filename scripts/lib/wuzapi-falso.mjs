// Gateway WuzAPI falso para os testes: mesmas rotas e envelope {code, success, data} do gateway real,
// guarda o que recebe e deixa o teste escolher o estado da sessão. Nenhuma chamada sai da máquina.
import http from 'node:http';
import crypto from 'node:crypto';

export const TOKEN_FALSO = 'tok-wuzapi-de-teste';
export const HMAC_FALSO = 'h'.repeat(40);

export async function startFakeWuzapi() {
  const requests = [];
  // check: telefone consultado -> JID (ausente = fora do WhatsApp); por padrão todo número está no WhatsApp com o próprio JID.
  const state = { connected: false, loggedIn: false, webhook: '', hmac: '', check: null };
  let n = 0;
  const envelope = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {}
      requests.push({ method: req.method, path: req.url, token: req.headers.token, body });
      const ok = (data) => envelope(res, 200, { code: 200, success: true, data });
      if (req.headers.token !== TOKEN_FALSO) return envelope(res, 401, { code: 401, success: false, error: 'no session' });
      const route = `${req.method} ${req.url}`;
      if (route === 'POST /session/connect') {
        if (state.connected) return envelope(res, 409, { code: 409, success: false, error: 'already connected' });
        state.connected = true;
        return ok({ details: 'Connected' });
      }
      if (route === 'GET /session/status') {
        return ok({ connected: state.connected, loggedIn: state.loggedIn, jid: state.loggedIn ? '5566999990000:7@s.whatsapp.net' : '', webhook: state.webhook, hmac_configured: Boolean(state.hmac) });
      }
      if (route === 'GET /session/qr') {
        if (!state.connected || state.loggedIn) return envelope(res, 500, { code: 500, success: false, error: 'not connected' });
        return ok({ QRCode: 'data:image/png;base64,QRFALSO', passkeyPending: false });
      }
      if (route === 'POST /webhook') {
        state.webhook = body?.webhookurl || '';
        return ok({ webhook: state.webhook, events: body?.events });
      }
      if (route === 'POST /session/hmac/config') {
        state.hmac = body?.hmac_key || '';
        return ok({ Details: 'ok' });
      }
      // Como o gateway real: desconectar mantém o pareamento; logout só com a sessão ligada e apaga o pareamento.
      if (route === 'POST /session/disconnect') {
        state.connected = false;
        return ok({ Details: 'ok' });
      }
      if (route === 'POST /session/logout') {
        if (!state.connected) return envelope(res, 500, { code: 500, success: false, error: 'no session' });
        state.connected = false;
        state.loggedIn = false;
        return ok({ Details: 'ok' });
      }
      if (route === 'POST /user/check') {
        const users = (body?.Phone || []).map((q) => {
          const jid = state.check ? state.check[q] : `${q}@s.whatsapp.net`;
          return { Query: q, IsInWhatsapp: Boolean(jid), JID: jid || '', VerifiedName: '' };
        });
        return ok(JSON.stringify({ Users: users })); // o gateway real devolve o JSON como texto
      }
      if (route === 'POST /chat/presence') return ok({ Details: 'ok' });
      if (route === 'POST /chat/send/text' || route === 'POST /chat/send/audio') {
        n += 1;
        return ok({ Details: 'Sent', Id: `WZ${n}`, Timestamp: 1760000000 + n });
      }
      return envelope(res, 404, { code: 404, success: false, error: 'rota' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    requests,
    state,
    sends: (kind) => requests.filter((r) => r.path === `/chat/send/${kind}`),
    /** Pareamento concluído no celular. */
    pair() {
      state.connected = true;
      state.loggedIn = true;
    },
    /** Token do webhook que o ZapFlow cadastrou (vem na URL registrada). */
    webhookToken: () => new URL(state.webhook).searchParams.get('token'),
    stop: () => server.close(),
  };
}

/** Cadastra e ativa a WuzAPI falsa no servidor de teste. */
export function ativarWuzapiFalsa(api, gw, { webhookBaseUrl = 'http://zapflow:4180' } = {}) {
  return api('/api/system/connections/whatsapp/wuzapi', {
    method: 'POST',
    body: { fields: { baseUrl: gw.url, token: TOKEN_FALSO, hmacSecret: HMAC_FALSO, webhookBaseUrl }, activate: true },
  });
}

/** Corpo do webhook no formato do gateway real (JSON achatado em Info). */
export function eventoMensagem({ id, chat, fromMe = false, text, name = 'Cliente', senderAlt, media }) {
  return {
    type: 'Message',
    instanceName: 'zapflow',
    userID: 'u1',
    event: {
      Info: { Chat: chat, IsFromMe: fromMe, IsGroup: false, ID: id, PushName: name, Timestamp: '2026-12-04T10:00:00Z', ...(senderAlt ? { SenderAlt: senderAlt } : {}) },
      Message: media?.part ? { [media.part]: { mimetype: media.mimeType, caption: media.caption || '' } } : { conversation: text },
    },
    ...(media ? { base64: media.base64, mimeType: media.mimeType } : {}),
  };
}

/** POST do webhook assinado como o gateway faz: token na URL, HMAC hex do corpo no header. */
export async function postarWebhook(base, token, body, { hmac = HMAC_FALSO } = {}) {
  const raw = JSON.stringify(body);
  const headers = { 'Content-Type': 'application/json' };
  if (hmac) headers['x-hmac-signature'] = crypto.createHmac('sha256', hmac).update(raw).digest('hex');
  const query = token === null ? '' : `?token=${encodeURIComponent(token)}`;
  return fetch(`${base}/api/whatsapp/webhook/wuzapi${query}`, { method: 'POST', headers, body: raw });
}
