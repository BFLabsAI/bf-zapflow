/**
 * Campo de mensagem da conversa, do jeito que uma pessoa usa (achados do teste com cliques reais, 08/12/2026):
 * - Abre em "WhatsApp real": quem responde o cliente não grava a resposta como se fosse o cliente ("Simular cliente").
 * - Texto escrito para a Mariana não fica no campo quando se abre a conversa do Carlos (volta quando se volta para ela).
 * - Trocar de conversa volta para "WhatsApp real".
 * - Enter duas vezes rápido: a segunda é ignorada enquanto a primeira sai.
 * - Texto enviado sai do campo, ou do rascunho se a pessoa trocou de conversa enquanto enviava (não é mandado de novo).
 *   node scripts/test-conversa-rascunhos.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { carregarTs } from './lib/carregar-ts.mjs';

const { MODO_PADRAO, trocarConversa, depoisDeEnviar, criarTrava } = await carregarTs('src/lib/rascunhos.ts');

assert.equal(MODO_PADRAO, 'human', 'o campo abre respondendo o cliente de verdade');

// Escreve para a Mariana e abre o Carlos: o campo fica vazio e o texto fica guardado com a Mariana.
let r = trocarConversa({}, 'mariana', 'Mariana, seu exame deu alterado, me liga', 'carlos');
assert.equal(r.texto, '', 'o texto da Mariana não vai para o campo do Carlos');
assert.equal(r.modo, 'human');
assert.equal(r.rascunhos.mariana, 'Mariana, seu exame deu alterado, me liga');
// Volta para a Mariana: o rascunho volta.
r = trocarConversa(r.rascunhos, 'carlos', '', 'mariana');
assert.equal(r.texto, 'Mariana, seu exame deu alterado, me liga');
assert.equal(r.rascunhos.mariana, undefined, 'o rascunho aberto sai da gaveta (está no campo)');
// Apagou tudo e trocou: não fica rascunho vazio nem só de espaços.
r = trocarConversa({ mariana: 'velho' }, 'mariana', '   ', 'carlos');
assert.equal(r.rascunhos.mariana, undefined);
// Primeira conversa aberta (nenhuma antes).
assert.deepEqual(trocarConversa({}, '', '', 'carlos'), { rascunhos: {}, texto: '', modo: 'human' });

// Enviou e continuou na conversa: o campo limpa.
let d = depoisDeEnviar({}, { enviadoPara: 'mariana', textoEnviado: 'oi', conversaAberta: 'mariana', textoAtual: 'oi' });
assert.equal(d.texto, '');
// Enviou e já começou a escrever outra coisa: o novo texto fica.
d = depoisDeEnviar({}, { enviadoPara: 'mariana', textoEnviado: 'oi', conversaAberta: 'mariana', textoAtual: 'oi, tudo bem?' });
assert.equal(d.texto, 'oi, tudo bem?');
// Trocou para o Carlos enquanto enviava: o texto da Mariana tinha ido para o rascunho dela e sai de lá.
r = trocarConversa({}, 'mariana', 'oi', 'carlos');
d = depoisDeEnviar(r.rascunhos, { enviadoPara: 'mariana', textoEnviado: 'oi', conversaAberta: 'carlos', textoAtual: 'fala Carlos' });
assert.equal(d.rascunhos.mariana, undefined, 'voltar para a Mariana não traz a mensagem já enviada');
assert.equal(d.texto, 'fala Carlos', 'o que se escreve para o Carlos não é apagado');

// Trava: segunda tentativa enquanto a primeira está saindo é recusada.
const trava = criarTrava();
assert.equal(trava.pegar(), true);
assert.equal(trava.pegar(), false, 'Enter de novo enquanto envia: ignorado');
trava.soltar();
assert.equal(trava.pegar(), true, 'depois de enviar, a próxima mensagem sai normal');

// A tela usa tudo isso (conferido no código).
const app = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
assert.match(app, /useState<ModoEnvio>\(MODO_PADRAO\)/, 'campo abre em WhatsApp real');
assert.match(app, /if \(!travaEnvioRef\.current\.pegar\(\)\) return;/, 'envio usa a trava');
assert.equal((app.match(/travaEnvioRef\.current\.soltar\(\)/g) || []).length, 2, 'a trava é solta na nota e na mensagem');
assert.match(app, /trocarConversa\(rascunhosRef\.current, conversaDoCampoRef\.current, composerTextRef\.current, selectedContactId\)/);
assert.doesNotMatch(app, /setComposerText\(\(cur\) => \(cur === text \? '' : cur\)\)/, 'limpeza depois do envio passa por depoisDeEnviar');

console.log('Rascunho por conversa, modo padrão e trava de envio: ok');
