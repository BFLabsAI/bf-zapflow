/**
 * Telefone brasileiro: o 9º dígito de celular e a máscara não criam um segundo contato para o mesmo
 * cliente, e um LID (@lid) nunca é tratado como telefone.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-whatsapp-telefone-br.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { normalizePhone, parseWhatsAppId, phoneVariants, firstPhone, isLid } = await import('../server/phone.mjs');
const { parseWebhookBody } = await import('../server/whatsapp-dispatcher.mjs');
const { db, setSetting } = await import('../server/db.mjs');
const { handleInboundMessage, recordOutgoingFromPhone } = await import('../server/inbound.mjs');

// --- normalizador ---
assert.equal(normalizePhone('556699990001'), '5566999990001', 'celular sem o 9 ganha o 9');
assert.equal(normalizePhone('5566999990001'), '5566999990001', 'já com o 9: não muda');
assert.equal(normalizePhone('+55 (66) 9999-0001'), '5566999990001', 'máscara e símbolos saem');
assert.equal(normalizePhone('556632220001'), '556632220001', 'fixo (começa em 2-5) não ganha o 9');
assert.equal(normalizePhone('14155550123'), '14155550123', 'número de outro país não é mexido');
assert.equal(normalizePhone('556699990001@s.whatsapp.net'), '5566999990001', 'JID de telefone');
assert.equal(normalizePhone('556699990001:12@s.whatsapp.net'), '5566999990001', 'JID com sufixo de dispositivo');
assert.equal(normalizePhone('556699990001@c.us'), '5566999990001', 'formato do WAHA');
assert.equal(normalizePhone(''), '');
assert.deepEqual(phoneVariants('556699990001'), ['5566999990001', '556699990001'], 'com e sem o 9');
assert.deepEqual(phoneVariants('556632220001'), ['556632220001']);

// LID não é telefone, mesmo sendo só dígitos (e mesmo com 12 dígitos começando em 55).
assert.equal(parseWhatsAppId('227345699074101@lid').kind, 'lid');
assert.equal(isLid('227345699074101:3@lid'), true);
assert.equal(normalizePhone('556699990009@lid'), '556699990009', 'LID fica como veio: não ganha o 9');
assert.equal(parseWhatsAppId('120363000000000000@g.us').kind, 'group');
assert.equal(parseWhatsAppId('status@broadcast').kind, 'broadcast');
assert.equal(firstPhone('227345699074101@lid', '556699990001@s.whatsapp.net'), '5566999990001', 'pula o LID e acha o telefone');
assert.equal(firstPhone('227345699074101@lid', ''), '', 'só LID: nenhum telefone');

// --- contatos ---
setSetting('ai_config', { provider: 'openai', apiKey: '', autoReply: false });
const send = async () => ({ sent: true });
const total = (like) => db.prepare('SELECT COUNT(*) AS c FROM contacts WHERE phone LIKE ?').get(like).c;

await handleInboundMessage({ phone: '556699990002', name: 'Bia', text: 'oi', waId: 'br1', send });
await handleInboundMessage({ phone: '+55 66 99999-0002', name: 'Bia', text: 'tudo bem?', waId: 'br2', send });
await handleInboundMessage({ phone: '5566999990002@s.whatsapp.net', name: 'Bia', text: 'alô', waId: 'br3', send });
assert.equal(total('%99990002'), 1, 'três escritas do mesmo número: um contato só');
assert.equal(db.prepare('SELECT phone FROM contacts WHERE phone LIKE ?').get('%99990002').phone, '5566999990002', 'guardado com o 9');

// Contato antigo, salvo sem o 9º dígito, continua sendo o mesmo cliente.
db.prepare("INSERT INTO contacts (id, name, phone, stage, niche, deal_value, dossier_json, created_at) VALUES ('cnt_antigo', 'Caio', '556699990003', 'novo', 'geral', 0, '{}', ?)").run(new Date().toISOString());
await handleInboundMessage({ phone: '5566999990003', name: 'Caio', text: 'oi', waId: 'br4', send });
assert.equal(total('%99990003'), 1, 'não cria o segundo contato do cliente antigo');
assert.equal(db.prepare("SELECT COUNT(*) AS c FROM messages WHERE contact_id = 'cnt_antigo'").get().c, 1, 'a mensagem entrou no contato antigo');

// Resposta pelo celular também acha o contato em qualquer escrita.
const out = recordOutgoingFromPhone({ phone: '556699990002@s.whatsapp.net', text: 'Aqui é o atendente', waId: 'cel-br1' });
assert.ok(out?.messageId, 'mensagem do celular entra no contato certo');

// --- parsers de webhook ---
const evo = (key) => parseWebhookBody({ event: 'messages.upsert', data: { key: { fromMe: false, id: 'E1', ...key }, message: { conversation: 'oi' } } }).events;
assert.equal(evo({ remoteJid: '556699990004@s.whatsapp.net' })[0].phone, '5566999990004', 'Evolution: 9º dígito');
assert.equal(evo({ remoteJid: '227345699074101@lid', remoteJidAlt: '556699990005@s.whatsapp.net' })[0].phone, '5566999990005', 'Evolution com LID: usa o telefone alternativo');
assert.equal(evo({ remoteJid: '227345699074101@lid' }).length, 0, 'só LID: não vira contato com dígitos do LID');
const waha = parseWebhookBody({ event: 'message', payload: { id: 'W1', from: '556699990006@c.us', fromMe: false, body: 'oi' } }).events;
assert.equal(waha[0].phone, '5566999990006', 'WAHA: 9º dígito');
assert.equal(parseWebhookBody({ event: 'message', payload: { id: 'W2', from: '227345699074101@lid', body: 'oi' } }).events.length, 0, 'WAHA com LID: ignorado');
const meta = parseWebhookBody({ entry: [{ changes: [{ value: { contacts: [{ wa_id: '556699990007', profile: { name: 'Meta' } }], messages: [{ id: 'M1', from: '556699990007', text: { body: 'oi' } }] } }] }] }).events;
assert.equal(meta[0].phone, '5566999990007', 'Meta: 9º dígito');
assert.equal(meta[0].name, 'Meta', 'nome do contato da Meta continua casando com o número');

console.log('✅ Telefone BR normalizado e LID reconhecido.');
