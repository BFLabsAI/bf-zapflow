/**
 * Confirmação de Pix: não passa do saldo, não confirma duas vezes e não marca
 * "confirmada" quando o pagamento não entra no lançamento (ex.: lançamento cancelado).
 *   node scripts/test-pix-confirmacao.mjs
 */
import assert from 'node:assert/strict';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const { api, stop } = await startTestServer();
const novaCobranca = async () => {
  const r = await api('/api/finance/v3/pix-charges', { method: 'POST', body: { pix_key: 'contato@empresa.com', amount: 100 } });
  assert.equal(r.status, 201, r.text);
  return r.json.charge;
};
const confirmar = (id, body = {}) => api(`/api/finance/v3/pix-charges/${id}/confirm`, { method: 'POST', body });

try {
  const c1 = await novaCobranca();
  assert.equal((await confirmar(c1.id, { amount: 150 })).status, 400, 'valor acima do saldo');
  assert.equal((await confirmar(c1.id)).status, 200, 'confirmação do valor cheio');
  assert.equal((await confirmar(c1.id, { amount: 100 })).status, 400, 'segunda confirmação da mesma cobrança');

  const c2 = await novaCobranca();
  await api(`/api/finance/v3/entries/${c2.entry_id}`, { method: 'DELETE' });
  const r = await confirmar(c2.id);
  assert.equal(r.status, 409, 'lançamento cancelado: a confirmação tem que falhar');
  const lista = await api('/api/finance/v3/pix-charges');
  const depois = lista.json.charges.find((c) => c.id === c2.id);
  assert.ok(depois, 'a cobrança aparece na lista');
  assert.notEqual(depois?.status, 'confirmed', 'a cobrança não pode ficar como confirmada');

  console.log('✅ Confirmação de Pix validada.');
} finally {
  stop();
}
