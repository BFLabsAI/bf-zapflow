// Gateway HTTP de WhatsApp falso (estilo Evolution API) para os testes: registra o que recebe
// e devolve um id de mensagem. Nenhuma chamada sai da máquina.
import http from 'node:http';

export async function startFakeGateway({ delayMs = 0 } = {}) {
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(raw || '{}');
      } catch {}
      requests.push({ method: req.method, url: req.url, body });
      n += 1;
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ key: { id: `FAKE${n}` } }));
      }, delayMs);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, requests, stop: () => server.close() };
}

/** Cadastra e ativa o gateway falso como provedor Evolution no servidor de teste. */
export async function ativarGatewayFalso(api, url) {
  return api('/api/system/connections/whatsapp/evolution', {
    method: 'POST',
    body: { fields: { url, apiKey: 'chave-de-teste', instancia: 'teste' }, activate: true },
  });
}
