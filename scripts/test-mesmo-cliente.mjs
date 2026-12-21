/**
 * O mesmo cliente não vira dois (achados do teste com cliques reais, 08/12/2026):
 * - Telefone: cadastro na mão "31 96666-2222" e a mensagem do WhatsApp "5531966662222" são a mesma pessoa;
 *   número antigo que o WhatsApp entrega sem o 9 ("553177773333") também. Cadastro repetido com outro formato: 409.
 *   Telefone curto ("123"): recusado.
 * - Pedidos: duas clientes "Ana Paula" não veem os pedidos uma da outra na ficha. Pedido antigo sem vínculo
 *   continua aparecendo pelo nome quando só há uma pessoa com aquele nome.
 * - Envio repetido: a mesma mensagem do atendente para o mesmo cliente em poucos segundos sai uma vez só.
 *   node scripts/test-mesmo-cliente.mjs
 */
import assert from 'node:assert/strict';
import { startTestServer } from './lib/servidor-de-teste.mjs';
import { variantesDoTelefone, telefoneParaGuardar } from '../server/telefone.mjs';

// Regras do telefone, sem servidor.
assert.equal(telefoneParaGuardar('(31) 96666-2222'), '5531966662222');
assert.equal(telefoneParaGuardar('031 96666-2222'), '5531966662222', 'zero da operadora');
assert.equal(telefoneParaGuardar('+1 415 555 0123'), '14155550123', 'quem pôs + escolheu o país');
assert.equal(telefoneParaGuardar('5531966662222'), '5531966662222');
assert.ok(variantesDoTelefone('553177773333').includes('5531977773333'), 'sem o 9 acha com o 9');
assert.ok(variantesDoTelefone('31977773333').includes('553177773333'), 'com o 9 e sem 55 acha sem o 9 com 55');
assert.ok(!variantesDoTelefone('553132221111').includes('5531932221111'), 'fixo (começa com 2 a 5) não ganha 9');

const { api, base, stop } = await startTestServer();
const ok = async (p, init) => {
  const r = await api(p, init);
  assert.ok(r.status < 300, `${init?.method || 'GET'} ${p} → ${r.status} ${r.text}`);
  return r.json;
};
const contatos = async () => {
  const j = (await api('/api/contacts')).json;
  return Array.isArray(j) ? j : j.contacts || [];
};
try {
  await ok('/api/settings/auto-reply', { method: 'POST', body: { enabled: false } });
  const info = (await api('/api/whatsapp/webhook-info')).json;
  const url = `${base}${info.path}${info.path.includes('?') ? '&' : '?'}token=${encodeURIComponent(info.token)}`;
  let n = 0;
  const chega = async (tel, nome, texto) => {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: tel, profile: { name: nome } }], messages: [{ from: tel, id: `wamid.mesmo.${++n}`, text: { body: texto } }] } }] }] }),
    });
    assert.equal(r.status, 200);
  };

  // Cadastrada na mão sem o 55; depois manda mensagem pelo WhatsApp.
  const joana = await ok('/api/customers', { method: 'POST', body: { name: 'Joana', phone: '31 96666-2222' } });
  assert.equal(joana.phone, '5531966662222', 'guardado no formato do WhatsApp');
  await chega('5531966662222', 'Joana Zap', 'Oi, sou a Joana!');
  const joanas = (await contatos()).filter((c) => String(c.phone).endsWith('66662222'));
  assert.equal(joanas.length, 1, 'a mensagem caiu na Joana cadastrada');
  assert.equal(joanas[0].name, 'Joana', 'o nome da equipe fica');

  // Mesmo telefone em outro formato no cadastro: recusado, com o nome de quem já tem.
  for (const tel of ['(31) 96666-2222', '+55 31 96666-2222', '5531966662222', '31 6666-2222']) {
    const r = await api('/api/customers', { method: 'POST', body: { name: 'Joana de novo', phone: tel } });
    assert.equal(r.status, 409, `${tel} → ${r.status}`);
    assert.match(r.json.error, /Joana/);
  }
  // Pela API antiga também.
  assert.equal((await api('/api/contacts', { method: 'POST', body: { name: 'Joana API', phone: '31966662222' } })).status, 409);
  // Telefone curto.
  assert.equal((await api('/api/customers', { method: 'POST', body: { name: 'Curto', phone: '123' } })).status, 400);

  // Número antigo: cadastrado com o 9, o WhatsApp entrega sem o 9.
  const bia = await ok('/api/customers', { method: 'POST', body: { name: 'Bia', phone: '31 97777-3333' } });
  await chega('553177773333', 'Bia', 'Oi');
  const depois = (await contatos()).filter((c) => String(c.phone).endsWith('77773333'));
  assert.equal(depois.length, 1, 'sem o 9 é a mesma pessoa');
  assert.equal(depois[0].id, bia.id);
  assert.equal(depois[0].phone, '553177773333', 'o telefone passa a ser o que o WhatsApp usa (a resposta sai por ele)');
  await chega('5531977773333', 'Bia', 'Oi de novo');
  const bias = (await contatos()).filter((c) => String(c.phone).endsWith('77773333'));
  assert.equal(bias.length, 1, 'com o 9 de novo: continua a mesma pessoa');
  assert.equal(bias[0].id, bia.id);
  const msgsBia = (await api(`/api/contacts/${bia.id}/messages`)).json;
  assert.equal((Array.isArray(msgsBia) ? msgsBia : msgsBia.messages).filter((m) => m.sender === 'client').length, 2);

  // Duas "Ana Paula": o pedido de uma não aparece na ficha da outra.
  const a1 = await ok('/api/customers', { method: 'POST', body: { name: 'Ana Paula', phone: '31955551111' } });
  const a2 = await ok('/api/customers', { method: 'POST', body: { name: 'ana paula ', phone: '31955552222' } });
  await ok('/api/orders', { method: 'POST', body: { contact_id: a1.id, item_name: 'Limpeza de pele', total_amount: 250 } });
  await ok('/api/orders', { method: 'POST', body: { customer_name: 'Ana Paula', item_name: 'Avulso sem vínculo', total_amount: 90 } });
  const f1 = await ok(`/api/customers/${a1.id}/360`);
  const f2 = await ok(`/api/customers/${a2.id}/360`);
  assert.deepEqual(f1.orders.map((o) => o.item_name), ['Limpeza de pele'], 'a 1ª vê só o pedido dela');
  assert.equal(f2.orders.length, 0, 'a 2ª não vê pedido de ninguém');
  // Nome único: pedido antigo sem vínculo continua na ficha.
  const bruno = await ok('/api/customers', { method: 'POST', body: { name: 'Bruno Único', phone: '31955553333' } });
  await ok('/api/orders', { method: 'POST', body: { customer_name: 'Bruno Único', item_name: 'Pedido antigo', total_amount: 40 } });
  assert.deepEqual((await ok(`/api/customers/${bruno.id}/360`)).orders.map((o) => o.item_name), ['Pedido antigo']);

  // Envio repetido (Enter duas vezes, clique duplo, rede lenta).
  const enviar = (texto) => api(`/api/contacts/${joana.id}/send`, { method: 'POST', body: { text: texto, mode: 'human' } });
  const [e1, e2] = await Promise.all([enviar('Seu horário é amanhã às 9h'), enviar('Seu horário é amanhã às 9h')]);
  assert.equal(e1.status, 200);
  assert.equal(e2.status, 200);
  assert.equal([e1.json.repetida, e2.json.repetida].filter(Boolean).length, 1, 'uma das duas foi reconhecida como repetida');
  await enviar('Qualquer dúvida me chama');
  const humanas = ((await api(`/api/contacts/${joana.id}/messages`)).json.messages || (await api(`/api/contacts/${joana.id}/messages`)).json).filter((m) => m.sender === 'human');
  assert.deepEqual(humanas.map((m) => m.body), ['Seu horário é amanhã às 9h', 'Qualquer dúvida me chama'], 'a repetida não foi salva nem enviada');

  console.log('Mesmo cliente (telefone, homônimas, envio repetido): ok');
} finally {
  await stop();
}

// Busca na tela pelo telefone: formatado, colado, com o 9 que o WhatsApp tirou.
const { carregarTs } = await import('./lib/carregar-ts.mjs');
const { telefoneCasaComBusca } = await carregarTs('src/lib/busca-telefone.ts');
assert.equal(telefoneCasaComBusca('5531966662222', '(31) 96666-2222'), true, 'colando formatado');
assert.equal(telefoneCasaComBusca('5531966662222', '+55 31 9 6666-2222'), true);
assert.equal(telefoneCasaComBusca('553166662222', '96666'), true, 'guardado sem o 9, buscado com o 9');
assert.equal(telefoneCasaComBusca('553166662222', '31 96666-2222'), true);
assert.equal(telefoneCasaComBusca('553132221111', '932221111'), false, 'fixo não ganha 9');
assert.equal(telefoneCasaComBusca('5531966662222', 'Joana'), false, 'texto não é telefone');
assert.equal(telefoneCasaComBusca('5531966662222', '22'), false, 'dois dígitos é pouco');
console.log('Busca pelo telefone: ok');
