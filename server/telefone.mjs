// Telefone do cliente: o mesmo celular brasileiro aparece de vários jeitos.
// - Cadastro na mão: "31 96666-2222" (sem o 55).
// - WhatsApp: "5531966662222" (sempre com o país).
// - WhatsApp de número antigo: "553166662222" (sem o 9 da frente).
// Sem isso, a cliente cadastrada na mão virava outro cadastro na primeira mensagem.

export const digitos = (v) => String(v ?? '').replace(/\D/g, '');

const DDD = /^[1-9][1-9]$/;

/** Parte nacional (DDD + número) de um telefone brasileiro, ou null se não parece um. */
function nacional(d) {
  if (d.startsWith('55') && (d.length === 12 || d.length === 13) && DDD.test(d.slice(2, 4))) return d.slice(2);
  if ((d.length === 10 || d.length === 11) && DDD.test(d.slice(0, 2))) return d;
  return null;
}

/**
 * Como guardar o telefone digitado no cadastro: no formato do WhatsApp (55 + DDD + número).
 * Quem começa com "+" escolheu o país: fica como digitou. "0 31 ..." (com o zero da operadora) também vale.
 */
export function telefoneParaGuardar(bruto) {
  const texto = String(bruto ?? '').trim();
  let d = digitos(texto);
  if (texto.startsWith('+')) return d;
  if (/^0[1-9][1-9]/.test(d) && (d.length === 11 || d.length === 12)) d = d.slice(1);
  if ((d.length === 10 || d.length === 11) && DDD.test(d.slice(0, 2))) return `55${d}`;
  return d;
}

/** Telefone curto demais para ser de alguém (ex.: "123"). */
export function telefoneIncompleto(bruto) {
  return digitos(bruto).length < 10;
}

/** Todas as formas em que este telefone pode estar guardado (com e sem 55, com e sem o 9 do celular). */
export function variantesDoTelefone(bruto) {
  const d = digitos(bruto);
  if (!d) return [];
  const formas = new Set([d]);
  const n = nacional(d);
  if (n) {
    const ddd = n.slice(0, 2);
    const numero = n.slice(2);
    const numeros = [numero];
    // Celular: 9 + 8 dígitos. O WhatsApp de números antigos ainda entrega sem o 9 (e vice-versa).
    if (numero.length === 9 && numero[0] === '9' && /[6-9]/.test(numero[1])) numeros.push(numero.slice(1));
    if (numero.length === 8 && /[6-9]/.test(numero[0])) numeros.push(`9${numero}`);
    for (const x of numeros) {
      formas.add(ddd + x);
      formas.add(`55${ddd}${x}`);
    }
  }
  return [...formas];
}

/**
 * O contato deste telefone, em qualquer das formas. A forma exata vem primeiro;
 * depois, o cadastro mais antigo (é o que a equipe já conhece).
 */
export function contatoPorTelefone(db, telefone, colunas = '*') {
  const d = digitos(telefone);
  if (!d) return null;
  const exato = db.prepare(`SELECT ${colunas} FROM contacts WHERE phone = ?`).get(d);
  if (exato) return exato;
  const formas = variantesDoTelefone(d).filter((x) => x !== d);
  if (!formas.length) return null;
  return db.prepare(`SELECT ${colunas} FROM contacts WHERE phone IN (${formas.map(() => '?').join(', ')}) ORDER BY created_at LIMIT 1`).get(...formas) || null;
}
