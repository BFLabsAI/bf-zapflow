// Busca de cliente pelo telefone do jeito que a pessoa digita ou cola:
// "(31) 96666-2222", "+55 31 9 6666-2222", "96666" ou só o final "2222".
// O telefone guardado é o do WhatsApp (com 55 e, em números antigos, sem o 9 da frente):
// a busca compara só os dígitos e aceita com ou sem o 9.

const so = (v: string) => v.replace(/\D/g, '');

/** Formas do telefone guardado em que a busca procura (com o 9 de celular antigo, se faltar). */
function formas(telefone: string): string[] {
  const d = so(telefone);
  const lista = [d];
  if (/^55[1-9][1-9][6-9]\d{7}$/.test(d)) lista.push(`${d.slice(0, 4)}9${d.slice(4)}`);
  if (/^[1-9][1-9][6-9]\d{7}$/.test(d)) lista.push(`${d.slice(0, 2)}9${d.slice(2)}`);
  return lista;
}

/** A busca parece um telefone (só números, espaços e + ( ) - .) e casa com este? */
export function telefoneCasaComBusca(telefone: string | null | undefined, busca: string): boolean {
  const texto = busca.trim();
  if (!telefone || !/^[\d\s+().-]+$/.test(texto)) return false;
  const d = so(texto);
  if (d.length < 3) return false;
  return formas(telefone).some((f) => f.includes(d));
}
