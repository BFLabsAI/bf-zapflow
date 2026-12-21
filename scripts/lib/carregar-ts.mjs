// Carrega um arquivo .ts da tela (src/lib) nos testes, sem navegador: o esbuild (que vem com o Vite)
// tira os tipos e o Node importa o resultado. Serve para arquivos sem import de outros arquivos.
import fs from 'node:fs';
import { transformSync } from 'esbuild';

export async function carregarTs(caminho) {
  const fonte = fs.readFileSync(new URL(`../../${caminho}`, import.meta.url), 'utf8');
  const { code } = transformSync(fonte, { loader: 'ts', format: 'esm', target: 'node22' });
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}
