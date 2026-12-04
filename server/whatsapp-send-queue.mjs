// Fila de envio do WhatsApp, igual para qualquer provedor: o WhatsApp bane número que dispara
// várias mensagens no mesmo segundo, sem "digitando...". Aqui sai uma mensagem por vez para cada
// destinatário, com "digitando..." proporcional ao texto e um intervalo variável entre uma e outra.

const ritmo = {
  gapMs: 1200, // intervalo mínimo entre duas mensagens
  gapJitterMs: 800, // + até isso, aleatório
  typingBaseMs: 500,
  typingMsPerChar: 35,
  typingMaxMs: 4000,
  presenceTimeoutMs: 5000, // presença que não responde não pode travar a fila do contato
  sendTimeoutMs: 30000, // nem um envio pendurado
};
// Testes de integração sobem o servidor de verdade e não podem esperar esses intervalos.
if (process.env.ZAPFLOW_SEND_PACING === 'off') Object.assign(ritmo, { gapMs: 0, gapJitterMs: 0, typingBaseMs: 0, typingMsPerChar: 0, typingMaxMs: 0 });

/** Ajusta o ritmo (usado nos testes). Só mexe nos campos informados. */
export function configureSendPacing(parcial = {}) {
  Object.assign(ritmo, parcial);
  return { ...ritmo };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Quanto "digitar" para um texto de `length` caracteres. */
export function typingDelayMs(length) {
  return Math.min(ritmo.typingMaxMs, ritmo.typingBaseMs + Math.max(0, length) * ritmo.typingMsPerChar);
}

/** Executa as tarefas uma de cada vez, esperando gap() depois de cada uma. Uma falha não trava a fila. */
export function createSendQueue(gap = () => ritmo.gapMs + Math.random() * ritmo.gapJitterMs) {
  let tail = Promise.resolve();
  let pending = 0;
  const enqueue = (task) => {
    pending += 1;
    const run = tail.then(task);
    tail = run
      .catch(() => {})
      .then(() => sleep(gap()))
      .finally(() => {
        pending -= 1;
      });
    return run;
  };
  enqueue.isIdle = () => pending === 0;
  return enqueue;
}

// Uma fila por destinatário: mensagens para o mesmo contato saem uma de cada vez, mas um cliente
// não espera a fila de outro.
const queues = new Map();
export function enqueueSend(key, task) {
  if (!queues.has(key)) {
    if (queues.size > 500) {
      // Só descarta fila ociosa: uma com tarefa pendente perderia a ordem e o intervalo.
      for (const [k, q] of queues) {
        if (q.isIdle()) {
          queues.delete(k);
          break;
        }
      }
    }
    queues.set(key, createSendQueue());
  }
  return queues.get(key)(task);
}

function withTimeout(promise, ms, message) {
  if (!(ms > 0)) return promise;
  let timer;
  return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)))]).finally(() => clearTimeout(timer));
}

// Envios feitos pelo ZapFlow ainda sem id conhecido: o eco "fromMe" pode chegar antes de o envio
// devolver o id, ou o provedor pode não devolver id nenhum. Casa por destinatário + texto, numa janela curta.
const PENDING_WINDOW_MS = 2 * 60_000;
const pendingSends = [];
const normText = (t) => String(t || '').replace(/\s+/g, ' ').trim();
export function registerPendingSend(key, text) {
  const now = Date.now();
  while (pendingSends.length && now - pendingSends[0].at > PENDING_WINDOW_MS) pendingSends.shift();
  if (pendingSends.length > 2000) pendingSends.shift();
  const entry = { key: String(key), text: normText(text), at: now };
  pendingSends.push(entry);
  return entry;
}
/** Consome (uma vez) o envio recente que casa com o eco; true se havia. `keys`: formas do número do destinatário. */
export function consumePendingSend(key, text) {
  const keys = Array.isArray(key) ? key.map(String) : [String(key)];
  const t = normText(text);
  const now = Date.now();
  const i = pendingSends.findIndex((e) => now - e.at <= PENDING_WINDOW_MS && keys.includes(e.key) && e.text === t);
  if (i === -1) return false;
  pendingSends.splice(i, 1);
  return true;
}

/**
 * Envia `send()` na fila do destinatário, simulando digitação antes.
 * - textLength < 0: sem simular digitação (mensagem escrita por uma pessoa).
 * - sendPresence(estado): opcional; só os provedores com presença (ex.: Baileys) mostram
 *   "digitando..."/"gravando áudio...". Sem ele, apenas espera o atraso.
 * - text: o texto enviado, registrado ANTES do envio para reconhecer o eco.
 * Presença e envio têm limite de tempo: um provedor pendurado não trava a fila do contato.
 */
export function sendHumanized(key, send, { textLength = 0, presence = 'composing', sendPresence, text } = {}) {
  if (text) registerPendingSend(key, text);
  return enqueueSend(String(key), async () => {
    if (textLength >= 0) {
      try {
        await withTimeout(Promise.resolve(sendPresence?.(presence)), ritmo.presenceTimeoutMs, 'Presença sem resposta.');
      } catch {}
      await sleep(typingDelayMs(textLength));
      try {
        await withTimeout(Promise.resolve(sendPresence?.('paused')), ritmo.presenceTimeoutMs, 'Presença sem resposta.');
      } catch {}
    }
    return withTimeout(Promise.resolve().then(send), ritmo.sendTimeoutMs, 'Tempo esgotado esperando o provedor de WhatsApp.');
  });
}

// Ids das mensagens que o próprio ZapFlow enviou: o gateway as devolve como eco ("fromMe") e elas não
// podem ser salvas de novo como "enviadas pelo celular". (Depois de reiniciar, o wa_id gravado na
// mensagem cobre o mesmo caso.)
const sentByZapFlow = new Set();
export function rememberSentId(id) {
  if (!id) return;
  sentByZapFlow.add(String(id));
  if (sentByZapFlow.size > 1000) sentByZapFlow.delete(sentByZapFlow.values().next().value);
}
export function wasSentByZapFlow(id) {
  return Boolean(id) && sentByZapFlow.has(String(id));
}
