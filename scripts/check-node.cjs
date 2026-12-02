// Roda antes do `npm install` / `npm ci` (preinstall).
// O ZapFlow usa o SQLite embutido do Node (node:sqlite), que só funciona sem flag a partir do Node 22.13.
// Escrito sem sintaxe moderna de propósito: precisa rodar até em Node antigo para conseguir avisar.
'use strict';

var MINIMO = [22, 13, 0];

function versao(texto) {
  return String(texto || '')
    .replace(/^v/, '')
    .split('.')
    .map(function (n) { return parseInt(n, 10) || 0; });
}

function atende(atual, minimo) {
  for (var i = 0; i < 3; i++) {
    if ((atual[i] || 0) > minimo[i]) return true;
    if ((atual[i] || 0) < minimo[i]) return false;
  }
  return true;
}

function main() {
  var atual = process.versions.node;
  if (atende(versao(atual), MINIMO)) return;
  var windows = process.platform === 'win32';
  var linhas = [
    '',
    '  ✖ Node.js ' + atual + ' é antigo demais para o ZapFlow.',
    '    Precisa do Node.js ' + MINIMO.join('.') + ' ou mais novo (recomendado: a versão LTS).',
    '',
    '    Como resolver:',
    windows
      ? '    • Rode o instalador do ZapFlow: powershell -ExecutionPolicy Bypass -File instalar.ps1'
      : '    • Rode o instalador do ZapFlow: ./instalar.sh',
    '      Ele atualiza o Node sozinho e depois instala o ZapFlow.',
    '    • Ou baixe o Node LTS em https://nodejs.org, feche e abra o terminal, e rode de novo.',
    '',
  ];
  console.error(linhas.join('\n'));
  process.exit(1);
}

if (require.main === module) main();
module.exports = { versao: versao, atende: atende, MINIMO: MINIMO };
