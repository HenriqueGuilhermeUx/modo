import { z } from "zod";
import type { PlanSlug } from "./index.js";
import type { RegulatedProfession } from "./professional-ethics.js";

/**
 * Vídeos de avatar falante (presentador virtual) na MODO.
 *
 * Modelo decidido em 07/12/2026, a partir da pesquisa de ferramentas:
 * - Provider: HeyGen por API, pay-as-you-go, Avatar III (foto/stúdio), ~US$ 0,99/min.
 * - Custo estimado por vídeo de 45 s: ~R$ 5–7 (geração + roteiro + legendas).
 * - NÃO há clone do dono nesta fase: só apresentadores fixos de estoque, com
 *   a mesma cara e a mesma voz em PT-BR sempre. Clone é v2, com consentimento
 *   expresso por escrito.
 * - Nenhuma promessa de views, viral ou leads em nenhum texto da MODO.
 * - Todo vídeo de avatar carrega o selo "Vídeo feito com IA" na tela e na
 *   legenda (Meta, desde 02/12/2026, deixa IA realista sem rótulo inelegível
 *   para recomendação; o TikTok exige o selo de conteúdo gerado por IA).
 */

export const AVATAR_AI_LABEL = "Vídeo feito com IA";

/** Preço do vídeo extra de avatar, em centavos (R$ 19, mesmo do Reel extra). */
export const AVATAR_EXTRA_VIDEO_PRICE_CENTS = 1900;

/** Preço de cada re-render além do incluído, em centavos (R$ 9). */
export const AVATAR_EXTRA_RERENDER_PRICE_CENTS = 900;

/** Quantos re-renders gratuitos cada vídeo de avatar inclui (além do render inicial). */
export const AVATAR_INCLUDED_RERENDERS = 1;

/** Duração-alvo do vídeo de avatar, em segundos (30–60 s; 45 s é o padrão). */
export const AVATAR_VIDEO_TARGET_SECONDS = 45;

/**
 * Cota mensal de vídeos de avatar incluída em cada plano.
 * Agência: a cota é POR MARCA (1 vídeo/mês por marca). Demais planos: por conta.
 * Trial: 0 — o trial de 7 dias não inclui vídeo de avatar.
 */
export const avatarPlanQuota: Record<PlanSlug, number> = {
  trial: 0,
  start: 1,
  presenca: 2,
  pro: 1,
  business: 2,
  agency_professional: 1,
  agency_studio: 1,
  agency: 1,
};

const agencyPlanSlugs: ReadonlySet<PlanSlug> = new Set([
  "agency_professional",
  "agency_studio",
  "agency",
]);

/** Na Agência a cota de avatar é por marca; nos demais planos, por conta. */
export function avatarQuotaIsPerBrand(plan: PlanSlug): boolean {
  return agencyPlanSlugs.has(plan);
}

export const AvatarPresenterSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(80),
  gender: z.enum(["feminina", "masculina"]),
  ageRange: z.string().min(1).max(40),
  nicheHint: z.string().min(1).max(200),
  voiceLanguage: z.literal("pt-BR"),
  /** ID do avatar de estoque no HeyGen. null = ainda não mapeado no painel da HeyGen. */
  heygenAvatarId: z.string().min(1).max(200).nullable(),
});
export type AvatarPresenter = z.infer<typeof AvatarPresenterSchema>;

/**
 * Biblioteca fixa de apresentadores de estoque (v1). O cliente escolhe o
 * apresentador uma vez por marca; a MODO reutiliza sempre o mesmo rosto e a
 * mesma voz. Os IDs da HeyGen são mapeados por variável de ambiente
 * (HEYGEN_AVATAR_IDS_JSON) — sem eles, o render falha com aviso claro.
 */
export const AVATAR_PRESENTERS: AvatarPresenter[] = [
  {
    id: "ana-35",
    name: "Ana",
    gender: "feminina",
    ageRange: "30–40 anos",
    nicheHint: "Saúde e estética: clínicas, dentistas, fisioterapia",
    voiceLanguage: "pt-BR",
    heygenAvatarId: null,
  },
  {
    id: "carla-45",
    name: "Carla",
    gender: "feminina",
    ageRange: "40–50 anos",
    nicheHint: "Direito e finanças: advogados, contadores, consultores",
    voiceLanguage: "pt-BR",
    heygenAvatarId: null,
  },
  {
    id: "beatriz-28",
    name: "Beatriz",
    gender: "feminina",
    ageRange: "25–35 anos",
    nicheHint: "Beleza, bem-estar e educação: salões, escolas, cursos",
    voiceLanguage: "pt-BR",
    heygenAvatarId: null,
  },
  {
    id: "rafael-40",
    name: "Rafael",
    gender: "masculina",
    ageRange: "35–45 anos",
    nicheHint: "Direito e negócios: advogados, consultores, imobiliárias",
    voiceLanguage: "pt-BR",
    heygenAvatarId: null,
  },
  {
    id: "diego-32",
    name: "Diego",
    gender: "masculina",
    ageRange: "28–38 anos",
    nicheHint: "Serviços locais e tecnologia: home services, lojas, software",
    voiceLanguage: "pt-BR",
    heygenAvatarId: null,
  },
  {
    id: "marcos-50",
    name: "Marcos",
    gender: "masculina",
    ageRange: "45–55 anos",
    nicheHint: "Saúde e autoridade: médicos, clínicas, mentores",
    voiceLanguage: "pt-BR",
    heygenAvatarId: null,
  },
];

export function findAvatarPresenter(id: string): AvatarPresenter | undefined {
  return AVATAR_PRESENTERS.find((presenter) => presenter.id === id);
}

export const AvatarPackSlugSchema = z.enum([
  "avatar_pack_1",
  "avatar_pack_5",
  "avatar_pack_10",
  "avatar_pack_30",
]);
export type AvatarPackSlug = z.infer<typeof AvatarPackSlugSchema>;

export const AVATAR_PACKS: Record<
  AvatarPackSlug,
  { videos: number; priceCents: number; validityDays: number; label: string }
> = {
  avatar_pack_1: { videos: 1, priceCents: 2900, validityDays: 30, label: "Avulso — 1 vídeo" },
  avatar_pack_5: { videos: 5, priceCents: 11900, validityDays: 90, label: "Pack 5 vídeos" },
  avatar_pack_10: { videos: 10, priceCents: 19900, validityDays: 90, label: "Pack 10 vídeos" },
  avatar_pack_30: { videos: 30, priceCents: 49900, validityDays: 180, label: "Pack 30 vídeos" },
};

export const AvatarVideoStatusSchema = z.enum([
  "script_draft",
  "script_approved",
  "rendering",
  "video_ready",
  "video_approved",
  "delivered",
  "failed",
  "cancelled",
]);
export type AvatarVideoStatus = z.infer<typeof AvatarVideoStatusSchema>;

export const AvatarVideoSourceSchema = z.enum(["plan", "pack", "extra"]);
export type AvatarVideoSource = z.infer<typeof AvatarVideoSourceSchema>;

export const AvatarVideoSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string(),
  brandId: z.string(),
  presenterId: z.string(),
  title: z.string(),
  script: z.string(),
  caption: z.string(),
  hook: z.string(),
  profession: z.string(),
  status: AvatarVideoStatusSchema,
  source: AvatarVideoSourceSchema,
  renderCount: z.number().int().nonnegative(),
  freeRerendersUsed: z.number().int().nonnegative(),
  videoUrl: z.string().nullable(),
  aiLabel: z.literal(true),
  error: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type AvatarVideo = z.infer<typeof AvatarVideoSchema>;

export const AvatarPackGrantSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string(),
  packSlug: AvatarPackSlugSchema,
  videosTotal: z.number().int().positive(),
  videosRemaining: z.number().int().nonnegative(),
  expiresAt: z.string().datetime(),
  createdAt: z.string().datetime(),
});
export type AvatarPackGrant = z.infer<typeof AvatarPackGrantSchema>;

export const AvatarVideoCreateSchema = z.object({
  brandId: z.string().min(1).max(200),
  presenterId: z.string().min(1).max(80),
  title: z.string().trim().min(3).max(120),
  script: z.string().trim().min(20).max(2500),
  caption: z.string().trim().min(1).max(2200),
  hook: z.string().trim().min(3).max(140),
  profession: z.string().min(1).max(40),
});
export type AvatarVideoCreate = z.infer<typeof AvatarVideoCreateSchema>;

/** Legenda final do vídeo de avatar: legenda do cliente + selo de IA obrigatório. */
export function buildAvatarCaption(caption: string): string {
  const trimmed = caption.trim();
  if (trimmed.includes(AVATAR_AI_LABEL)) return trimmed;
  return `${trimmed}\n\n🎬 ${AVATAR_AI_LABEL}`;
}

/** Profissões do contrato de ética que exigem registro na legenda do avatar. */
export const AVATAR_REGISTRY_REQUIRED: Record<string, { label: string; pattern: RegExp }> = {
  medicina: { label: "CRM", pattern: /\bcrm\b/i },
  odontologia: { label: "CRO", pattern: /\bcro\b/i },
  advocacia: { label: "OAB", pattern: /\boab\b/i },
};

/** Valida as travas de nicho do roteiro/legenda do avatar. Retorna os bloqueios. */
export function validateAvatarRegistry(
  profession: RegulatedProfession | string,
  caption: string,
): string[] {
  const rule = AVATAR_REGISTRY_REQUIRED[profession];
  if (!rule) return [];
  if (!rule.pattern.test(caption)) {
    return [
      `A legenda do vídeo de avatar precisa incluir o ${rule.label} do profissional responsável.`,
    ];
  }
  return [];
}
