/**
 * Banco de produção de antes dos números (WhatsApp = um provedor só em Conexões, WuzAPI ativa): na primeira
 * subida a configuração vira o número "WhatsApp principal", com a mesma instância (sem novo QR), o mesmo token
 * de webhook (o endereço antigo continua valendo), as conversas ligadas a ele e o mapa de JIDs trazido.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-wuzapi-migracao.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { db, setSetting, uid } = await import('../server/db.mjs');
const { encryptSecret, decryptSecret } = await import('../server/garimpo-system.mjs');

// ─── Como o banco de produção estava ──────────────────────────────────────────
// Segredos cifrados pela mesma função que a tela de Conexões usava; webhookToken também (era um campo secreto).
const HMAC = 'h'.repeat(40);
setSetting('garimpo_connections', {
  active: { whatsapp: 'wuzapi' },
  providers: {
    whatsapp: {
      wuzapi: {
        baseUrl: 'http://wuzapi:8080',
        token: encryptSecret('tok-da-instancia'),
        hmacSecret: encryptSecret(HMAC),
        webhookBaseUrl: 'http://zapflow:4180',
        webhookToken: encryptSecret('zwz_token_antigo_do_webhook'),
      },
    },
  },
});
const agora = new Date().toISOString();
for (const [id, phone] of [['c1', '5566900000001'], ['c2', '5566900000002'], ['c3', '5566900000003']]) {
  db.prepare("INSERT INTO contacts (id, name, phone, stage, niche, deal_value, dossier_json, last_message_at, created_at) VALUES (?, ?, ?, 'novo', 'geral', 0, '{}', ?, ?)").run(id, `Contato ${id}`, phone, agora, agora);
  db.prepare("INSERT INTO messages (id, contact_id, sender, body, meta_json, created_at) VALUES (?, ?, 'client', 'oi', '{}', ?)").run(uid('msg'), id, agora);
}
// Mapa de JIDs da integração antiga (um contato com JID real sem o 9º dígito, outro só com LID).
db.exec('CREATE TABLE whatsapp_jids (phone TEXT PRIMARY KEY, jid TEXT NOT NULL, lid TEXT, updated_at TEXT NOT NULL)');
db.prepare('INSERT INTO whatsapp_jids VALUES (?, ?, ?, ?)').run('5566900000001', '556600000001@s.whatsapp.net', '777000111@lid', agora);
db.prepare('INSERT INTO whatsapp_jids VALUES (?, ?, ?, ?)').run('123456789012345', '123456789012345@lid', '123456789012345@lid', agora);
const msgsAntes = db.prepare('SELECT COUNT(*) AS c FROM messages').get().c;
const contatosAntes = db.prepare('SELECT COUNT(*) AS c FROM contacts').get().c; // o banco de teste já traz alguns de demonstração

// ─── Primeira subida com a versão nova ────────────────────────────────────────
const wa = await import('../server/wa-numeros.mjs');
const numeros = wa.listarNumeros();
assert.equal(numeros.length, 1, 'um número só');
const n = numeros[0];
assert.equal(n.nome, 'WhatsApp principal');
assert.equal(n.provedor, 'wuzapi');
assert.equal(n.padrao, 1);
assert.equal(n.ativo, 1);
assert.equal(n.resposta_automatica, 1);

// Mesma instância: a configuração aberta bate com a de produção (os segredos decifram com a mesma chave).
const cfg = wa.configAberta(n);
assert.deepEqual(cfg, { baseUrl: 'http://wuzapi:8080', token: 'tok-da-instancia', hmacSecret: HMAC, webhookBaseUrl: 'http://zapflow:4180' });
assert.ok(JSON.parse(n.config_json).token.startsWith('enc:v1:'), 'continua cifrado no banco');
assert.equal(decryptSecret(JSON.parse(n.config_json).hmacSecret), HMAC);
assert.equal(JSON.parse(n.config_json).webhookToken, undefined, 'o token do webhook é do número, não da configuração');
assert.equal(wa.configurado(n), true, 'pronto para conectar, sem pedir os dados de novo');

// O token do webhook antigo virou o do número: a WuzAPI já cadastrada continua entregando.
assert.equal(n.webhook_token, 'zwz_token_antigo_do_webhook');
assert.equal(wa.numeroDoWebhook(null, 'zwz_token_antigo_do_webhook')?.id, n.id, 'endereço antigo (só ?token=) cai neste número');
assert.equal(wa.numeroDoWebhook(n.id, 'zwz_token_antigo_do_webhook')?.id, n.id, 'e o endereço novo (?n=&token=) também');
assert.equal(wa.numeroDoWebhook(null, 'outro-token'), null);

// A tela vê o número sem nenhum segredo.
const tela = wa.formatarNumero(n, { comToken: true });
assert.equal(tela.provedor, 'wuzapi');
assert.equal(JSON.stringify(tela).includes('tok-da-instancia'), false);
assert.equal(tela.segredos.token, true);
assert.equal(tela.config.baseUrl, 'http://wuzapi:8080');

// Conversas e mensagens intactas e ligadas ao número.
assert.equal(db.prepare('SELECT COUNT(*) AS c FROM contacts').get().c, contatosAntes);
assert.equal(db.prepare('SELECT COUNT(*) AS c FROM messages').get().c, msgsAntes);
assert.equal(db.prepare('SELECT COUNT(*) AS c FROM contacts WHERE wa_numero_id = ?').get(n.id).c, contatosAntes, 'toda conversa existente ficou ligada ao número');
assert.equal(wa.numeroDoTelefone('5566900000002').id, n.id, 'a resposta sai pelo número');

// Mapa de JIDs trazido; o antigo fica como está (não se apaga nada).
assert.equal(wa.jidForPhone('5566900000001'), '556600000001@s.whatsapp.net');
assert.equal(wa.jidForPhone('123456789012345'), '123456789012345@lid');
assert.equal(db.prepare("SELECT phone FROM wa_lids WHERE lid = '777000111@lid'").get().phone, '5566900000001');
assert.equal(db.prepare('SELECT COUNT(*) AS c FROM whatsapp_jids').get().c, 2);

// Rodar de novo não duplica nada (a migração só vale para unidade sem números).
const { ehUnidadePrincipal } = await import('../server/db.mjs');
assert.ok(ehUnidadePrincipal());
await import('../server/wa-numeros.mjs');
assert.equal(wa.listarNumeros().length, 1);

console.log('✅ Migração da WuzAPI antiga para o número "WhatsApp principal" (sem novo QR, sem perder conversas).');
