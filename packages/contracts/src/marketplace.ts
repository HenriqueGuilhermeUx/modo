import { z } from "zod";

/**
 * Contratos do marketplace de parceiros MODO (Fases A/C).
 *
 * Fonte: `modo-marketplace-especificacao.md` (§3.2 taxonomia fixa, §4 modelo
 * de dados, §5 endpoints). Nenhum valor de fee, taxa ou repasse é definido
 * aqui: o repasse expõe somente valores já registrados no backend.
 */

/** Especialidades do parceiro — taxonomia fixa (§3.2), sem texto livre. */
export const PartnerSpecialtySchema = z.enum([
  "social_media",
  "copy",
  "design",
  "video",
  "ads",
  "strategy",
  "local_seo",
]);
export type PartnerSpecialty = z.infer<typeof PartnerSpecialtySchema>;

export const partnerSpecialtyLabels: Record<PartnerSpecialty, string> = {
  social_media: "Gestão de redes / calendário",
  copy: "Textos e legendas",
  design: "Peças, carrosséis, identidade",
  video: "Reels, roteiro, narração",
  ads: "Anúncios Meta",
  strategy: "Posicionamento e plano",
  local_seo: "Google Perfil / busca local",
};

/** Segmentos atendidos — mesma lista da vitrine, para coerência (§3.2). */
export const PartnerSegmentSchema = z.enum([
  "saude_estetica",
  "beleza_bem_estar",
  "advocacia_contabilidade",
  "escolas_cursos",
  "servicos_locais",
  "outros",
]);
export type PartnerSegment = z.infer<typeof PartnerSegmentSchema>;

export const partnerSegmentLabels: Record<PartnerSegment, string> = {
  saude_estetica: "Saúde e estética",
  beleza_bem_estar: "Beleza e bem-estar",
  advocacia_contabilidade: "Advocacia e contabilidade",
  escolas_cursos: "Escolas e cursos",
  servicos_locais: "Serviços locais",
  outros: "Outros",
};

export const PartnerStatusSchema = z.enum(["active", "paused", "suspended"]);
export type PartnerStatus = z.infer<typeof PartnerStatusSchema>;

export const PartnerProfileSchema = z.object({
  id: z.string(),
  userId: z.string(),
  organizationId: z.string(),
  applicationId: z.string().nullable(),
  displayName: z.string(),
  companyName: z.string(),
  instagramUrl: z.string(),
  websiteUrl: z.string(),
  specialties: z.array(PartnerSpecialtySchema),
  segments: z.array(PartnerSegmentSchema),
  maxBrands: z.number().int(),
  acceptingNew: z.boolean(),
  status: PartnerStatusSchema,
  /** Assinatura Agência ativa? Sem ela o painel abre em modo somente leitura. */
  subscriptionActive: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PartnerProfile = z.infer<typeof PartnerProfileSchema>;

export const PartnerProfileUpdateSchema = z.object({
  displayName: z.string().trim().min(2).max(120).optional(),
  companyName: z.string().trim().min(2).max(120).optional(),
  instagramUrl: z.string().trim().max(300).optional(),
  websiteUrl: z.string().trim().max(300).optional(),
  specialties: z.array(PartnerSpecialtySchema).max(5).optional(),
  segments: z.array(PartnerSegmentSchema).optional(),
});
export type PartnerProfileUpdate = z.infer<typeof PartnerProfileUpdateSchema>;

export const PartnerAvailabilitySchema = z.object({
  acceptingNew: z.boolean(),
  maxBrands: z.number().int().min(1).max(20),
});
export type PartnerAvailability = z.infer<typeof PartnerAvailabilitySchema>;

export const PartnerBrandLinkRoleSchema = z.enum(["primary", "collaborator"]);
export type PartnerBrandLinkRole = z.infer<typeof PartnerBrandLinkRoleSchema>;

export const PartnerBrandLinkPermissionsSchema = z.object({
  /** Criar peças na marca. */
  canCreate: z.boolean(),
  /** Aprovar peças em nome do cliente — opt-in, default desligado (§8.1). */
  canApprove: z.boolean(),
  canPublish: z.boolean(),
  canViewMetrics: z.boolean(),
});
export type PartnerBrandLinkPermissions = z.infer<typeof PartnerBrandLinkPermissionsSchema>;

export const defaultLinkPermissions: PartnerBrandLinkPermissions = {
  canCreate: true,
  canApprove: false,
  canPublish: true,
  canViewMetrics: true,
};

/** Marca vinculada ao parceiro, como ele a vê no painel (§3.3). */
export const PartnerBrandSchema = z.object({
  id: z.string(),
  brandId: z.string(),
  brandName: z.string(),
  organizationId: z.string(),
  clientName: z.string().nullable(),
  clientPlan: z.string().nullable(),
  role: PartnerBrandLinkRoleSchema,
  canCreate: z.boolean(),
  canApprove: z.boolean(),
  canPublish: z.boolean(),
  canViewMetrics: z.boolean(),
  status: z.enum(["active", "revoked", "suspended"]),
  acceptedAt: z.string().nullable(),
  lastActivityAt: z.string().nullable(),
});
export type PartnerBrand = z.infer<typeof PartnerBrandSchema>;

export const PartnerBrandListSchema = z.object({ brands: z.array(PartnerBrandSchema) });

/** Parceiro vinculado a uma marca, como o cliente o vê no portal (§3.6). */
export const BrandPartnerSchema = z.object({
  partnerId: z.string(),
  displayName: z.string(),
  companyName: z.string(),
  instagramUrl: z.string(),
  role: PartnerBrandLinkRoleSchema,
  canCreate: z.boolean(),
  canApprove: z.boolean(),
  canPublish: z.boolean(),
  canViewMetrics: z.boolean(),
  status: z.enum(["active", "revoked", "suspended"]),
  acceptedAt: z.string().nullable(),
});
export type BrandPartner = z.infer<typeof BrandPartnerSchema>;

export const PartnerInviteStatusSchema = z.enum([
  "sent",
  "opened",
  "accepted",
  "declined",
  "expired",
]);
export type PartnerInviteStatus = z.infer<typeof PartnerInviteStatusSchema>;

export const PartnerInviteCreateSchema = z.object({
  inviteeName: z.string().trim().min(2).max(120),
  inviteeEmail: z.string().trim().email().max(200),
  inviteeWhatsapp: z.string().trim().max(30).optional().default(""),
  brandId: z.string().uuid().nullable().optional(),
});
export type PartnerInviteCreate = z.infer<typeof PartnerInviteCreateSchema>;

export const PartnerInviteSchema = z.object({
  id: z.string(),
  inviteeName: z.string(),
  inviteeEmail: z.string(),
  inviteeWhatsapp: z.string(),
  brandId: z.string().nullable(),
  source: z.string(),
  status: PartnerInviteStatusSchema,
  openedAt: z.string().nullable(),
  acceptedAt: z.string().nullable(),
  declinedAt: z.string().nullable(),
  expiresAt: z.string(),
  createdAt: z.string(),
});
export type PartnerInvite = z.infer<typeof PartnerInviteSchema>;

/** Resposta da criação: única que carrega o link do convite (token de uso único). */
export const PartnerInviteCreatedSchema = PartnerInviteSchema.extend({
  inviteUrl: z.string(),
});
export type PartnerInviteCreated = z.infer<typeof PartnerInviteCreatedSchema>;

export const PartnerInviteListSchema = z.object({
  invites: z.array(PartnerInviteSchema),
  funnel: z.object({
    sent: z.number().int(),
    opened: z.number().int(),
    accepted: z.number().int(),
    declined: z.number().int(),
    expired: z.number().int(),
  }),
});
export type PartnerInviteList = z.infer<typeof PartnerInviteListSchema>;

/** O que o cliente vê ao abrir o link do convite (§3.4). */
export const PartnerInvitePreviewSchema = z.object({
  partnerName: z.string(),
  companyName: z.string(),
  instagramUrl: z.string(),
  inviteeName: z.string(),
  inviteeEmail: z.string(),
  expiresAt: z.string(),
  status: PartnerInviteStatusSchema,
});
export type PartnerInvitePreview = z.infer<typeof PartnerInvitePreviewSchema>;

export const PartnerInviteAcceptSchema = z.object({
  permissions: PartnerBrandLinkPermissionsSchema,
});
export type PartnerInviteAccept = z.infer<typeof PartnerInviteAcceptSchema>;

/** Pedido de transbordo atribuído ao parceiro (§3.5). */
export const PartnerOverflowItemSchema = z.object({
  id: z.string(),
  brandId: z.string(),
  brandName: z.string(),
  type: z.string(),
  context: z.string(),
  urgency: z.enum(["normal", "priority"]),
  status: z.enum(["requested", "triage", "proposal", "in_progress", "completed", "declined"]),
  pricingStatus: z.enum(["under_review", "proposal_required", "included", "not_available"]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PartnerOverflowItem = z.infer<typeof PartnerOverflowItemSchema>;

export const PartnerOverflowListSchema = z.object({
  requests: z.array(PartnerOverflowItemSchema),
});

/**
 * Repasse ao parceiro (§3.7). Exibe somente valores já registrados no
 * backend — nenhum fee, taxa ou valor de repasse é inventado ou assumido
 * como padrão aqui.
 */
export const PartnerPayoutSchema = z.object({
  id: z.string(),
  supportRequestId: z.string().nullable(),
  amountCents: z.number().int(),
  currency: z.string(),
  status: z.enum(["pending", "paid", "cancelled"]),
  paidAt: z.string().nullable(),
  receiptRef: z.string().nullable(),
  createdAt: z.string(),
});
export type PartnerPayout = z.infer<typeof PartnerPayoutSchema>;

export const PartnerPayoutListSchema = z.object({ payouts: z.array(PartnerPayoutSchema) });

/** Período do relatório mensal: `YYYY-MM`. */
export const MonthlyPeriodSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Período inválido. Use o formato YYYY-MM.");

export const MonthlyReportMetricsSchema = z.object({
  views: z.number().int().nullable(),
  interactions: z.number().int().nullable(),
  profileVisits: z.number().int().nullable(),
});
export type MonthlyReportMetrics = z.infer<typeof MonthlyReportMetricsSchema>;

export const MonthlyReportDetailsSchema = z.object({
  byChannel: z.record(z.string(), z.number().int()),
  byContentType: z.record(z.string(), z.number().int()),
  metrics: MonthlyReportMetricsSchema,
  supportRequestsByStatus: z.record(z.string(), z.number().int()),
  recommendation: z.array(z.string()),
  /** De onde os números vieram (`postgres` ou `memory` sem banco). */
  source: z.string(),
});
export type MonthlyReportDetails = z.infer<typeof MonthlyReportDetailsSchema>;

export const MonthlyClientReportSchema = z.object({
  id: z.string(),
  brandId: z.string(),
  brandName: z.string().nullable(),
  organizationId: z.string(),
  period: MonthlyPeriodSchema,
  piecesCreated: z.number().int(),
  piecesApproved: z.number().int(),
  piecesPublished: z.number().int(),
  creditsConsumed: z.number().int(),
  supportRequests: z.number().int(),
  reportJson: MonthlyReportDetailsSchema,
  pdfUrl: z.string().nullable(),
  emailedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type MonthlyClientReport = z.infer<typeof MonthlyClientReportSchema>;

export const MonthlyClientReportListSchema = z.object({
  reports: z.array(MonthlyClientReportSchema),
});

/** Proposta de transbordo enviada pelo admin (§5, Fase B). */
export const SupportProposalSchema = z.object({
  amountCents: z.number().int().min(0).nullable().optional(),
  deadlineDays: z.number().int().min(1).max(90).nullable().optional(),
  message: z.string().trim().max(2000).optional().default(""),
});
export type SupportProposal = z.infer<typeof SupportProposalSchema>;
