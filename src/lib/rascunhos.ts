// Campo de mensagem da conversa: cada cliente tem o seu rascunho (como no WhatsApp).
// O texto escrito para um cliente nunca fica no campo quando se abre outra conversa,
// e trocar de conversa volta para "WhatsApp real" (o modo de teste não passa de um cliente para outro).

export type ModoEnvio = 'human' | 'simulate_client' | 'nota';
export type Rascunhos = Record<string, string>;

/** Modo com que o campo abre: resposta de verdade ao cliente. "Simular cliente" é só para testar. */
export const MODO_PADRAO: ModoEnvio = 'human';

/** Guarda o que estava escrito para `de` e devolve o rascunho de `para`. */
export function trocarConversa(rascunhos: Rascunhos, de: string, textoAtual: string, para: string) {
  const proximos = { ...rascunhos };
  if (de) {
    if (textoAtual.trim()) proximos[de] = textoAtual;
    else delete proximos[de];
  }
  const texto = (para && proximos[para]) || '';
  if (para) delete proximos[para];
  return { rascunhos: proximos, texto, modo: MODO_PADRAO };
}

/**
 * Mensagem salva: some do campo (se a conversa ainda é a mesma e ninguém começou outro texto)
 * ou do rascunho guardado (se a pessoa trocou de conversa enquanto enviava). Assim o texto
 * enviado não volta para o campo e não é mandado de novo.
 */
export function depoisDeEnviar(
  rascunhos: Rascunhos,
  { enviadoPara, textoEnviado, conversaAberta, textoAtual }: { enviadoPara: string; textoEnviado: string; conversaAberta: string; textoAtual: string },
) {
  const proximos = { ...rascunhos };
  if (proximos[enviadoPara] === textoEnviado) delete proximos[enviadoPara];
  const texto = conversaAberta === enviadoPara && textoAtual === textoEnviado ? '' : textoAtual;
  return { rascunhos: proximos, texto };
}

/** Uma coisa de cada vez: Enter duas vezes rápido não manda a mesma mensagem duas vezes. */
export function criarTrava() {
  let ocupada = false;
  return {
    pegar() {
      if (ocupada) return false;
      ocupada = true;
      return true;
    },
    soltar() {
      ocupada = false;
    },
    get ocupada() {
      return ocupada;
    },
  };
}
