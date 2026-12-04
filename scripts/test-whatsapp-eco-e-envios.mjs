/**
 * Eco "fromMe" do que o próprio ZapFlow enviou não pausa a IA nem vira bolha duplicada (mesmo chegando
 * antes de o envio devolver o id, ou sem id); envios manuais gravam wa_id; contato sem o 9º dígito não
 * duplica; fila não trava com provedor pendurado.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-whatsapp-eco-e-envios.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { db, setSetting, uid } = await import('../server/db.mjs');
const { configureSendPacing, sendHumanized, createSendQueue } = await import('../server/whatsapp-send-queue.mjs');
const { sendWhatsAppTextUnified } = await import('../server/whatsapp-dispatcher.mjs');
const { recordOutgoingFromPhone, attachWaId, findContactByPhone } = await import('../server/inbound.mjs');

configureSendPacing({ gapMs: 0, gapJitterMs: 0, typingBaseMs: 0, typingMsPerChar: 0, typingMaxMs: 0 });
setSetting('garimpo_connections', {
  active: { whatsapp: 'evolution' },
  providers: { whatsapp: { evolution: { url: 'http://gateway.invalido', apiKey: 'k', instancia: 'i' } } },
});

const novoContato = (phone) => {
  const id = uid('cnt');
  db.prepare("INSERT INTO contacts (id, name, phone, stage, niche, deal_value, dossier_json, created_at) VALUES (?, 'Teste', ?, 'novo', 'geral', 0, '{}', ?)").run(id, phone, new Date().toISOString());
  return id;
};
const celular = (id) => db.prepare("SELECT COUNT(*) AS c FROM messages WHERE contact_id = ? AND agent_name = 'Celular'").get(id).c;
const pausa = (id) => db.prepare('SELECT ai_paused_until FROM contacts WHERE id = ?').get(id).ai_paused_until;

// 1a) O eco chega ANTES de o envio devolver o id (com id): não vira "celular" nem pausa a IA.
const c1 = novoContato('5566999990101');
let eco1;
globalThis.fetch = async () => {
  eco1 = recordOutgoingFromPhone({ phone: '5566999990101', text: 'Seu pedido saiu!', waId: 'ECHO1' });
  return new Response(JSON.stringify({ key: { id: 'ECHO1' } }), { status: 200 });
};
const r1 = await sendWhatsAppTextUnified('5566999990101', 'Seu pedido saiu!');
assert.equal(r1.sent, true);
assert.equal(eco1?.echo, true, 'eco reconhecido pelo envio pendente (destinatário + texto)');
assert.equal(celular(c1), 0, 'sem linha "Celular"');
assert.equal(pausa(c1), null, 'a IA não foi pausada');
// reentrega do mesmo eco depois do retorno: reconhecida pelo id
assert.equal(recordOutgoingFromPhone({ phone: '5566999990101', text: 'Seu pedido saiu!', waId: 'ECHO1' }).duplicate, true);
assert.equal(celular(c1), 0);

// 1b) Provedor que não devolve id nenhum: o eco é reconhecido pelo texto, sem pausar.
const c2 = novoContato('5566999990102');
globalThis.fetch = async () => new Response('{}', { status: 200 });
await sendWhatsAppTextUnified('5566999990102', 'Olá sem id');
const eco2 = recordOutgoingFromPhone({ phone: '5566999990102', text: 'Olá  sem id ', waId: 'SEMID' });
assert.equal(eco2.echo, true);
assert.equal(celular(c2), 0);
assert.equal(pausa(c2), null);
// e a mesma entrega repetida (mesmo id) também não vira humano
assert.equal(recordOutgoingFromPhone({ phone: '5566999990102', text: 'Olá sem id', waId: 'SEMID' }).duplicate, true);
assert.equal(celular(c2), 0);

// 1c) Texto que o ZapFlow NÃO enviou é o atendente no celular: entra e pausa.
const humano = recordOutgoingFromPhone({ phone: '5566999990102', text: 'Aqui é o atendente', waId: 'CEL-REAL' });
assert.ok(humano.messageId);
assert.equal(celular(c2), 1);
assert.ok(Date.parse(pausa(c2)) > Date.now(), 'só o atendente de verdade pausa a IA');

// 2) wa_id gravado no envio manual: eco depois de reiniciar (memória vazia) continua reconhecido pelo índice.
const c3 = novoContato('5566999990103');
const mid = uid('msg');
db.prepare("INSERT INTO messages (id, contact_id, sender, agent_name, body, meta_json, created_at) VALUES (?, ?, 'human', 'Você', 'manual', '{}', ?)").run(mid, c3, new Date().toISOString());
attachWaId(mid, { sent: true, messageId: 'MANUAL1' });
assert.equal(db.prepare('SELECT wa_id FROM messages WHERE id = ?').get(mid).wa_id, 'MANUAL1');
assert.equal(recordOutgoingFromPhone({ phone: '5566999990103', text: 'outro texto qualquer', waId: 'MANUAL1' }).duplicate, true, 'duplicado pelo índice único (sem memória)');
assert.equal(celular(c3), 0);
// eco entrou primeiro como "celular" (sem poder reconhecer) e o envio termina depois: sobra só a original
const mid2 = uid('msg');
db.prepare("INSERT INTO messages (id, contact_id, sender, agent_name, body, meta_json, created_at) VALUES (?, ?, 'human', 'Você', 'chegou antes', '{}', ?)").run(mid2, c3, new Date().toISOString());
recordOutgoingFromPhone({ phone: '5566999990103', text: 'eco antes do retorno', waId: 'MANUAL2' });
assert.equal(celular(c3), 1);
attachWaId(mid2, { sent: true, messageId: 'MANUAL2' });
assert.equal(celular(c3), 0, 'a linha duplicada do eco foi removida');
assert.equal(db.prepare('SELECT wa_id FROM messages WHERE id = ?').get(mid2).wa_id, 'MANUAL2');

// 3) Contato antigo sem o 9º dígito é achado pelas duas formas.
const c4 = novoContato('556699990104');
assert.equal(findContactByPhone('5566999990104').id, c4);
assert.equal(findContactByPhone('+55 (66) 9999-0104').id, c4);

// 4) Provedor pendurado não trava a fila do destinatário.
configureSendPacing({ sendTimeoutMs: 120, presenceTimeoutMs: 40 });
const t0 = Date.now();
await assert.rejects(sendHumanized('pendurado', () => new Promise(() => {}), { textLength: 1, sendPresence: () => new Promise(() => {}) }), /Tempo esgotado/);
assert.ok(Date.now() - t0 < 1500, 'o envio pendurado foi abandonado');
assert.equal(await sendHumanized('pendurado', async () => 'depois', { textLength: -1 }), 'depois', 'a fila do contato continua');
globalThis.fetch = () => new Promise(() => {});
const penduradoHttp = await sendWhatsAppTextUnified('5566999990105', 'oi', { typing: false });
assert.equal(penduradoHttp.sent, false);
assert.ok(penduradoHttp.reason, 'devolve sent:false com o motivo');

// 5) Fila ociosa x pendente.
const fila = createSendQueue(() => 0);
assert.equal(fila.isIdle(), true);
const p = fila(() => new Promise((r) => setTimeout(r, 30)));
assert.equal(fila.isIdle(), false, 'com tarefa pendente não é ociosa (não pode ser descartada)');
await p;
await new Promise((r) => setTimeout(r, 10));
assert.equal(fila.isIdle(), true);

console.log('✅ Eco, wa_id dos envios manuais, 9º dígito e timeouts.');
