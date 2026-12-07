import {
  MuseConnectorApiKeyCreateSchema,
  MuseConnectorApiKeyCreatedSchema,
  MuseConnectorApiKeySchema,
  MuseConnectorAuditEntrySchema,
  type MuseConnectorApiKey,
  type MuseConnectorApiKeyCreate,
  type MuseConnectorAuditEntry,
} from "@modo/contracts/muse-connector";
import { z } from "zod";
import { getSessionToken } from "./api";

const API_URL = (import.meta.env.VITE_API_URL || "http://localhost:4000").replace(/\/$/, "");

async function request(path: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set("authorization", `Bearer ${getSessionToken()}`);
  if (init?.body) headers.set("content-type", "application/json");
  const response = await fetch(`${API_URL}${path}`, { ...init, headers });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.message || "Não foi possível concluir a operação do conector Muse.");
  }
  return payload;
}

const ApiKeysResponseSchema = z.object({ apiKeys: z.array(MuseConnectorApiKeySchema) });
const ApiKeyCreatedResponseSchema = z.object({ apiKey: MuseConnectorApiKeyCreatedSchema });
const AuditResponseSchema = z.object({ audit: z.array(MuseConnectorAuditEntrySchema) });
const ConnectorStatusSchema = z.object({
  connector: z.string(),
  version: z.string(),
  storage: z.enum(["memory", "postgres"]),
  operations: z.array(z.string()),
  publishing: z.string(),
  note: z.string(),
});
export type MuseConnectorStatus = z.infer<typeof ConnectorStatusSchema>;

export async function listMuseApiKeys(): Promise<MuseConnectorApiKey[]> {
  return ApiKeysResponseSchema.parse(await request("/api/v1/muse-connector/api-keys")).apiKeys;
}

export async function createMuseApiKey(input: MuseConnectorApiKeyCreate) {
  return ApiKeyCreatedResponseSchema.parse(
    await request("/api/v1/muse-connector/api-keys", {
      method: "POST",
      body: JSON.stringify(MuseConnectorApiKeyCreateSchema.parse(input)),
    }),
  ).apiKey;
}

export async function revokeMuseApiKey(id: string): Promise<MuseConnectorApiKey> {
  return MuseConnectorApiKeySchema.parse(
    await request(`/api/v1/muse-connector/api-keys/${encodeURIComponent(id)}/revoke`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  );
}

export async function listMuseAuditLog(): Promise<MuseConnectorAuditEntry[]> {
  return AuditResponseSchema.parse(await request("/api/v1/muse-connector/audit")).audit;
}

export async function getMuseConnectorStatus(): Promise<MuseConnectorStatus> {
  return ConnectorStatusSchema.parse(await request("/api/v1/muse-connector/status"));
}
