/**
 * A fila por destinatário e o atraso de "digitando..." valem para qualquer provedor (não só o Baileys):
 * mensagens para o mesmo número saem uma de cada vez e espaçadas; números diferentes não esperam um ao outro.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-whatsapp-fila-todos-provedores.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { setSetting } = await import('../server/db.mjs');
const { configureSendPacing, typingDelayMs, sendHumanized } = await import('../server/whatsapp-send-queue.mjs');
const { sendWhatsAppTextUnified } = await import('../server/whatsapp-dispatcher.mjs');

// Atraso de digitação: 500ms + 35ms/caractere, teto de 4s (valores de produção).
assert.equal(typingDelayMs(0), 500);
assert.equal(typingDelayMs(10), 850);
assert.equal(typingDelayMs(10_000), 4000);

// Ritmo curto para o teste não demorar.
configureSendPacing({ gapMs: 100, gapJitterMs: 0, typingBaseMs: 40, typingMsPerChar: 0, typingMaxMs: 40 });

setSetting('garimpo_connections', {
  active: { whatsapp: 'evolution' },
  providers: { whatsapp: { evolution: { url: 'http://gateway.invalido', apiKey: 'k', instancia: 'i' } } },
});

const chamadas = [];
let emAndamento = 0;
globalThis.fetch = async (url, init) => {
  emAndamento += 1;
  assert.ok(emAndamento <= 2, 'no máximo um envio por destinatário ao mesmo tempo');
  const body = JSON.parse(init.body);
  chamadas.push({ numero: body.number, texto: body.text, em: Date.now() });
  await new Promise((r) => setTimeout(r, 20));
  emAndamento -= 1;
  return new Response(JSON.stringify({ key: { id: `ID-${chamadas.length}` } }), { status: 200 });
};

// Três mensagens para o mesmo número e uma para outro, todas disparadas ao mesmo tempo.
const t0 = Date.now();
const [a, b, c, outro] = await Promise.all([
  sendWhatsAppTextUnified('+55 66 90000-0201', 'um'),
  sendWhatsAppTextUnified('5566900000201', 'dois'),
  sendWhatsAppTextUnified('5566900000201', 'três'),
  sendWhatsAppTextUnified('5566900000202', 'outro cliente'),
]);
assert.ok([a, b, c, outro].every((r) => r.sent && r.provider === 'evolution'), 'todas saíram pelo provedor HTTP');

const doMesmo = chamadas.filter((x) => x.numero === '5566900000201');
assert.deepEqual(doMesmo.map((x) => x.texto), ['um', 'dois', 'três'], 'ordem de chegada preservada');
for (let i = 1; i < doMesmo.length; i += 1) {
  assert.ok(doMesmo[i].em - doMesmo[i - 1].em >= 100, 'intervalo mínimo entre mensagens do mesmo contato');
}
assert.ok(doMesmo[0].em - t0 >= 40, 'espera o atraso de digitação antes de enviar');
const outroEnvio = chamadas.find((x) => x.numero === '5566900000202');
assert.ok(outroEnvio.em < doMesmo[2].em, 'outro cliente não espera a fila do primeiro');

// Mensagem de atendente (typing:false) sai sem o atraso de digitação.
await new Promise((r) => setTimeout(r, 150));
const t1 = Date.now();
await sendWhatsAppTextUnified('5566900000203', 'na hora', { typing: false });
assert.ok(Date.now() - t1 < 40, 'typing:false não espera digitação');

// Presença opcional: usada quando o provedor tem, ignorada quando não tem.
const estados = [];
await sendHumanized('x', async () => 'ok', { textLength: 5, sendPresence: async (e) => estados.push(e) });
assert.deepEqual(estados, ['composing', 'paused']);
await sendHumanized('y', async () => 'ok', { textLength: 5 });

// Provedor sem credenciais responde na hora, sem entrar na fila.
setSetting('garimpo_connections', { active: { whatsapp: 'zapi' }, providers: {} });
const t2 = Date.now();
const semConfig = await sendWhatsAppTextUnified('5566900000204', 'oi');
assert.equal(semConfig.sent, false);
assert.equal(semConfig.provider, 'zapi');
assert.ok(Date.now() - t2 < 40, 'provedor incompleto não espera fila');

console.log('✅ Fila e "digitando" valem para todos os provedores.');
