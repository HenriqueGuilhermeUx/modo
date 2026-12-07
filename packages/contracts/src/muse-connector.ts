import { z } from "zod";

/**
 * Conector Modo ↔ Muse (agente externo).
 *
 * Esqueleto v1 — leitura primeiro. A publicação continua pelo conector
 * Instagram do Muse (que já funciona) até a Meta liberar a publicação
 * direta pela MODO. Nenhuma operação aqui publica, agenda ou altera
 * conteúdo: a única escrita é sinal/feedback de performance.
 *
 * Autenticação: API key por organização, no header `x-modo-muse-key`.
 * A chave em texto claro só existe no momento da criação — depois, só
 * o hash SHA-256 fica guardado. Chave de sessão de usuário (Bearer de
 * 30 dias) NÃO serve como credencial de agente.
 */

export const MuseConnectorScopeSchema = z.enum([
  "modo:read:brand",
  "modo:read:plan",
  "modo:read:content:approved",
  "modo:read:analytics",
  "modo:write:signal",
]);
export type MuseConnectorScope = z.infer<typeof MuseConnectorScopeSchema>;

/** Escopos de leitura — o mínimo para o Muse operar o ciclo semanal. */
export const MUSE_CONNECTOR_READ_SCOPES: MuseConnectorScope[] = [
  "modo:read:brand",
  "modo:read:plan",
  "modo:read:content:approved",
  "modo:read:analytics",
];

/** Escopo de escrita — só devolve performance; nunca cria ou publica. */
export const MUSE_CONNECTOR_WRITE_SCOPES: MuseConnectorScope[] = ["modo:write:signal"];

export const MuseConnectorApiKeyCreateSchema = z.object({
  name: z.string().trim().min(3).max(100),
  scopes: z.array(MuseConnectorScopeSchema).min(1).max(5),
});
export type MuseConnectorApiKeyCreate = z.infer<typeof MuseConnectorApiKeyCreateSchema>;

export const MuseConnectorApiKeySchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string(),
  name: z.string(),
  keyPrefix: z.string(),
  /** Últimos 4 caracteres da chave — identificação sem expor segredo. */
  keyLast4: z.string().length(4),
  scopes: z.array(MuseConnectorScopeSchema),
  createdAt: z.string().datetime(),
  lastUsedAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
});
export type MuseConnectorApiKey = z.infer<typeof MuseConnectorApiKeySchema>;

/** Resposta da criação: a chave em texto claro aparece UMA vez aqui. */
export const MuseConnectorApiKeyCreatedSchema = MuseConnectorApiKeySchema.extend({
  apiKey: z.string().min(20),
});
export type MuseConnectorApiKeyCreated = z.infer<typeof MuseConnectorApiKeyCreatedSchema>;

export const MuseConnectorAuditEntrySchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string(),
  keyId: z.string().uuid().nullable(),
  operation: z.string(),
  brandId: z.string().nullable(),
  status: z.enum(["ok", "denied", "error"]),
  detail: z.string().max(500).nullable(),
  createdAt: z.string().datetime(),
});
export type MuseConnectorAuditEntry = z.infer<typeof MuseConnectorAuditEntrySchema>;

/** Operações do conector (nomes estáveis; o Muse chama por estes nomes). */
export const MUSE_CONNECTOR_OPERATIONS = [
  "getBrandProfile",
  "getWeeklyPlan",
  "listApprovedContent",
  "getPublicationAnalytics",
  "submitSignal",
  "submitFeedback",
] as const;
export type MuseConnectorOperation = (typeof MUSE_CONNECTOR_OPERATIONS)[number];

/** Escopo exigido por operação. */
export const MUSE_CONNECTOR_OPERATION_SCOPES: Record<MuseConnectorOperation, MuseConnectorScope> =
  {
    getBrandProfile: "modo:read:brand",
    getWeeklyPlan: "modo:read:plan",
    listApprovedContent: "modo:read:content:approved",
    getPublicationAnalytics: "modo:read:analytics",
    submitSignal: "modo:write:signal",
    submitFeedback: "modo:write:signal",
  };
