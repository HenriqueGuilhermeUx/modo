/**
 * Ajustes globais nas chamadas à API da MODO, valendo para todos os módulos que
 * usam fetch direto:
 * - pedido sem corpo não leva "content-type: application/json" (a API recusava);
 * - falha de rede ("Failed to fetch") vira uma mensagem em português.
 */
const NETWORK_MESSAGE =
  "Não conseguimos falar com a MODO agora. Confira sua internet e tente de novo em alguns segundos.";

function isApiRequest(url: string, apiUrl: string) {
  return Boolean(apiUrl) && url.startsWith(apiUrl);
}

function urlOf(input: RequestInfo | URL) {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

export function installFriendlyFetch(apiUrl: string) {
  if (typeof window === "undefined" || !window.fetch) return;
  const base = apiUrl.replace(/\/$/, "");
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isApiRequest(urlOf(input), base)) return original(input, init);
    let nextInit = init;
    if (init && (init.body === undefined || init.body === null) && init.headers) {
      const headers = new Headers(init.headers);
      if (headers.get("content-type")?.includes("application/json")) {
        headers.delete("content-type");
        nextInit = { ...init, headers };
      }
    }
    try {
      return await original(input, nextInit);
    } catch (error) {
      if (error instanceof TypeError) throw new TypeError(NETWORK_MESSAGE);
      throw error;
    }
  };
}
