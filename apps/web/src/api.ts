import { z } from "zod";
import {
  AuthSessionSchema,
  BrandCreateRequestSchema,
  BrandSchema,
  DashboardSchema,
  DiagnosticJobSchema,
  LeadCreateRequestSchema,
  LoginRequestSchema,
  RegisterRequestSchema,
  type AuthSession,
  type Brand,
  type BrandCreateRequest,
  type Dashboard,
  type DiagnosticCreateRequest,
  type DiagnosticJob,
  type LeadCreateRequest,
  type LoginRequest,
  type RegisterRequest,
} from "@modo/contracts";
import {
  ContentRequestCreateSchema,
  ContentRequestListSchema,
  ContentRequestSchema,
  ContentRevisionRequestSchema,
  type ContentRequest,
  type ContentRequestCreate,
} from "@modo/contracts/content";
import {
  StripeCheckoutRequestSchema,
  StripeCheckoutResponseSchema,
  WooviCheckoutRequestSchema,
  WooviCheckoutResponseSchema,
  type StripeCheckoutRequest,
  type StripeCheckoutResponse,
  type WooviCheckoutRequest,
  type WooviCheckoutResponse,
} from "@modo/contracts/payment";
const API_URL = (import.meta.env.VITE_API_URL || "http://localhost:4000").replace(/\/$/, "");
const TOKEN_KEY = "modo.sessionToken";
export const getSessionToken = () => localStorage.getItem(TOKEN_KEY) ?? "";
export const saveSessionToken = (token: string) => localStorage.setItem(TOKEN_KEY, token);
export const clearSessionToken = () => localStorage.removeItem(TOKEN_KEY);
function authWorkspace() {
  const p = new URLSearchParams(location.search);
  return location.pathname.startsWith("/app/agency") || p.get("mode") === "agency"
    ? "agency"
    : "business";
}
async function request<T>(path: string, init?: RequestInit, authenticated = false): Promise<T> {
  const token = authenticated ? getSessionToken() : "",
    r = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...init?.headers,
      },
    }),
    payload = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && authenticated) clearSessionToken();
    throw new Error(payload.message || "Não foi possível concluir a solicitação.");
  }
  return payload as T;
}
export const createDiagnostic = (input: DiagnosticCreateRequest) =>
  request<{ id: string }>("/api/v1/diagnostics", { method: "POST", body: JSON.stringify(input) });

/**
 * Saúde pública da API (sem autenticação). Expõe qual provedor gera o
 * diagnóstico (`diagnosticProvider`: "demo" | "n8n" | "openai") e qual
 * provedor gera conteúdo (`contentProvider`: "native" | "openai") — é o
 * sinal que o front usa para avisar quando um resultado é demonstração
 * ou modelo, em vez de análise real de IA.
 */
const ApiHealthSchema = z.object({
  status: z.string(),
  diagnosticProvider: z.enum(["demo", "n8n", "openai"]).optional(),
  contentProvider: z.enum(["native", "openai"]).optional(),
  imageGeneration: z.string().optional(),
});
export type ApiHealth = z.infer<typeof ApiHealthSchema>;

export async function getApiHealth(): Promise<ApiHealth> {
  const response = await fetch(`${API_URL}/health`);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error("Não foi possível verificar a saúde da API.");
  }
  return ApiHealthSchema.parse(payload);
}
export async function getDiagnostic(id: string): Promise<DiagnosticJob> {
  return DiagnosticJobSchema.parse(await request<unknown>(`/api/v1/diagnostics/${id}`));
}
export const captureLead = (input: LeadCreateRequest) =>
  request<{ id: string; status: string }>("/api/v1/leads", {
    method: "POST",
    body: JSON.stringify(LeadCreateRequestSchema.parse(input)),
  });
export async function registerAccount(input: RegisterRequest): Promise<AuthSession> {
  const s = AuthSessionSchema.parse(
    await request<unknown>(`/api/v1/auth/${authWorkspace()}/register`, {
      method: "POST",
      body: JSON.stringify(RegisterRequestSchema.parse(input)),
    }),
  );
  saveSessionToken(s.token);
  sessionStorage.setItem("modo.startOnboarding", "true");
  return s;
}
export async function loginAccount(input: LoginRequest): Promise<AuthSession> {
  const s = AuthSessionSchema.parse(
    await request<unknown>(`/api/v1/auth/${authWorkspace()}/login`, {
      method: "POST",
      body: JSON.stringify(LoginRequestSchema.parse(input)),
    }),
  );
  saveSessionToken(s.token);
  return s;
}
export async function getDashboard(): Promise<Dashboard> {
  const d = DashboardSchema.parse(await request<unknown>("/api/v1/dashboard", undefined, true)),
    id = new URLSearchParams(location.search).get("brand");
  if (!id) return d;
  const b = d.brands.find((x) => x.id === id);
  return b ? { ...d, brands: [b, ...d.brands.filter((x) => x.id !== id)] } : d;
}
export async function createBrand(input: BrandCreateRequest): Promise<Brand> {
  return BrandSchema.parse(
    await request<unknown>(
      "/api/v1/brands",
      { method: "POST", body: JSON.stringify(BrandCreateRequestSchema.parse(input)) },
      true,
    ),
  );
}
export async function listContentRequests(): Promise<ContentRequest[]> {
  return ContentRequestListSchema.parse(
    await request<unknown>("/api/v1/content-requests", undefined, true),
  ).requests;
}
export async function getContentRequest(id: string): Promise<ContentRequest> {
  return ContentRequestSchema.parse(
    await request<unknown>(`/api/v1/content-requests/${id}`, undefined, true),
  );
}
export async function createContentRequest(input: ContentRequestCreate) {
  const p = await request<{ request: unknown; usage: Dashboard["usage"] }>(
    "/api/v1/content-requests",
    { method: "POST", body: JSON.stringify(ContentRequestCreateSchema.parse(input)) },
    true,
  );
  return { request: ContentRequestSchema.parse(p.request), usage: p.usage };
}
export async function approveContentRequest(id: string): Promise<ContentRequest> {
  return ContentRequestSchema.parse(
    await request<unknown>(`/api/v1/content-requests/${id}/approve`, { method: "POST" }, true),
  );
}
export async function requestContentRevision(
  id: string,
  instructions: string,
): Promise<ContentRequest> {
  const input = ContentRevisionRequestSchema.parse({ instructions });
  return ContentRequestSchema.parse(
    await request<unknown>(
      `/api/v1/content-requests/${id}/revisions`,
      { method: "POST", body: JSON.stringify(input) },
      true,
    ),
  );
}
export async function retryContentRequest(id: string): Promise<ContentRequest> {
  return ContentRequestSchema.parse(
    await request<unknown>(`/api/v1/content-requests/${id}/retry`, { method: "POST" }, true),
  );
}
export async function createWooviCheckout(
  input: WooviCheckoutRequest,
): Promise<WooviCheckoutResponse> {
  return WooviCheckoutResponseSchema.parse(
    await request<unknown>(
      "/api/v1/payments/checkout",
      { method: "POST", body: JSON.stringify(WooviCheckoutRequestSchema.parse(input)) },
      true,
    ),
  );
}
export async function createStripeCheckout(
  input: StripeCheckoutRequest,
): Promise<StripeCheckoutResponse> {
  return StripeCheckoutResponseSchema.parse(
    await request<unknown>(
      "/api/v1/payments/stripe/checkout",
      { method: "POST", body: JSON.stringify(StripeCheckoutRequestSchema.parse(input)) },
      true,
    ),
  );
}
export async function cancelWooviSubscription() {
  return request<{ canceled: boolean; providerId: string; usage: Dashboard["usage"] }>(
    "/api/v1/payments/cancel",
    { method: "POST" },
    true,
  );
}
export async function logoutAccount() {
  await request<void>("/api/v1/auth/logout", { method: "POST" }, true).catch(() => undefined);
  clearSessionToken();
}
export type DemandProject = {
  id: string;
  name: string;
  business: string;
  offer: string;
  objective: string;
  location: string;
  monthlyBudget: number;
  ticket: number;
  cpc: number;
  landingRate: number;
  closeRate: number;
  status: string;
  landing?: any;
  model: {
    dailyBudget: number;
    clicks: number;
    leads: number;
    customers: number;
    cpl: number;
    cac: number;
    revenue: number;
    roas: number;
  };
};
export const createDemandProject = (input: {
  business: string;
  offer: string;
  objective: string;
  location: string;
  monthlyBudget: number;
  ticket: number;
  cpc: number;
  landingRate: number;
  closeRate: number;
}) =>
  request<DemandProject>(
    "/api/v1/demand/projects",
    { method: "POST", body: JSON.stringify(input) },
    true,
  );
export const listDemandProjects = () =>
  request<DemandProject[]>("/api/v1/demand/projects", undefined, true);
export const generateDemandLanding = (id: string) =>
  request<{ id: string; status: string; landing: any }>(
    `/api/v1/demand/projects/${id}/landing`,
    { method: "POST" },
    true,
  );
export const publishDemandLanding = (id: string) =>
  request<{ id: string; status: string; path: string }>(
    `/api/v1/demand/projects/${id}/publish`,
    { method: "POST" },
    true,
  );
export const listDemandLeads = (id: string) =>
  request<any[]>(`/api/v1/demand/projects/${id}/leads`, undefined, true);
export const getDemandFunnel = (id: string) =>
  request<any>(`/api/v1/demand/projects/${id}/funnel`, undefined, true);
export const createAdsCopilotPlan = (input: {
  business: string;
  offer: string;
  objective: string;
  location: string;
  budget: number;
  ticket: number;
  customerDescription?: string;
}) =>
  request<any>("/api/v1/ads-copilot/plan", { method: "POST", body: JSON.stringify(input) }, true);
export type MediaConnection = {
  id: string;
  provider: "google_ads" | "meta_ads";
  externalAccountId?: string;
  accountName?: string;
  status: string;
  scopes?: string[];
  metadata?: Record<string, unknown>;
};
export const listMediaConnections = () =>
  request<MediaConnection[]>("/api/v1/media-connections", undefined, true);
export const prepareMediaConnection = (provider: "google_ads" | "meta_ads") =>
  request<{
    id: string;
    provider: string;
    status: string;
    authorization: {
      ready: boolean;
      reason?: string;
      authorizationUrl?: string;
      expiresAt?: string;
      scope?: string;
      offlineAccess?: boolean;
    };
  }>(`/api/v1/media-connections/${provider}/prepare`, { method: "POST" }, true);
export const selectGoogleAdsAccount = (
  connectionId: string,
  customerId: string,
  accountName?: string,
) =>
  request<MediaConnection>(
    `/api/v1/media-connections/google_ads/${encodeURIComponent(connectionId)}/select-account`,
    { method: "POST", body: JSON.stringify({ customerId, accountName }) },
    true,
  );
export const getGoogleAdsMetrics = (days = 30) =>
  request<any>(`/api/v1/media-connections/google_ads/metrics?days=${days}`, undefined, true);
export type MetricoolStatus = {
  configured: boolean;
  provider: "metricool";
  linked: boolean;
  blogId: string | null;
  capabilities: string[];
};
export const getMetricoolStatus = (brandId: string) =>
  request<MetricoolStatus>(
    `/api/v1/metricool/brands/${encodeURIComponent(brandId)}/status`,
    undefined,
    true,
  );
export const connectMetricoolBrand = (brandId: string) =>
  request<{
    provider: string;
    blogId: string;
    loginUrl: string;
    expiresInMinutes: number;
    singleUse: boolean;
  }>(`/api/v1/metricool/brands/${encodeURIComponent(brandId)}/connect`, { method: "POST" }, true);

export type CreativeGeneration = {
  id: string;
  organizationId: string;
  brandId: string;
  provider: string;
  providerJobId: string;
  kind: "image" | "video";
  objective: string;
  prompt: string;
  status: "queued" | "processing" | "ready" | "failed";
  approvalStatus?: "pending" | "approved" | "rejected";
  assets: Array<{
    url: string;
    mimeType?: string;
    width?: number;
    height?: number;
    durationSeconds?: number;
  }>;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
};
export const generateCreative = (input: {
  brandId: string;
  kind: "image" | "video";
  objective: string;
  audience?: string;
  channel?: string;
  format?: string;
  prompt: string;
  negativePrompt?: string;
  durationSeconds?: number;
  provider?: string;
  confirmPaidGeneration?: boolean;
}) =>
  request<CreativeGeneration>(
    "/api/v1/creative-engine/generations",
    {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify(input),
    },
    true,
  );
export const listCreativeLibrary = (brandId: string) =>
  request<{ items: CreativeGeneration[] }>(
    `/api/v1/creative-engine/library/${encodeURIComponent(brandId)}`,
    undefined,
    true,
  );
export const getCreativeEngineHealth = () =>
  request<{
    status: string;
    providers: Array<{ provider: string; configured: boolean }>;
    humanApprovalRequired: boolean;
  }>("/api/v1/creative-engine/health", undefined, true);

export const getCreativeGeneration = (id: string) =>
  request<CreativeGeneration>(
    `/api/v1/creative-engine/generations/${encodeURIComponent(id)}`,
    undefined,
    true,
  );

export const setCreativeApproval = (id: string, status: "approved" | "rejected") =>
  request<CreativeGeneration>(
    `/api/v1/creative-engine/generations/${encodeURIComponent(id)}/approval`,
    { method: "POST", body: JSON.stringify({ status }) },
    true,
  );

export const createCreativeVariation = (
  id: string,
  instructions?: string,
  confirmPaidGeneration?: boolean,
) =>
  request<CreativeGeneration>(
    `/api/v1/creative-engine/generations/${encodeURIComponent(id)}/variation`,
    { method: "POST", body: JSON.stringify({ instructions, confirmPaidGeneration }) },
    true,
  );

export type VideoRoutePreview = {
  requestedUseCase: string;
  selectedUseCase: string;
  modelKey: string;
  paid: boolean;
  fallback: boolean;
  maxDurationSeconds?: number;
};
export const previewCreativeVideoRoute = (input: {
  objective?: string;
  channel?: string;
  format?: string;
}) =>
  request<VideoRoutePreview>(
    "/api/v1/creative-engine/video-route-preview",
    { method: "POST", body: JSON.stringify(input) },
    true,
  );

export type CreativeCostSummary = {
  generations: number;
  estimatedCostUsd: number;
  actualCostUsd: number;
};
export const getCreativeCostSummary = (brandId: string) =>
  request<CreativeCostSummary>(
    `/api/v1/creative-engine/costs/${encodeURIComponent(brandId)}`,
    undefined,
    true,
  );

export type OpenAiAdsAccountStatus = {
  provider: "openai_ads";
  mode: "read_only";
  connected: boolean;
  account: {
    id: string;
    name: string | null;
    legalName: string | null;
    brandName: string | null;
    url: string | null;
    status: string | null;
    timezone: string | null;
    currencyCode: string | null;
    review: unknown;
    accountIntegrityReview: unknown;
  };
};
export const getOpenAiAdsAccount = () =>
  request<OpenAiAdsAccountStatus>("/api/v1/media/openai-ads/account", undefined, true);

export type LeadRequestEligibility = {
  isPaidSubscriber: boolean;
  freeTestAvailable: boolean;
  freeTestUsed: boolean;
  freeTestQuantity: number;
};
export type LeadRequestInput = {
  segment: string;
  city: string;
  decisionRole: string;
  quantity: number;
  offer: string;
  contactName: string;
  contactEmail: string;
  contactWhatsapp: string;
  useFreeTest: boolean;
};
export type LeadRequestCreated = {
  id: string;
  kind: "free_test" | "quote";
  quantity: number;
  status: string;
  notified: boolean;
  deliveryEstimateBusinessDays: number;
  message: string;
};
export const getLeadRequestEligibility = () =>
  request<LeadRequestEligibility>("/api/v1/lead-requests/eligibility", undefined, true);
export const createLeadRequest = (input: LeadRequestInput) =>
  request<LeadRequestCreated>(
    "/api/v1/lead-requests",
    { method: "POST", body: JSON.stringify(input) },
    true,
  );
