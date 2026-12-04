// Telefones e identificadores do WhatsApp (JID/LID) em um lugar só, para o mesmo cliente não virar
// dois contatos conforme o provedor escreve o número.

export const digitsOnly = (v) => String(v ?? '').replace(/\D/g, '');

/**
 * Interpreta um número ou JID do WhatsApp.
 *  - 'phone': telefone de verdade (dígitos puros, "@s.whatsapp.net" ou "@c.us"; sufixo ":dispositivo" é ignorado)
 *  - 'lid': identificador interno ("@lid"), que NÃO é telefone mesmo sendo feito de dígitos
 *  - 'group' / 'broadcast': grupo, status, lista de transmissão ou canal
 * @returns {{ kind: 'phone' | 'lid' | 'group' | 'broadcast' | 'unknown', id: string }}
 */
export function parseWhatsAppId(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { kind: 'unknown', id: '' };
  const at = text.indexOf('@');
  if (at === -1) {
    if (/-group$/i.test(text)) return { kind: 'group', id: text };
    const d = digitsOnly(text);
    return d ? { kind: 'phone', id: d } : { kind: 'unknown', id: '' };
  }
  const user = text.slice(0, at).split(':')[0];
  const domain = text.slice(at + 1).toLowerCase();
  if (domain === 'lid') return { kind: 'lid', id: digitsOnly(user) };
  if (domain === 'g.us') return { kind: 'group', id: user };
  if (domain === 'broadcast' || domain === 'newsletter') return { kind: 'broadcast', id: user };
  if (domain === 's.whatsapp.net' || domain === 'c.us') {
    const d = digitsOnly(user);
    return d ? { kind: 'phone', id: d } : { kind: 'unknown', id: '' };
  }
  return { kind: 'unknown', id: '' };
}

export const isLid = (raw) => parseWhatsAppId(raw).kind === 'lid';

/**
 * Celular brasileiro antigo (55 + DDD + 8 dígitos começando em 6-9) ganha o 9º dígito:
 * 556699990000 -> 5566999990000. Fixo (começa em 2-5) e números de outros países ficam como estão.
 */
export function addBrazilianNinthDigit(digits) {
  const d = digitsOnly(digits);
  if (d.length === 12 && d.startsWith('55') && /^[6-9]/.test(d.slice(4))) return `${d.slice(0, 4)}9${d.slice(4)}`;
  return d;
}

/**
 * Forma única de guardar e comparar telefones: só dígitos, com o 9º dígito de celular BR.
 * Para um LID devolve os dígitos do LID sem mexer (ele não é telefone: use parseWhatsAppId para saber).
 */
export function normalizePhone(raw) {
  const { kind, id } = parseWhatsAppId(raw);
  if (kind === 'phone') return addBrazilianNinthDigit(id);
  if (kind === 'lid') return id;
  return '';
}

/**
 * As formas com e sem o 9º dígito de um celular BR (contatos antigos foram salvos sem ele).
 * Primeiro vem a forma normalizada.
 */
export function phoneVariants(raw) {
  const norm = normalizePhone(raw);
  if (!norm) return [];
  const variants = [norm];
  if (norm.length === 13 && norm.startsWith('55') && norm[4] === '9' && /^[6-9]/.test(norm.slice(5))) variants.push(norm.slice(0, 4) + norm.slice(5));
  return variants;
}

/** Primeiro candidato que é telefone de verdade (ignora LID, grupo e vazio); '' se nenhum. */
export function firstPhone(...candidates) {
  for (const c of candidates) {
    const p = parseWhatsAppId(c);
    if (p.kind === 'phone') return addBrazilianNinthDigit(p.id);
  }
  return '';
}
