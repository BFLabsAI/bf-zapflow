/**
 * Remoção do Baileys: banco antigo com `wa_jids` sobe sem perder o mapa de JIDs nem os contatos; quem tinha o
 * QR local como provedor ativo passa para a WuzAPI; o padrão sem Meta é a WuzAPI; nada instala nem usa o Baileys.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-whatsapp-baileys-removido.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 1) Migração do mapa de JIDs (banco antigo em memória, só com a tabela e um contato).
const { migrateJidTable } = await import('../server/whatsapp-jids.mjs');
const velho = new DatabaseSync(':memory:');
velho.exec('CREATE TABLE contacts (id TEXT PRIMARY KEY, name TEXT, phone TEXT)');
velho.exec("INSERT INTO contacts VALUES ('c1', 'Beto', '123456789012345')");
velho.exec('CREATE TABLE wa_jids (phone TEXT PRIMARY KEY, jid TEXT NOT NULL, updated_at TEXT NOT NULL)');
velho.exec("INSERT INTO wa_jids VALUES ('123456789012345', '123456789012345@lid', '2026-11-01'), ('5566999990002', '556699990002@s.whatsapp.net', '2026-11-02')");
assert.deepEqual(migrateJidTable(velho), { migrated: 2 });
const jids = velho.prepare('SELECT phone, jid, lid FROM whatsapp_jids ORDER BY phone').all().map((r) => ({ ...r }));
assert.deepEqual(jids, [
  { phone: '123456789012345', jid: '123456789012345@lid', lid: '123456789012345@lid' },
  { phone: '5566999990002', jid: '556699990002@s.whatsapp.net', lid: null },
]);
assert.equal(velho.prepare("SELECT name FROM sqlite_master WHERE name = 'wa_jids'").get(), undefined, 'tabela antiga removida');
assert.equal(velho.prepare('SELECT name FROM contacts').get().name, 'Beto', 'nenhum contato perdido');
assert.deepEqual(migrateJidTable(velho), { migrated: 0 }, 'rodar de novo não faz nada');

// 2) Provedor ativo salvo como QR local -> WuzAPI; o provedor removido some da lista.
const { setSetting } = await import('../server/db.mjs');
const { CONNECTION_GROUPS, getDecryptedConnectionConfig } = await import('../server/garimpo-system.mjs');
const { getActiveWhatsAppProvider } = await import('../server/whatsapp-dispatcher.mjs');
assert.equal(getActiveWhatsAppProvider(), 'wuzapi', 'padrão sem Meta configurada');
setSetting('garimpo_connections', { active: { whatsapp: 'baileys' }, providers: { whatsapp: { baileys: {}, evolution: { url: 'http://e' } } } });
getDecryptedConnectionConfig('whatsapp', 'wuzapi'); // qualquer leitura da configuração migra
assert.equal(getActiveWhatsAppProvider(), 'wuzapi');
assert.equal(getDecryptedConnectionConfig('whatsapp', 'evolution').url, 'http://e', 'os outros provedores ficam intactos');
const ids = CONNECTION_GROUPS.find((g) => g.id === 'whatsapp').provedores.map((p) => p.id);
assert.ok(ids.includes('wuzapi'));
assert.ok(!ids.includes('baileys'));

// 2b) Migrado sem credenciais da WuzAPI: a tela de Conexões avisa o que falta (some quando token e HMAC forem salvos).
const { registerSystemRoutes } = await import('../server/garimpo-system.mjs');
const rotas = {};
const appFalso = new Proxy({}, { get: (_t, metodo) => (caminho, ...handlers) => { if (metodo === 'get') rotas[caminho] = handlers.at(-1); } });
registerSystemRoutes(appFalso, { getWhatsAppStatus: () => ({ status: 'disconnected' }), getVoiceConfig: () => ({}), mcpToolsCount: 0 });
const resumoWhatsapp = () => {
  let out;
  rotas['/api/system/connections']({ get: () => 'localhost:4180', protocol: 'http' }, { json: (v) => (out = v) });
  return out.resumo.whatsapp;
};
assert.match(resumoWhatsapp().aviso, /WhatsApp agora usa WuzAPI: configure o token/);
setSetting('garimpo_connections', { active: { whatsapp: 'wuzapi' }, providers: { whatsapp: { wuzapi: { token: 'x', hmacSecret: 'y' } } }, migradoDoQrLocal: true });
assert.equal(resumoWhatsapp().aviso, undefined);

// 3) Nada no projeto instala ou cria a sessão do Baileys.
const pkg = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8') + fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8');
assert.ok(!/baileys/i.test(pkg), 'package.json e lockfile sem Baileys');
assert.ok(!fs.existsSync(path.join(ROOT, 'server', 'baileys.mjs')));
for (const f of fs.readdirSync(path.join(ROOT, 'server')).filter((n) => n.endsWith('.mjs'))) {
  assert.ok(!fs.readFileSync(path.join(ROOT, 'server', f), 'utf8').includes('baileys-auth'), `${f} não cria a pasta de sessão do Baileys`);
}

console.log('✅ Baileys removido: migração do mapa de JIDs, provedor padrão e dependências.');
