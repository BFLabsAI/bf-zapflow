// WuzAPI como jeito de conectar um número de WhatsApp (QR Code pelo gateway da BF Labs).
//
// O protocolo em si (cliente HTTP, HMAC, parser do webhook, mídia, áudio) fica em providers/wuzapi/.
// Aqui fica a ligação com os números da unidade (wa-numeros.mjs):
// - cada número WuzAPI tem o próprio provider (URL + token da instância), em cache;
// - o webhook registrado na WuzAPI leva o número e o token dele (?n=&token=), então a mensagem
//   que chega vai para a unidade e o número certos; a assinatura HMAC é conferida sobre o corpo cru;
// - a entrada usa o mesmo caminho dos outros provedores (handleInboundMessage / recordOutgoingFromPhone).
//
// Este arquivo e wa-numeros.mjs se importam um ao outro: só usam as funções do outro dentro de
// funções (nunca ao carregar), por isso o ciclo é seguro.
import crypto from 'node:crypto';
import { db, comUnidade, naUnidade, unidadeAtualId } from './db.mjs';
import { createWuzapiProvider, parseWebhook, validateWebhook, downloadMedia, MediaTooLargeError } from './providers/wuzapi/index.mjs';
import { createSendQueue } from './wa-fila.mjs';
import { handleInboundMessage, recordOutgoingFromPhone } from './inbound.mjs';
import { mensagemDaMidia } from './midia-recebida.mjs';
import { transcribeAudio } from './transcribe.mjs';
import { configAberta, enviarTexto, gravarSegredoDoNumero, lerNumero, numeroDoWebhook, pastaDeMidia, rememberJid } from './wa-numeros.mjs';

export const WUZAPI_WEBHOOK_PATH = '/api/whatsapp/webhook/wuzapi';
export const WUZAPI_EVENTOS = ['Message', 'ReadReceipt', 'Connected', 'Disconnected', 'LoggedOut', 'QR'];
const URL_PADRAO = 'http://wuzapi:8080';
const FALTA_CONFIG = 'WuzAPI não configurada (informe o token da instância).';
const digitos = (v) => String(v ?? '').replace(/\D/g, '');
const chave = (unidadeId, numeroId) => `${unidadeId}:${numeroId}`;

db.exec('CREATE TABLE IF NOT EXISTS wa_lids (lid TEXT PRIMARY KEY, phone TEXT NOT NULL, updated_at TEXT NOT NULL)');

/** Configuração do número com os padrões da rede interna do Docker. */
export function configWuzapi(numero) {
  const c = configAberta(numero);
  return {
    baseUrl: (c.baseUrl || URL_PADRAO).replace(/\/+$/, ''),
    token: c.token || '',
    hmacSecret: c.hmacSecret || '',
    webhookBaseUrl: (c.webhookBaseUrl || `http://zapflow:${process.env.PORT || 4180}`).replace(/\/+$/, ''),
  };
}

// ─── Provider de cada número ────────────────────────────────────────────────
const provedores = new Map(); // `${unidade}:${numero}` → { assinatura, provider, verificadoEm }

/** Um provider por número: mudou a URL ou o token, ele é recriado. Sem token: null. */
export function provedorDoNumero(numero, unidadeId = unidadeAtualId()) {
  const c = configWuzapi(numero);
  if (!c.token) return null;
  const k = chave(unidadeId, numero.id);
  const assinatura = `${c.baseUrl}|${c.token}`;
  let e = provedores.get(k);
  if (!e || e.assinatura !== assinatura) {
    e = { assinatura, provider: createWuzapiProvider({ baseUrl: c.baseUrl, token: c.token }), verificadoEm: 0 };
    provedores.set(k, e);
  }
  return e;
}

const OFFLINE = { status: 'disconnected', qrDataUrl: null, connectedUser: null, lastError: FALTA_CONFIG };

/** Último estado conhecido, sem rede (a tela e o resto do sistema leem de forma síncrona). */
export function estadoEmCache(numero) {
  const e = provedorDoNumero(numero);
  return e ? e.provider.getCachedStatus() : OFFLINE;
}

/** Pergunta à WuzAPI (no máximo a cada `maxIdadeMs`) e guarda o telefone da conta conectada. */
export async function atualizarEstado(numero, { maxIdadeMs = 3000 } = {}) {
  const e = provedorDoNumero(numero);
  if (!e) return OFFLINE;
  if (Date.now() - e.verificadoEm >= maxIdadeMs) {
    e.verificadoEm = Date.now();
    await e.provider.getStatus();
  }
  const st = e.provider.getCachedStatus();
  guardarTelefone(numero.id, st);
  return st;
}

function guardarTelefone(numeroId, st) {
  const tel = digitos(String(st?.connectedUser?.id || '').split(/[:@]/)[0]);
  if (st?.status === 'connected' && tel) db.prepare('UPDATE wa_numeros SET telefone = ? WHERE id = ? AND COALESCE(telefone, \'\') <> ?').run(tel, numeroId, tel);
}

// ─── Registro do webhook, conexão e desconexão ──────────────────────────────
/** O segredo HMAC é obrigatório na WuzAPI: se o número não tem, nasce um (48 caracteres). */
function garantirHmac(numero) {
  const atual = configWuzapi(numero).hmacSecret;
  if (atual) return atual;
  const novo = crypto.randomBytes(24).toString('hex');
  gravarSegredoDoNumero(numero.id, 'hmacSecret', novo);
  return novo;
}

/** Endereço que a WuzAPI chama: leva o número e o token dele (e a unidade, se não for a principal). */
export function urlDoWebhook(numero) {
  const c = configWuzapi(numero);
  return `${c.webhookBaseUrl}${comUnidade(`${WUZAPI_WEBHOOK_PATH}?n=${encodeURIComponent(numero.id)}&token=${encodeURIComponent(numero.webhook_token)}`)}`;
}

function registro(numero) {
  return { webhookUrl: urlDoWebhook(numero), hmacSecret: garantirHmac(numero), events: WUZAPI_EVENTOS };
}

/** Reaplica webhook e HMAC na WuzAPI sem mexer na sessão (config salva depois do pareamento). */
export async function reaplicarRegistro(numero) {
  const e = provedorDoNumero(numero);
  if (!e) return { ok: true, skipped: true };
  try {
    await e.provider.registerWebhook(registro(numero));
    return { ok: true };
  } catch (err) {
    return { ok: false, aviso: `Configuração salva, mas não consegui atualizar o webhook na WuzAPI (${err?.message || err}). Conecte de novo para aplicar.` };
  }
}

/** Registra o webhook, liga a sessão e devolve o estado (com o QR, se precisar parear). */
export async function conectarNumero(numero) {
  const e = provedorDoNumero(numero);
  if (!e) return { ...OFFLINE, ok: false, error: FALTA_CONFIG };
  const r = await e.provider.connect(registro(numero));
  guardarTelefone(numero.id, r);
  return r;
}

/** logout=true desvincula o aparelho (a próxima conexão pede QR); false só derruba a conexão. */
export async function desconectarNumero(numero, { logout = false } = {}) {
  const e = provedorDoNumero(numero);
  if (!e) return { ...OFFLINE, ok: true };
  return e.provider.disconnect({ logout });
}

export function esquecerNumero(unidadeId, numeroId) {
  provedores.delete(chave(unidadeId, numeroId));
}

/**
 * Ao subir o servidor: reaplica o webhook e, se o aparelho já estava pareado mas a sessão caiu, liga de novo
 * (sem QR). Se a WuzAPI ainda não está de pé, tenta de novo daqui a pouco.
 */
export function retomarNumero(numero, { atrasos = [0, 30_000, 120_000, 600_000] } = {}) {
  const unidadeId = unidadeAtualId();
  const tentar = (i) => {
    const t = setTimeout(async () => {
      try {
        await naUnidade(unidadeId, async () => {
          const n = lerNumero(numero.id);
          const e = n?.ativo && n.provedor === 'wuzapi' ? provedorDoNumero(n, unidadeId) : null;
          if (!e) return;
          const r = await reaplicarRegistro(n);
          if (!r.ok) throw new Error(r.aviso);
          const s = await e.provider.client.status();
          if (s.jid && !s.connected) await e.provider.client.connect({ subscribe: WUZAPI_EVENTOS });
          await atualizarEstado(n, { maxIdadeMs: 0 });
          console.log(`[whatsapp] WuzAPI do número "${n.nome}" retomada (webhook registrado).`);
        });
      } catch (err) {
        if (i + 1 < atrasos.length) tentar(i + 1);
        else console.error(`[whatsapp] não retomei a WuzAPI do número ${numero.id}:`, err?.message || err);
      }
    }, atrasos[i]);
    t.unref?.();
  };
  tentar(0);
}

// ─── Envio ──────────────────────────────────────────────────────────────────
// Ids das mensagens que o ZapFlow mandou: o eco delas ("fromMe") chega pelo webhook e não vira
// "resposta do celular". O id é criado antes do envio, então o eco não corre na frente do retorno.
const enviadasPorAqui = new Set();
function novoIdDeMensagem() {
  const id = '3EB0' + crypto.randomBytes(16).toString('hex').toUpperCase();
  enviadasPorAqui.add(id);
  if (enviadasPorAqui.size > 2000) enviadasPorAqui.delete(enviadasPorAqui.values().next().value);
  return id;
}

// Uma fila por conversa: o mesmo contato recebe uma mensagem de cada vez, com intervalo entre elas.
const filas = new Map();
function filaDa(k) {
  if (!filas.has(k)) {
    if (filas.size > 500) filas.delete(filas.keys().next().value);
    const gap = process.env.ZAPFLOW_WUZAPI_GAP_MS !== undefined ? () => Number(process.env.ZAPFLOW_WUZAPI_GAP_MS) || 0 : undefined;
    filas.set(k, createSendQueue(gap));
  }
  return filas.get(k);
}

const verificados = new Set(); // celulares BR já conferidos nesta execução (quem nos escreveu está no WhatsApp)
const foraDoWhatsapp = new Map(); // telefone → até quando lembrar que não está no WhatsApp
const LEMBRAR_FORA_MS = 10 * 60_000;
export const marcarVerificado = (phone) => verificados.add(digitos(phone));

/**
 * Para onde enviar. Celular BR com o 9 e sem JID conhecido: o JID real pode não ter o 9, então a WuzAPI
 * é consultada uma vez (/user/check), o JID real é gravado e número fora do WhatsApp falha com motivo claro.
 * @returns {Promise<{dest: string} | {erro: string}>}
 */
async function destinoDoEnvio(p, phone, jid) {
  if (jid) return { dest: jid };
  const d = digitos(phone);
  const conhecido = db.prepare('SELECT jid FROM wa_jids WHERE phone = ?').get(d)?.jid;
  if (conhecido) return { dest: conhecido };
  if (verificados.has(d) || !/^55\d{2}9\d{8}$/.test(d)) return { dest: d };
  if ((foraDoWhatsapp.get(d) || 0) > Date.now()) return { erro: `O número ${d} não está no WhatsApp.` };
  let usuarios;
  try {
    usuarios = await p.client.checkUser([d, d.slice(0, 4) + d.slice(5)]);
  } catch {
    return { dest: d }; // sem conseguir conferir, tenta enviar assim mesmo
  }
  const achou = usuarios.filter((u) => u.isIn && u.jid).sort((a, b) => Number(b.query === d) - Number(a.query === d))[0];
  if (!achou) {
    if (!usuarios.length) return { dest: d };
    foraDoWhatsapp.set(d, Date.now() + LEMBRAR_FORA_MS);
    return { erro: `O número ${d} não está no WhatsApp.` };
  }
  verificados.add(d);
  const usuario = achou.jid.split(/[:@]/)[0];
  if (usuario === d) return { dest: d };
  rememberJid(d, `${usuario}@s.whatsapp.net`);
  return { dest: `${usuario}@s.whatsapp.net` };
}

async function enviar(numero, phone, jid, filaChave, fazer) {
  const e = provedorDoNumero(numero);
  if (!e) return { sent: false, provider: 'wuzapi', numeroId: numero.id, reason: FALTA_CONFIG };
  const alvo = await destinoDoEnvio(e.provider, phone, jid);
  if (alvo.erro) return { sent: false, provider: 'wuzapi', numeroId: numero.id, reason: alvo.erro };
  const id = novoIdDeMensagem();
  const r = await filaDa(`${unidadeAtualId()}:${numero.id}:${alvo.dest}:${filaChave}`)(() => fazer(e.provider, alvo.dest, id));
  return { sent: Boolean(r.sent), provider: 'wuzapi', official: false, numeroId: numero.id, waId: r.sent ? r.messageId || id : null, messageId: r.messageId || null, reason: r.reason };
}

/** Texto por um número WuzAPI. Nunca lança: devolve { sent, reason }. typing=false: sem "digitando…". */
export function enviarTextoWuzapi(numero, phone, text, { typing = true, jid = null } = {}) {
  return enviar(numero, phone, jid, 'texto', (p, dest, id) => p.sendText(dest, text, { typing, id }));
}

/** Nota de voz (mp3 do TTS ou ogg; o mp3 vira ogg/opus). */
export function enviarAudioWuzapi(numero, phone, filePath) {
  return enviar(numero, phone, null, 'audio', (p, dest, id) => p.sendAudio(dest, filePath, { typing: true, id }));
}

// ─── Entrada ────────────────────────────────────────────────────────────────
/** Texto e meta da mídia recebida. Só vira arquivo o que é imagem, áudio ou documento; o áudio é transcrito. */
async function lerMidia(ev, { download, transcribe }) {
  const m = ev.media;
  const legenda = ev.text.trim();
  if (m.type === 'video' || m.type === 'sticker') {
    return { text: legenda || (m.type === 'video' ? '🎞️ Vídeo recebido (veja no celular)' : '🖼️ Figurinha recebida'), hasText: Boolean(legenda), meta: {} };
  }
  const md = { kind: m.type, mimetype: m.mimeType, caption: legenda.slice(0, 4000), fileName: String(m.fileName || '').replace(/[\u0000-\u001f]/g, '').slice(0, 120) };
  let salvo;
  try {
    salvo = await download({ id: ev.waId, kind: m.type, url: m.url, base64: m.base64, mimeType: m.mimeType }, { dir: pastaDeMidia(unidadeAtualId()) });
  } catch (err) {
    if (err instanceof MediaTooLargeError) return mensagemDaMidia({ ...md, grandeDemais: Math.round(err.bytes / 1048576) });
    console.error('[wuzapi] falha ao baixar mídia recebida:', err?.message || err);
    return mensagemDaMidia({ kind: 'erro' });
  }
  md.arquivo = salvo.file;
  if (salvo.unverified) md.unverified = true;
  let transcription = null;
  if (md.kind === 'audio' && !salvo.unverified) {
    try {
      transcription = await transcribe(salvo.buffer, salvo.mimeType || 'audio/ogg');
    } catch (err) {
      console.error('[wuzapi] falha ao transcrever áudio:', err?.message || err);
    }
  }
  return mensagemDaMidia(md, { transcription });
}

function lembrarLid(lid, phone) {
  db.prepare('INSERT INTO wa_lids (lid, phone, updated_at) VALUES (?, ?, ?) ON CONFLICT(lid) DO UPDATE SET phone = excluded.phone, updated_at = excluded.updated_at').run(lid, phone, new Date().toISOString());
}
function telefoneDoLid(lid) {
  return db.prepare('SELECT phone FROM wa_lids WHERE lid = ?').get(lid)?.phone || db.prepare('SELECT phone FROM wa_jids WHERE jid = ?').get(lid)?.phone || null;
}

/**
 * Telefone do contato e, no caminho, guarda para onde responder. Conversa @lid sem o número real:
 * o contato fica com os dígitos do LID e a resposta vai para o JID @lid. Null: não dá para identificar.
 */
function resolverTelefone(ev) {
  if (ev.phone) {
    if (ev.lid) lembrarLid(ev.lid, ev.phone);
    return ev.phone;
  }
  if (!ev.lid) return null;
  if (ev.fromMe) return telefoneDoLid(ev.lid); // enviada pelo celular numa conversa @lid: só vale se já conhecemos o contato
  const phone = digitos(ev.lid);
  rememberJid(phone, ev.lid);
  return phone;
}

/**
 * Um evento já traduzido por parseWebhook -> o mesmo caminho dos outros provedores.
 * `deps` troca as peças nos testes.
 */
export async function processarEvento(numero, ev, deps = {}) {
  const { download = downloadMedia, transcribe = transcribeAudio } = deps;
  if (ev.kind === 'status') {
    const e = provedorDoNumero(numero);
    e?.provider.noteStatus(ev.state);
    if (ev.state === 'connected') e?.provider.getStatus().then((st) => guardarTelefone(numero.id, st)).catch(() => {}); // completa o número da conta conectada
    return { status: ev.state };
  }
  if (ev.kind !== 'message') return { ignored: ev.reason };
  const phone = resolverTelefone(ev);
  if (!phone) return { ignored: 'sem telefone nem contato conhecido' };
  if (ev.phone) marcarVerificado(phone);

  if (ev.fromMe) {
    // Eco do que o próprio ZapFlow enviou: não é resposta do celular.
    if (ev.waId && enviadasPorAqui.has(ev.waId)) return { echo: true };
    // Resposta do atendente pelo celular.
    if (!ev.text.trim()) return { ignored: 'mídia enviada pelo celular' };
    return recordOutgoingFromPhone({ phone, text: ev.text, waId: ev.waId, numeroId: numero.id });
  }
  // Reentrega do mesmo webhook: nem baixa a mídia de novo.
  if (ev.waId && db.prepare("SELECT 1 FROM messages WHERE json_extract(meta_json, '$.waId') = ? LIMIT 1").get(ev.waId)) return { duplicate: true };

  let text = ev.text;
  let meta = {};
  let semTexto = false;
  if (ev.media) {
    const r = await lerMidia(ev, { download, transcribe });
    text = r.text;
    meta = r.meta;
    semTexto = !r.hasText; // sem texto não há o que a IA responder: fica para o atendente
  }
  return handleInboundMessage({
    phone,
    name: ev.name,
    text,
    waId: ev.waId,
    meta,
    skipAutomation: semTexto,
    numeroId: numero.id,
    respostaAutomatica: Boolean(numero.resposta_automatica),
    send: async (reply) => {
      const r = await enviarTexto(numero, phone, reply, { jid: ev.chatJid });
      return { sent: r.sent, waId: r.waId, reason: r.reason };
    },
  });
}

/**
 * POST /api/whatsapp/webhook/wuzapi?n=<número>&token=<token do número>
 * Token do número + assinatura HMAC sobre o corpo cru; responde 200 na hora e processa depois.
 * Sem ?n= (URL cadastrada antes dos números): acha o número pelo token.
 */
export function registrarRotaDoWebhook(app, deps = {}) {
  app.post(WUZAPI_WEBHOOK_PATH, (req, res) => {
    const dado = String(req.query?.token || req.headers['x-zapflow-token'] || req.headers.token || '');
    const numero = numeroDoWebhook(req.query?.n ? String(req.query.n) : null, dado);
    if (!numero || numero.provedor !== 'wuzapi') return res.status(401).json({ ok: false, error: 'Token do webhook inválido.' });
    const cfg = configWuzapi(numero);
    if (!req.rawBody) {
      // Corpo que não é JSON (gateway com WEBHOOK_FORMAT=form): sem corpo cru não há HMAC para conferir.
      provedorDoNumero(numero)?.provider.noteWebhookError('A WuzAPI está enviando o webhook fora do formato JSON. Configure WEBHOOK_FORMAT=json no gateway e reinicie.');
      return res.status(415).json({ ok: false, error: 'Webhook não JSON: configure WEBHOOK_FORMAT=json no gateway.' });
    }
    if (!cfg.hmacSecret) return res.status(503).json({ ok: false, error: 'Webhook sem segredo HMAC configurado: recusado.' });
    const v = validateWebhook({ rawBody: req.rawBody, headers: req.headers, query: req.query, token: numero.webhook_token, hmacSecret: cfg.hmacSecret });
    if (!v.ok) return res.status(v.status).json({ ok: false, error: v.reason });
    res.status(200).json({ ok: true });
    provedorDoNumero(numero)?.provider.noteWebhookError(null);
    const unidadeId = unidadeAtualId();
    setImmediate(() => {
      Promise.resolve(naUnidade(unidadeId, () => processarEvento(numero, parseWebhook(req.body), deps))).catch((err) => console.error('[wuzapi] erro ao processar webhook:', err?.message || err));
    });
  });
}
