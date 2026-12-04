// Fila de envio do WhatsApp, igual para qualquer provedor: o WhatsApp bane número que dispara
// várias mensagens no mesmo segundo, sem "digitando...". Aqui sai uma mensagem por vez para cada
// destinatário, com "digitando..." proporcional ao texto e um intervalo variável entre uma e outra.

const ritmo = {
  gapMs: 1200, // intervalo mínimo entre duas mensagens
  gapJitterMs: 800, // + até isso, aleatório
  typingBaseMs: 500,
  typingMsPerChar: 35,
  typingMaxMs: 4000,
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
  return (task) => {
    const run = tail.then(task);
    tail = run.catch(() => {}).then(() => sleep(gap()));
    return run;
  };
}

// Uma fila por destinatário: mensagens para o mesmo contato saem uma de cada vez, mas um cliente
// não espera a fila de outro.
const queues = new Map();
export function enqueueSend(key, task) {
  if (!queues.has(key)) {
    if (queues.size > 500) queues.delete(queues.keys().next().value);
    queues.set(key, createSendQueue());
  }
  return queues.get(key)(task);
}

/**
 * Envia `send()` na fila do destinatário, simulando digitação antes.
 * - textLength < 0: sem simular digitação (mensagem escrita por uma pessoa).
 * - sendPresence(estado): opcional; só os provedores com presença (ex.: Baileys) mostram
 *   "digitando..."/"gravando áudio...". Sem ele, apenas espera o atraso.
 */
export function sendHumanized(key, send, { textLength = 0, presence = 'composing', sendPresence } = {}) {
  return enqueueSend(String(key), async () => {
    if (textLength >= 0) {
      try {
        await sendPresence?.(presence);
      } catch {}
      await sleep(typingDelayMs(textLength));
      try {
        await sendPresence?.('paused');
      } catch {}
    }
    return send();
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
