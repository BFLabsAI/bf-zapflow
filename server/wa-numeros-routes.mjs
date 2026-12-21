// Rotas dos números de WhatsApp da unidade (Conexões → WhatsApp).
import { unidadeAtualId } from './db.mjs';
import { ehDono } from './rede.mjs';
import { permissoesNaUnidade, temAcessoTotal } from './permissoes.mjs';
import {
  PROVEDORES,
  criarNumero,
  definirPadrao,
  editarNumero,
  formatarNumero,
  iniciarNumero,
  _comandoParaTeste,
  estadoDoProcesso,
  lerNumero,
  listarNumeros,
  pararNumero,
  removerNumero,
} from './wa-numeros.mjs';
import { atualizarEstado, conectarNumero, desconectarNumero, reaplicarRegistro, registrarRotaDoWebhook } from './wa-wuzapi.mjs';

const falhou = (res, r) => res.status(r.status || 400).json({ error: r.erro });
// O endereço do webhook leva o token: só para quem tem acesso total (ou o dono, ou integração).
// Pergunta à WuzAPI como estão os números dela antes de a tela receber a lista (no máximo 4s de espera).
const sinalDeVida = (n) => Promise.race([atualizarEstado(n).catch(() => {}), new Promise((r) => setTimeout(r, 4000).unref?.())]);
const veToken = (req) => req.authType !== 'session' || ehDono(req.authUser) || temAcessoTotal(req.permissoes || permissoesNaUnidade(req.authUser?.id, req.unidadeId));

export function registerNumerosRoutes(app) {
  registrarRotaDoWebhook(app);

  app.get('/api/whatsapp/numeros', async (req, res) => {
    await Promise.all(listarNumeros().filter((n) => n.provedor === 'wuzapi').map(sinalDeVida));
    const lista = listarNumeros(); // de novo: o telefone da conta conectada pode ter acabado de ser gravado
    // Provedor escondido (Baileys) só aparece para quem já tem um número com ele.
    const emUso = new Set(lista.map((n) => n.provedor));
    res.json({
      ok: true,
      numeros: lista.map((n) => formatarNumero(n, { comToken: veToken(req) })),
      provedores: PROVEDORES.filter((p) => !p.oculto || emUso.has(p.id)).map((p) => ({ id: p.id, nome: p.nome, resumo: p.resumo, oficial: p.oficial, recomendado: p.recomendado, qr: p.qr, ondePegar: p.ondePegar, campos: p.campos.map((c) => ({ id: c.id, rotulo: c.rotulo, secreto: Boolean(c.secreto), opcional: Boolean(c.opcional), exemplo: c.exemplo || '', dica: c.dica || '' })) })),
    });
  });

  app.post('/api/whatsapp/numeros', (req, res) => {
    const r = criarNumero(req.body || {});
    if (r.erro) return falhou(res, r);
    res.json({ ok: true, numero: formatarNumero(r.numero, { comToken: veToken(req) }) });
  });

  app.patch('/api/whatsapp/numeros/:id', async (req, res) => {
    const r = await editarNumero(req.params.id, req.body || {});
    if (r.erro) return falhou(res, r);
    // WuzAPI: URL, token ou segredo novos valem já (o webhook é registrado de novo, sem novo QR).
    const reg = r.numero.provedor === 'wuzapi' ? await reaplicarRegistro(r.numero) : null;
    res.json({ ok: true, numero: formatarNumero(lerNumero(r.numero.id), { comToken: veToken(req) }), aviso: reg?.ok === false ? reg.aviso : undefined });
  });

  app.post('/api/whatsapp/numeros/:id/padrao', (req, res) => {
    const n = lerNumero(req.params.id);
    if (!n) return res.status(404).json({ error: 'Número não encontrado.' });
    definirPadrao(n.id);
    res.json({ ok: true });
  });

  app.post('/api/whatsapp/numeros/:id/conectar', async (req, res) => {
    const n = lerNumero(req.params.id);
    if (!n) return res.status(404).json({ error: 'Número não encontrado.' });
    if (n.provedor === 'baileys') iniciarNumero(unidadeAtualId(), n.id);
    // WuzAPI: registra o webhook, liga a sessão e espera o QR (ou a conexão) por alguns segundos.
    const r = n.provedor === 'wuzapi' ? await conectarNumero(n) : null;
    const numero = formatarNumero(lerNumero(n.id), { comToken: veToken(req) });
    if (r && r.ok === false) return res.status(502).json({ ok: false, error: r.error || 'A WuzAPI não respondeu.', numero });
    res.json({ ok: true, numero });
  });

  app.post('/api/whatsapp/numeros/:id/desconectar', async (req, res) => {
    const n = lerNumero(req.params.id);
    if (!n) return res.status(404).json({ error: 'Número não encontrado.' });
    // WuzAPI: desconectar derruba a conexão; apagarSessao desvincula o aparelho (o próximo acesso pede QR).
    const r = n.provedor === 'wuzapi' ? await desconectarNumero(n, { logout: Boolean(req.body?.apagarSessao) }) : null;
    if (!r) await pararNumero(unidadeAtualId(), n.id, { apagarSessao: Boolean(req.body?.apagarSessao) });
    const numero = formatarNumero(lerNumero(n.id), { comToken: veToken(req) });
    if (r && r.ok === false) return res.status(502).json({ ok: false, error: r.error || 'A WuzAPI não respondeu.', numero });
    res.json({ ok: true, numero });
  });

  // Só existe nos testes com o WhatsApp de mentira (scripts/lib/wa-worker-falso.mjs).
  if (process.env.NODE_ENV === 'test' && process.env.ZAPFLOW_WA_WORKER) {
    app.post('/api/_teste/wa/:id', async (req, res) => {
      const r = await _comandoParaTeste(unidadeAtualId(), req.params.id, req.body || {}, Number(req.body?.prazoMs) || 2000);
      res.json({ ...r, estado: estadoDoProcesso(unidadeAtualId(), req.params.id) });
    });
  }

  app.delete('/api/whatsapp/numeros/:id', async (req, res) => {
    const r = await removerNumero(req.params.id);
    if (r.erro) return falhou(res, r);
    res.json({ ok: true });
  });
}
