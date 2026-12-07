import {
  BrandPartnerSchema,
  MonthlyClientReportListSchema,
  MonthlyClientReportSchema,
  PartnerBrandListSchema,
  PartnerInviteAcceptSchema,
  PartnerInviteCreateSchema,
  PartnerInviteCreatedSchema,
  PartnerInviteListSchema,
  PartnerInvitePreviewSchema,
  PartnerOverflowListSchema,
  PartnerPayoutListSchema,
  PartnerProfileSchema,
  PartnerProfileUpdateSchema,
  type MonthlyClientReport,
  type PartnerAvailability,
  type PartnerBrand,
  type PartnerBrandLinkPermissions,
  type PartnerInviteAccept,
  type PartnerInviteCreate,
  type PartnerInviteCreated,
  type PartnerInviteList,
  type PartnerInvitePreview,
  type PartnerOverflowItem,
  type PartnerPayout,
  type PartnerProfile,
  type PartnerProfileUpdate,
} from "@modo/contracts/marketplace";
import { getSessionToken } from "./api";

/**
 * Cliente tipado do marketplace de parceiros (§5 da especificação).
 *
 * Os paths são os exatos da especificação, mesmo que parte do backend ainda
 * esteja em outra frente (Fase A): o front não inventa rotas próprias.
 * Endpoints já implementados nesta frente: relatório mensal do cliente e
 * espelho do parceiro, e leitura do parceiro vinculado à marca.
 * Pendentes (backend Fase A/B): perfil/marcas/convites/repasse do parceiro,
 * aceite de convite, aprovação de candidatura e proposta de transbordo.
 */

const API_URL = (import.meta.env.VITE_API_URL || "http://localhost:4000").replace(/\/$/, "");

async function request<T>(path: string, init?: RequestInit, authenticated = true): Promise<T> {
  const token = authenticated ? getSessionToken() : "";
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.message || "Não foi possível concluir a operação do marketplace.");
  }
  return payload as T;
}

const FALLBACK_ERROR = "O marketplace ainda está sendo ativado. Tente novamente em instantes.";

export function isMarketplaceNotReady(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.message.includes("não encontrada") ||
    error.message.includes("Não foi possível concluir") ||
    error.message.includes("rota")
  );
}

export function marketplaceErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : FALLBACK_ERROR;
}

// --- Parceiro: conta e perfil (§5) ----------------------------------------

export async function getPartnerMe(): Promise<PartnerProfile> {
  return PartnerProfileSchema.parse(await request<unknown>("/api/v1/partners/me"));
}

export async function updatePartnerProfile(input: PartnerProfileUpdate): Promise<PartnerProfile> {
  return PartnerProfileSchema.parse(
    await request<unknown>("/api/v1/partners/me/profile", {
      method: "POST",
      body: JSON.stringify(PartnerProfileUpdateSchema.parse(input)),
    }),
  );
}

export async function updatePartnerAvailability(
  input: PartnerAvailability,
): Promise<PartnerProfile> {
  return PartnerProfileSchema.parse(
    await request<unknown>("/api/v1/partners/me/availability", {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  );
}

export async function listPartnerBrands(): Promise<PartnerBrand[]> {
  return PartnerBrandListSchema.parse(await request<unknown>("/api/v1/partners/me/brands")).brands;
}

export async function listPartnerOverflow(): Promise<PartnerOverflowItem[]> {
  return PartnerOverflowListSchema.parse(await request<unknown>("/api/v1/partners/me/overflow"))
    .requests;
}

export async function listPartnerPayouts(): Promise<PartnerPayout[]> {
  return PartnerPayoutListSchema.parse(await request<unknown>("/api/v1/partners/me/payouts"))
    .payouts;
}

// --- Convites e vínculo (§5) ----------------------------------------------

export async function createPartnerInvite(
  input: PartnerInviteCreate,
): Promise<PartnerInviteCreated> {
  return PartnerInviteCreatedSchema.parse(
    await request<unknown>("/api/v1/partners/me/invites", {
      method: "POST",
      body: JSON.stringify(PartnerInviteCreateSchema.parse(input)),
    }),
  );
}

export async function listPartnerInvites(): Promise<PartnerInviteList> {
  return PartnerInviteListSchema.parse(await request<unknown>("/api/v1/partners/me/invites"));
}

export async function resendPartnerInvite(id: string): Promise<void> {
  await request(`/api/v1/partners/me/invites/${encodeURIComponent(id)}/resend`, {
    method: "POST",
  });
}

export async function previewPartnerInvite(token: string): Promise<PartnerInvitePreview> {
  return PartnerInvitePreviewSchema.parse(
    await request<unknown>(`/api/v1/public/invites/${encodeURIComponent(token)}`, undefined, false),
  );
}

export async function acceptPartnerInvite(
  token: string,
  input: PartnerInviteAccept,
): Promise<void> {
  await request(`/api/v1/public/invites/${encodeURIComponent(token)}/accept`, {
    method: "POST",
    body: JSON.stringify(PartnerInviteAcceptSchema.parse(input)),
  });
}

export async function declinePartnerInvite(token: string): Promise<void> {
  await request(`/api/v1/public/invites/${encodeURIComponent(token)}/decline`, {
    method: "POST",
  });
}

/** Revogar vínculo — cliente ou parceiro (§5). */
export async function revokeBrandLink(brandId: string): Promise<void> {
  await request(`/api/v1/partners/me/brands/${encodeURIComponent(brandId)}/link`, {
    method: "DELETE",
  });
}

/** Ajustar permissões do vínculo — só o cliente (§5). */
export async function updateBrandLink(
  brandId: string,
  permissions: PartnerBrandLinkPermissions,
): Promise<void> {
  await request(`/api/v1/partners/me/brands/${encodeURIComponent(brandId)}/link`, {
    method: "PATCH",
    body: JSON.stringify({ permissions }),
  });
}

// --- Relatório mensal (§5, implementado nesta frente) -----------------------

export async function getMonthlyReport(
  brandId: string,
  period: string,
): Promise<MonthlyClientReport> {
  return MonthlyClientReportSchema.parse(
    await request<unknown>(
      `/api/v1/brands/${encodeURIComponent(brandId)}/reports/monthly?period=${encodeURIComponent(period)}`,
    ),
  );
}

export async function listPartnerMonthlyReports(period: string): Promise<MonthlyClientReport[]> {
  return MonthlyClientReportListSchema.parse(
    await request<unknown>(
      `/api/v1/partners/me/reports/monthly?period=${encodeURIComponent(period)}`,
    ),
  ).reports;
}

// --- Portal do cliente (§3.6) ----------------------------------------------

/** Parceiro vinculado a uma marca (leitura implementada nesta frente). */
export async function getBrandPartner(brandId: string) {
  return BrandPartnerSchema.parse(
    await request<unknown>(`/api/v1/brands/${encodeURIComponent(brandId)}/partner`),
  );
}
