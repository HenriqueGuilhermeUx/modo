import { z } from "zod";
import { HumanSupportRequestCreateSchema, HumanSupportTypeSchema } from "./strategy-network.js";

/**
 * Marketplace de parceiros MODO — Fase A.
 *
 * Conta de parceiro, vínculo parceiro ↔ marca do cliente e convites com
 * rastreamento (especificação `modo-marketplace-especificacao.md` §3.1,
 * §3.3, §3.4, §4.1–4.3 e §8 Fase A).
 *
 * Regras duras aqui:
 * - Especialidades e segmentos são taxonomia fixa — nunca texto livre.
 * - `canApprove` (aprovar peças em nome do cliente) é opt-in e nasce
 *   `false`; o cliente sempre aprova por padrão.
 * - Nenhum valor de fee, taxa ou repasse vive neste módulo: `payoutKey`
 *   é só o dado de repasse do parceiro, sem valor padrão.
 * - O token de convite em texto claro só existe no momento da criação —
 *   depois, só o hash SHA-256 fica guardado.
 */

/** Especialidades do parceiro (§3.2) — no máximo 5 por parceiro. */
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

export const PARTNER_MAX_SPECIALTIES = 5;

/** Segmentos atendidos — mesma lista da vitrine (§3.2). */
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

export const PayoutKeyTypeSchema = z.enum(["pix", "bank"]);
export type PayoutKeyType = z.infer<typeof PayoutKeyTypeSchema>;

export const PartnerSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  organizationId: z.string().uuid(),
  applicationId: z.string().uuid().nullable(),
  displayName: z.string(),
  companyName: z.string(),
  instagramUrl: z.string(),
  websiteUrl: z.string(),
  specialties: z.array(PartnerSpecialtySchema),
  segments: z.array(PartnerSegmentSchema),
  maxBrands: z.number().int(),
  acceptingNew: z.boolean(),
  payoutKeyType: PayoutKeyTypeSchema.nullable(),
  hasPayoutKey: z.boolean(),
  status: PartnerStatusSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Partner = z.infer<typeof PartnerSchema>;

/**
 * Completar/atualizar o perfil do parceiro. `payoutKey` é gravado
 * criptografado (AES-256-GCM, como os tokens sociais) e nunca devolvido
 * em claro — a leitura expõe só `hasPayoutKey` / `payoutKeyType`.
 */
export const PartnerProfileUpdateSchema = z
  .object({
    displayName: z.string().trim().min(2).max(120).optional(),
    companyName: z.string().trim().min(2).max(160).optional(),
    instagramUrl: z.string().url().max(500).optional().or(z.literal("")),
    websiteUrl: z.string().url().max(500).optional().or(z.literal("")),
    specialties: z.array(PartnerSpecialtySchema).max(PARTNER_MAX_SPECIALTIES).optional(),
    segments: z.array(PartnerSegmentSchema).optional(),
    maxBrands: z.number().int().min(1).max(50).optional(),
    acceptingNew: z.boolean().optional(),
    payoutKey: z.string().trim().min(3).max(200).optional(),
    payoutKeyType: PayoutKeyTypeSchema.optional(),
  })
  .strict();
export type PartnerProfileUpdate = z.infer<typeof PartnerProfileUpdateSchema>;

export const PartnerBrandLinkRoleSchema = z.enum(["primary", "collaborator"]);
export type PartnerBrandLinkRole = z.infer<typeof PartnerBrandLinkRoleSchema>;

export const PartnerBrandLinkStatusSchema = z.enum(["active", "revoked", "suspended"]);
export type PartnerBrandLinkStatus = z.infer<typeof PartnerBrandLinkStatusSchema>;

/**
 * Permissões que o cliente dá ao parceiro no vínculo. `canApprove`
 * nasce `false` (opt-in, revogável); as demais nascem `true`.
 */
export const PartnerBrandPermissionsSchema = z.object({
  canCreate: z.boolean().default(true),
  canApprove: z.boolean().default(false),
  canPublish: z.boolean().default(true),
  canViewMetrics: z.boolean().default(true),
});
export type PartnerBrandPermissions = z.infer<typeof PartnerBrandPermissionsSchema>;

export const PartnerBrandLinkSchema = z.object({
  id: z.string().uuid(),
  partnerId: z.string().uuid(),
  brandId: z.string().uuid(),
  organizationId: z.string().uuid(),
  inviteId: z.string().uuid().nullable(),
  role: PartnerBrandLinkRoleSchema,
  canCreate: z.boolean(),
  canApprove: z.boolean(),
  canPublish: z.boolean(),
  canViewMetrics: z.boolean(),
  status: PartnerBrandLinkStatusSchema,
  invitedBy: z.enum(["partner", "admin", "client_request"]),
  acceptedAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
  revokedReason: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type PartnerBrandLink = z.infer<typeof PartnerBrandLinkSchema>;

/** Marca vinculada, com o vínculo que dá acesso a ela. */
export const PartnerLinkedBrandSchema = z.object({
  brandId: z.string().uuid(),
  organizationId: z.string().uuid(),
  name: z.string(),
  websiteUrl: z.string(),
  instagramHandle: z.string(),
  niche: z.string(),
  link: PartnerBrandLinkSchema,
});
export type PartnerLinkedBrand = z.infer<typeof PartnerLinkedBrandSchema>;

export const PartnerInviteStatusSchema = z.enum([
  "sent",
  "opened",
  "accepted",
  "declined",
  "expired",
]);
export type PartnerInviteStatus = z.infer<typeof PartnerInviteStatusSchema>;

export const PartnerInviteSourceSchema = z.enum(["partner_panel", "admin", "landing"]);
export type PartnerInviteSource = z.infer<typeof PartnerInviteSourceSchema>;

export const PartnerInviteSchema = z.object({
  id: z.string().uuid(),
  partnerId: z.string().uuid(),
  brandId: z.string().uuid().nullable(),
  brandName: z.string().nullable(),
  inviteeName: z.string(),
  inviteeEmail: z.string().email(),
  inviteeWhatsapp: z.string(),
  source: PartnerInviteSourceSchema,
  status: PartnerInviteStatusSchema,
  openedAt: z.string().datetime().nullable(),
  acceptedAt: z.string().datetime().nullable(),
  declinedAt: z.string().datetime().nullable(),
  expiresAt: z.string().datetime(),
  createdAt: z.string().datetime(),
});
export type PartnerInvite = z.infer<typeof PartnerInviteSchema>;

/** Convite recém-criado — único momento em que o token existe em claro. */
export const PartnerInviteCreatedSchema = PartnerInviteSchema.extend({
  token: z.string().min(20),
  inviteUrl: z.string().url(),
});
export type PartnerInviteCreated = z.infer<typeof PartnerInviteCreatedSchema>;

export const PartnerInviteCreateSchema = z
  .object({
    inviteeName: z.string().trim().min(2).max(120),
    inviteeEmail: z.string().trim().toLowerCase().email().max(180),
    inviteeWhatsapp: z.string().trim().min(8).max(40).optional().default(""),
    brandId: z.string().uuid().optional(),
    brandName: z.string().trim().min(2).max(120).optional(),
    source: PartnerInviteSourceSchema.optional().default("partner_panel"),
  })
  .strict();
export type PartnerInviteCreate = z.infer<typeof PartnerInviteCreateSchema>;

/** O que o cliente vê ao abrir o link do convite (antes de aceitar). */
export const PartnerInvitePreviewSchema = z.object({
  token: z.string().min(20),
  status: PartnerInviteStatusSchema,
  expiresAt: z.string().datetime(),
  inviteeName: z.string(),
  inviteeEmail: z.string().email(),
  brandName: z.string().nullable(),
  partner: z.object({
    displayName: z.string(),
    companyName: z.string(),
    instagramUrl: z.string(),
  }),
});
export type PartnerInvitePreview = z.infer<typeof PartnerInvitePreviewSchema>;

/** Aceite do convite pelo cliente (exige login). */
export const PartnerInviteAcceptSchema = z
  .object({
    brandId: z.string().uuid().optional(),
    brandName: z.string().trim().min(2).max(120).optional(),
    niche: z.string().trim().min(2).max(60).optional(),
    role: PartnerBrandLinkRoleSchema.optional(),
    permissions: PartnerBrandPermissionsSchema.partial().optional(),
  })
  .strict();
export type PartnerInviteAccept = z.infer<typeof PartnerInviteAcceptSchema>;

/** Ajuste de permissões do vínculo — só o cliente (dono da marca). */
export const PartnerLinkPermissionsUpdateSchema = z
  .object({
    partnerId: z.string().uuid().optional(),
    canCreate: z.boolean().optional(),
    canApprove: z.boolean().optional(),
    canPublish: z.boolean().optional(),
    canViewMetrics: z.boolean().optional(),
  })
  .strict();
export type PartnerLinkPermissionsUpdate = z.infer<typeof PartnerLinkPermissionsUpdateSchema>;

export const PartnerPasswordSetupSchema = z
  .object({
    token: z.string().trim().min(20),
    password: z
      .string()
      .min(8, "A senha deve ter ao menos 8 caracteres.")
      .max(128)
      .regex(/[0-9]/, "A senha deve conter um número."),
  })
  .strict();
export type PartnerPasswordSetup = z.infer<typeof PartnerPasswordSetupSchema>;

/** Admin: pausar/suspender parceiro, ajustar disponibilidade. */
export const PartnerAdminUpdateSchema = z
  .object({
    status: PartnerStatusSchema.optional(),
    maxBrands: z.number().int().min(1).max(50).optional(),
    acceptingNew: z.boolean().optional(),
  })
  .strict();
export type PartnerAdminUpdate = z.infer<typeof PartnerAdminUpdateSchema>;

/** Resposta da aprovação de candidatura: conta criada + convite de senha. */
export const PartnerApprovalResultSchema = z.object({
  partner: PartnerSchema,
  passwordSetupToken: z.string().min(20),
  passwordSetupUrl: z.string().url(),
  passwordExpiresAt: z.string().datetime(),
});
export type PartnerApprovalResult = z.infer<typeof PartnerApprovalResultSchema>;

/**
 * Contratos do marketplace — Fase B (transbordo) e repasse (Fase D).
 *
 * Regra dura: NENHUM valor padrão de fee, comissão, intermediação ou
 * repasse. Todo valor em centavos é informado explicitamente por quem
 * chama (admin), sem default em schema, config ou seed.
 */

export const SupportRequestUrgencyInputSchema = z.enum(["normal", "alta", "priority"]);

export const BrandSupportRequestCreateSchema = z.object({
  type: HumanSupportTypeSchema,
  context: z.string().trim().min(20).max(5000),
  desiredOutcome: z.string().trim().max(2000).default(""),
  urgency: SupportRequestUrgencyInputSchema.default("normal"),
  attachmentUrl: z.string().trim().url().max(1000).optional(),
});

export type BrandSupportRequestCreate = z.infer<typeof BrandSupportRequestCreateSchema>;

// Reaproveita o schema de criação já existente (rota de curadoria) para
// documentar que o transbordo usa os mesmos tipos de suporte.
export const MarketplaceSupportRequestCreateSchema = HumanSupportRequestCreateSchema;

export const SupportRequestAssignSchema = z
  .object({
    assignedApplicationId: z.string().uuid().optional(),
    assignedPartnerId: z.string().uuid().optional(),
  })
  .refine((value) => Boolean(value.assignedApplicationId) !== Boolean(value.assignedPartnerId), {
    message:
      "Informe exatamente um executor: o especialista (assignedApplicationId) ou o parceiro vinculado à marca (assignedPartnerId).",
  });

export type SupportRequestAssign = z.infer<typeof SupportRequestAssignSchema>;

// Proposta de valor/prazo do transbordo. amountCents é OBRIGATÓRIO e não tem
// default: o valor da proposta é a fee do transbordo, a decidir após o piloto.
// Nenhum valor padrão pode ser inventado aqui.
export const SupportRequestProposalSchema = z.object({
  amountCents: z.number().int().positive(),
  dueAt: z.string().datetime().optional(),
  notes: z.string().trim().max(2000).default(""),
});

export type SupportRequestProposal = z.infer<typeof SupportRequestProposalSchema>;

export const SupportRequestDeclineSchema = z.object({
  reason: z.string().trim().min(10).max(2000),
});

export type SupportRequestDecline = z.infer<typeof SupportRequestDeclineSchema>;

export const SupportRequestCompleteSchema = z.object({
  completionSummary: z.string().trim().min(20).max(5000),
});

export type SupportRequestComplete = z.infer<typeof SupportRequestCompleteSchema>;

export const PartnerPayoutStatusSchema = z.enum(["pending", "paid", "cancelled"]);

export const PartnerPayoutSchema = z.object({
  id: z.string().uuid(),
  partnerId: z.string().uuid(),
  supportRequestId: z.string().uuid(),
  amountCents: z.number().int().positive(),
  currency: z.string().default("BRL"),
  status: PartnerPayoutStatusSchema,
  paidAt: z.string().datetime().nullable(),
  receiptRef: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type PartnerPayout = z.infer<typeof PartnerPayoutSchema>;

// Criação do repasse: valor informado explicitamente pelo admin, sem default.
// O repasse só é liberado no pagamento (ver regra anti-fraude no serviço).
export const PartnerPayoutCreateSchema = z.object({
  supportRequestId: z.string().uuid(),
  amountCents: z.number().int().positive(),
});

export type PartnerPayoutCreate = z.infer<typeof PartnerPayoutCreateSchema>;

export const PartnerPayoutPaySchema = z.object({
  receiptRef: z.string().trim().min(3).max(500),
});

export type PartnerPayoutPay = z.infer<typeof PartnerPayoutPaySchema>;
