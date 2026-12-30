import { getSessionToken } from "./api";

/**
 * Cliente da Maya dentro da Modo (Fase 1 do ecossistema).
 * Segue o padrão de `api.ts`: sessão Bearer em `modo.sessionToken`.
 * `API_URL` é repetido aqui porque `api.ts` não o exporta.
 */

const API_URL = (import.meta.env.VITE_API_URL || "http://localhost:4000").replace(/\/$/, "");

export type MayaMessage = { role: "user" | "assistant"; content: string };

export type MayaPendingRequest = {
  id?: string;
  brandId?: string;
  contentType?: string;
  objective?: string;
  channel?: string;
  status?: string;
  brief?: string;
  createdAt?: string;
};

export type MayaContext = {
  organization: { id?: string };
  brands: Array<{
    id?: string;
    name?: string;
    niche?: string;
    instagramHandle?: string;
    websiteUrl?: string;
  }>;
  plan: { status?: string; creditsRemaining?: number };
  pendingRequests: MayaPendingRequest[];
  counts: {
    awaitingApproval: number;
    inProduction: number;
    needsRevision: number;
    failed: number;
  };
  maya: { authorityLevel: number; authorityNote: string };
};

export type MayaChatResponse = {
  response: string;
  organizationId: string;
  brandId: string | null;
  pendingRequests: MayaPendingRequest[];
  counts: MayaContext["counts"];
  plan: MayaContext["plan"];
  maya: MayaContext["maya"];
};

export type MayaBrandMemory = {
  productsOrServices?: string[];
  priorities?: string[];
  recurringQuestions?: string[];
  proof?: string[];
  notes?: string;
};

async function mayaRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getSessionToken();
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });
  const payload = (await response.json().catch(() => ({}))) as {
    message?: string;
    error?: string;
  };
  if (!response.ok) {
    throw new Error(
      payload.message || "A Maya não respondeu agora. Tente de novo em instantes.",
    );
  }
  return payload as T;
}

export const getMayaContext = () =>
  mayaRequest<MayaContext>("/api/v1/staff/maya/context");

export const getMayaHealth = () =>
  mayaRequest<{ status: string; bridgeConfigured: boolean }>("/api/v1/staff/maya/health");

export const postMayaChat = (input: {
  message: string;
  brandId?: string;
  conversationHistory?: MayaMessage[];
  brandMemory?: MayaBrandMemory;
}) =>
  mayaRequest<MayaChatResponse>("/api/v1/staff/maya/chat", {
    method: "POST",
    body: JSON.stringify(input),
  });
