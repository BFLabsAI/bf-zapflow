/**
 * Todo envio (texto e áudio) passa pelo provedor ativo e devolve o mesmo formato
 * { sent, provider, official, messageId?, reason? }. Antes, propostas, pedidos de compra,
 * agenda, MCP e áudio chamavam um provedor direto e falhavam com outro provedor.
 *   node scripts/test-whatsapp-envio-unico.mjs
 */
import assert from 'node:assert/strict';
import { startTestServer } from './lib/servidor-de-teste.mjs';
import { startFakeGateway, ativarGatewayFalso } from './lib/gateway-falso.mjs';

const gw = await startFakeGateway();
const { api, stop } = await startTestServer();

try {
  const ativo = await ativarGatewayFalso(api, gw.url);
  assert.equal(ativo.status, 200, 'provedor cadastrado');

  const contato = (await api('/api/contacts', { method: 'POST', body: { name: 'Rita', phone: '5566900000101' } })).json;

  // Texto do atendente
  const envio = await api(`/api/contacts/${contato.id}/send`, { method: 'POST', body: { text: 'Olá, Rita!' } });
  assert.equal(envio.json.sent, true);
  assert.equal(envio.json.provider, 'evolution');
  assert.equal(envio.json.official, false);
  assert.equal(envio.json.waMessageId, 'FAKE1', 'id da mensagem devolvido pelo gateway');
  assert.equal(envio.json.sentViaWhatsApp, true, 'alias antigo mantido para o front');

  // O envio manual grava o id do WhatsApp na mensagem (o eco dela, mesmo após reiniciar, é reconhecido)
  const msgs = (await api(`/api/contacts/${contato.id}/messages`)).json;
  assert.equal(msgs.find((m) => m.id === envio.json.messageId).wa_id, 'FAKE1', 'wa_id gravado no envio manual');

  // Mesmo número escrito de outro jeito (máscara) é o mesmo contato
  const dup = await api('/api/contacts', { method: 'POST', body: { name: 'Rita 2', phone: '+55 (66) 90000-0101' } });
  assert.equal(dup.status, 400, 'contato duplicado recusado');
  const dupCliente = await api('/api/customers', { method: 'POST', body: { name: 'Rita 3', phone: '5566900000101' } });
  assert.equal(dupCliente.status, 409, 'cliente duplicado recusado');

  // Proposta: antes dava 409 para qualquer provedor que não fosse o do QR local
  const prop = (await api('/api/proposals', { method: 'POST', body: { contact_id: contato.id, title: 'Proposta', content_md: 'Valor: R$ 100', amount: 100 } })).json.proposal;
  const enviada = await api(`/api/proposals/${prop.id}/send`, { method: 'POST' });
  assert.equal(enviada.status, 200, enviada.text);
  assert.equal(enviada.json.sent, true);
  assert.ok(gw.requests.some((r) => r.body.text === 'Valor: R$ 100'), 'a proposta saiu pelo gateway ativo');

  // Áudio: provedor sem áudio devolve sent:false com motivo claro, sem erro 500
  const audio = await api(`/api/contacts/${contato.id}/audio-upload`, { method: 'POST', body: { dataUrl: 'data:audio/ogg;base64,T2dnUw==' } });
  assert.equal(audio.status, 200, audio.text);
  assert.equal(audio.json.wa.sent, false);
  assert.equal(audio.json.wa.provider, 'evolution');
  assert.match(audio.json.wa.reason, /áudio/);

  console.log('✅ Envios de texto e áudio passam pelo provedor ativo, com resultado único.');
} finally {
  stop();
  gw.stop();
}
