// Cada aba do navegador fica na unidade que ela está mostrando.
//
// O servidor escolhe a unidade pelo cabeçalho x-zapflow-unidade e, sem ele, pelo cookie.
// O cookie é um só para todas as abas: com a aba A na Unidade principal e a aba B na Filial,
// um cliente cadastrado na aba A ia parar na Filial. Agora a aba guarda a unidade dela
// (sessionStorage é por aba) e manda o cabeçalho em todo pedido para /api.
// Quando a pessoa volta para uma aba, o cookie passa a ser o dela (fotos, áudios e downloads,
// que não passam pelo fetch, também vêm da unidade certa).

export const CABECALHO_UNIDADE = 'x-zapflow-unidade';
export const CHAVE_UNIDADE_DA_ABA = 'zf-unidade-da-aba';
const COOKIE_UNIDADE = 'zapflow_unidade';

type Armazem = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function armazem(): Armazem | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function unidadeDaAba(guardado: Armazem | null = armazem()): string {
  try {
    return guardado?.getItem(CHAVE_UNIDADE_DA_ABA) || '';
  } catch {
    return '';
  }
}

export function guardarUnidadeDaAba(id: string | null | undefined, guardado: Armazem | null = armazem()) {
  try {
    if (id) guardado?.setItem(CHAVE_UNIDADE_DA_ABA, id);
    else guardado?.removeItem(CHAVE_UNIDADE_DA_ABA);
  } catch {}
}

/** Pedido do próprio ZapFlow para a API (não vale para sites de fora nem para arquivos da tela). */
export function ehPedidoDaApi(url: string, origem: string): boolean {
  try {
    const u = new URL(url, origem);
    return u.origin === origem && u.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

/** A unidade guardada deixou de valer (arquivada, ou outra pessoa entrou nesta aba). */
export function unidadeRecusada(status: number, corpo: { code?: string; error?: string } | null): boolean {
  if (status === 403 && corpo?.code === 'UNIDADE_SEM_ACESSO') return true;
  return status === 404 && /Unidade não encontrada ou arquivada/.test(String(corpo?.error || ''));
}

/**
 * Embrulha um fetch: pedido para /api sai com a unidade da aba. Se a unidade foi recusada,
 * a aba esquece dela e o pedido é feito de novo sem o cabeçalho (cai no cookie, como antes).
 */
export function fetchComUnidade(fetchOriginal: typeof fetch, origem: string, guardado: Armazem | null = armazem()): typeof fetch {
  return async (entrada, init) => {
    const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
    const id = unidadeDaAba(guardado);
    if (!id || !ehPedidoDaApi(url, origem)) return fetchOriginal(entrada, init);
    const base = new Headers(init?.headers || (entrada instanceof Request ? entrada.headers : undefined));
    if (base.has(CABECALHO_UNIDADE)) return fetchOriginal(entrada, init);
    const comCabecalho = new Headers(base);
    comCabecalho.set(CABECALHO_UNIDADE, id);
    // Corpo que é stream só pode ser lido uma vez: guarda uma cópia para poder repetir.
    const repetivel = entrada instanceof Request ? entrada.clone() : null;
    const resposta = await fetchOriginal(entrada, { ...init, headers: comCabecalho });
    if (resposta.status !== 403 && resposta.status !== 404) return resposta;
    const corpo = await resposta.clone().json().catch(() => null);
    if (!unidadeRecusada(resposta.status, corpo)) return resposta;
    guardarUnidadeDaAba(null, guardado);
    return fetchOriginal(repetivel || entrada, { ...init, headers: base });
  };
}

function unidadeDoCookie(): string {
  const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE_UNIDADE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : '';
}

let instalado = false;

/** Liga tudo uma vez, no começo da tela. */
export function instalarUnidadeDaAba() {
  if (instalado || typeof window === 'undefined') return;
  instalado = true;
  window.fetch = fetchComUnidade(window.fetch.bind(window), window.location.origin);
  // Voltou para esta aba e outra trocou de unidade: o cookie volta a ser o desta aba.
  const reafirmar = () => {
    if (document.visibilityState !== 'visible') return;
    const id = unidadeDaAba();
    if (!id || unidadeDoCookie() === id) return;
    window
      .fetch('/api/rede/unidade-atual', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unidadeId: id }) })
      .catch(() => {});
  };
  window.addEventListener('focus', reafirmar);
  document.addEventListener('visibilitychange', reafirmar);
}
