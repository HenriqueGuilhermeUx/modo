import {
  AVATAR_EXTRA_RERENDER_PRICE_CENTS,
  AVATAR_EXTRA_VIDEO_PRICE_CENTS,
  AVATAR_INCLUDED_RERENDERS,
  AVATAR_PACKS,
  AVATAR_PRESENTERS,
  avatarPlanQuota,
  avatarQuotaIsPerBrand,
  buildAvatarCaption,
  findAvatarPresenter,
  validateAvatarRegistry,
  type AvatarPackGrant,
  type AvatarPackSlug,
  type AvatarVideo,
  type AvatarVideoSource,
  type AvatarVideoStatus,
} from "@modo/contracts/avatar-video";
import { RegulatedProfessionSchema } from "@modo/contracts/professional-ethics";
import {
  evaluateProfessionalEthics,
  type RegulatedProfession,
} from "@modo/contracts/professional-ethics";
import type { PlanSlug } from "@modo/contracts";
import { randomUUID } from "node:crypto";
import pg, { type Pool } from "pg";
import type { AvatarVideoProvider } from "../providers/heygen-avatar-provider.js";

const { Pool: PgPool } = pg;

export class AvatarVideoError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "AvatarVideoError";
  }
}

export interface AvatarUsage {
  plan: PlanSlug;
  status: "active" | "retrying" | "suspended" | "canceled";
}

interface AvatarVideoServiceOptions {
  databaseUrl?: string;
  databaseSsl?: boolean;
  provider?: AvatarVideoProvider;
  /** presenterId -> ID do avatar de estoque na HeyGen (via HEYGEN_AVATAR_IDS_JSON). */
  avatarIds?: Record<string, string>;
  clock?: () => Date;
}

type AvatarVideoRow = {
  id: string;
  organization_id: string;
  brand_id: string;
  presenter_id: string;
  title: string;
  script: string;
  caption: string;
  hook: string;
  profession: string;
  status: AvatarVideoStatus;
  source: AvatarVideoSource;
  render_count: number;
  free_rerenders_used: number;
  video_url: string | null;
  error: string | null;
  created_at: Date;
  updated_at: Date;
};

type AvatarPackRow = {
  id: string;
  organization_id: string;
  pack_slug: AvatarPackSlug;
  videos_total: number;
  videos_remaining: number;
  expires_at: Date;
  created_at: Date;
};

function mapVideo(row: AvatarVideoRow): AvatarVideo {
  return {
    id: row.id,
    organizationId: row.organization_id,
    brandId: row.brand_id,
    presenterId: row.presenter_id,
    title: row.title,
    script: row.script,
    caption: buildAvatarCaption(row.caption),
    hook: row.hook,
    profession: row.profession,
    status: row.status,
    source: row.source,
    renderCount: row.render_count,
    freeRerendersUsed: row.free_rerenders_used,
    videoUrl: row.video_url,
    aiLabel: true,
    error: row.error,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapPack(row: AvatarPackRow): AvatarPackGrant {
  return {
    id: row.id,
    organizationId: row.organization_id,
    packSlug: row.pack_slug,
    videosTotal: row.videos_total,
    videosRemaining: row.videos_remaining,
    expiresAt: row.expires_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  };
}

function monthStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1, 0, 0, 0, 0));
}

function toProfession(value: string): RegulatedProfession {
  const parsed = RegulatedProfessionSchema.safeParse(value);
  return parsed.success ? parsed.data : "none";
}

export class AvatarVideoService {
  private readonly pool?: Pool;
  private readonly memoryVideos = new Map<string, AvatarVideoRow>();
  private readonly memoryPacks = new Map<string, AvatarPackRow>();
  private readonly provider?: AvatarVideoProvider;
  private readonly avatarIds: Record<string, string>;
  private readonly clock: () => Date;

  constructor(options: AvatarVideoServiceOptions = {}) {
    if (options.databaseUrl) {
      this.pool = new PgPool({
        connectionString: options.databaseUrl,
        ssl: options.databaseSsl ? { rejectUnauthorized: false } : undefined,
        max: 2,
      });
    }
    this.provider = options.provider;
    this.avatarIds = options.avatarIds || {};
    this.clock = options.clock || (() => new Date());
  }

  get storage(): "memory" | "postgres" {
    return this.pool ? "postgres" : "memory";
  }

  get configured(): boolean {
    return Boolean(this.provider);
  }

  /** Biblioteca de apresentadores, com o status de configuração na HeyGen. */
  listPresenters() {
    return AVATAR_PRESENTERS.map((presenter) => ({
      ...presenter,
      configured: Boolean(this.avatarIds[presenter.id]),
    }));
  }

  async initialize() {
    if (!this.pool) return;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS modo_avatar_videos (
        id UUID PRIMARY KEY,
        organization_id TEXT NOT NULL REFERENCES modo_organizations(id) ON DELETE CASCADE,
        brand_id TEXT NOT NULL REFERENCES modo_brands(id) ON DELETE CASCADE,
        presenter_id TEXT NOT NULL,
        title TEXT NOT NULL,
        script TEXT NOT NULL,
        caption TEXT NOT NULL,
        hook TEXT NOT NULL,
        profession TEXT NOT NULL DEFAULT 'none',
        status TEXT NOT NULL DEFAULT 'script_draft',
        source TEXT NOT NULL DEFAULT 'plan',
        render_count INTEGER NOT NULL DEFAULT 0,
        free_rerenders_used INTEGER NOT NULL DEFAULT 0,
        video_url TEXT,
        error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS modo_avatar_videos_org_idx
        ON modo_avatar_videos(organization_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS modo_avatar_videos_brand_idx
        ON modo_avatar_videos(organization_id, brand_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS modo_avatar_packs (
        id UUID PRIMARY KEY,
        organization_id TEXT NOT NULL REFERENCES modo_organizations(id) ON DELETE CASCADE,
        pack_slug TEXT NOT NULL,
        videos_total INTEGER NOT NULL,
        videos_remaining INTEGER NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS modo_avatar_packs_org_idx
        ON modo_avatar_packs(organization_id, expires_at);
    `);
  }

  async close() {
    await this.pool?.end();
  }

  /** Cota do mês (calendário) e quanto já foi usado — por conta, ou por marca na Agência. */
  async quotaUsage(input: {
    organizationId: string;
    brandId: string;
    plan: PlanSlug;
  }): Promise<{ quota: number; used: number; remaining: number; perBrand: boolean }> {
    const quota = avatarPlanQuota[input.plan] ?? 0;
    const perBrand = avatarQuotaIsPerBrand(input.plan);
    const used = await this.countPlanVideosThisMonth(input);
    return { quota, used, remaining: Math.max(0, quota - used), perBrand };
  }

  async createScript(input: {
    organizationId: string;
    brandId: string;
    presenterId: string;
    title: string;
    script: string;
    caption: string;
    hook: string;
    profession: string;
  }): Promise<AvatarVideo> {
    const presenter = findAvatarPresenter(input.presenterId);
    if (!presenter) {
      throw new AvatarVideoError(
        "AVATAR_PRESENTER_NOT_FOUND",
        404,
        "Apresentador de avatar não encontrado. Escolha um dos apresentadores da biblioteca.",
      );
    }
    this.assertScriptAllowed(input.profession, input.script, input.caption);
    const now = this.clock();
    const row: AvatarVideoRow = {
      id: randomUUID(),
      organization_id: input.organizationId,
      brand_id: input.brandId,
      presenter_id: input.presenterId,
      title: input.title,
      script: input.script,
      caption: input.caption,
      hook: input.hook,
      profession: input.profession,
      status: "script_draft",
      source: "plan",
      render_count: 0,
      free_rerenders_used: 0,
      video_url: null,
      error: null,
      created_at: now,
      updated_at: now,
    };
    if (this.pool) {
      const result = await this.pool.query<AvatarVideoRow>(
        `INSERT INTO modo_avatar_videos(
          id, organization_id, brand_id, presenter_id, title, script, caption, hook,
          profession, status, source, render_count, free_rerenders_used
        ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'script_draft','plan',0,0) RETURNING *`,
        [
          row.id,
          row.organization_id,
          row.brand_id,
          row.presenter_id,
          row.title,
          row.script,
          row.caption,
          row.hook,
          row.profession,
        ],
      );
      return mapVideo(result.rows[0]);
    }
    this.memoryVideos.set(row.id, row);
    return mapVideo(row);
  }

  /** Passo 1 da aprovação: roteiro aprovado pelo cliente (revalida as travas). */
  async approveScript(id: string, organizationId: string): Promise<AvatarVideo> {
    const row = await this.rowForOrganization(id, organizationId);
    if (row.status !== "script_draft") {
      throw new AvatarVideoError(
        "AVATAR_SCRIPT_NOT_DRAFT",
        409,
        "Somente um roteiro em rascunho pode ser aprovado.",
      );
    }
    this.assertScriptAllowed(row.profession, row.script, row.caption);
    return this.updateRow(row, { status: "script_approved", error: null });
  }

  /**
   * Passo 2: renderiza o vídeo aprovado. Consome, nesta ordem: cota do plano
   * do mês; crédito de pack avulso válido; senão, erro com o preço do extra
   * (R$ 19) para o checkout oferecer a compra — nada é cobrado aqui dentro.
   */
  async render(id: string, organizationId: string, usage: AvatarUsage): Promise<AvatarVideo> {
    const row = await this.rowForOrganization(id, organizationId);
    if (row.status !== "script_approved") {
      throw new AvatarVideoError(
        "AVATAR_SCRIPT_NOT_APPROVED",
        409,
        "Aprove o roteiro antes de gerar o vídeo de avatar.",
      );
    }
    if (!this.provider) {
      throw new AvatarVideoError(
        "AVATAR_PROVIDER_UNAVAILABLE",
        503,
        "O gerador de vídeos de avatar ainda não está configurado neste ambiente (HEYGEN_API_KEY). O roteiro continua aprovado e pode ser gerado depois.",
      );
    }
    const heygenAvatarId = this.avatarIds[row.presenter_id];
    if (!heygenAvatarId) {
      throw new AvatarVideoError(
        "AVATAR_PRESENTER_NOT_CONFIGURED",
        503,
        `O apresentador escolhido ainda não foi mapeado no painel da HeyGen (HEYGEN_AVATAR_IDS_JSON). Escolha outro apresentador ou configure o mapeamento.`,
      );
    }

    const source = await this.resolveSource(row, usage);
    await this.updateRow(row, { status: "rendering", source, error: null });
    try {
      const generated = await this.provider.generate({
        avatarId: heygenAvatarId,
        script: row.script,
      });
      return await this.updateRow(row, {
        status: "video_ready",
        video_url: generated.videoUrl,
        render_count: row.render_count + 1,
        error: null,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message.slice(0, 1000) : "Falha ao gerar o vídeo de avatar.";
      return await this.updateRow(row, { status: "failed", error: message });
    }
  }

  /** Re-render do vídeo (ex.: ajuste de roteiro aprovado). 1 é grátis; os demais custam R$ 9. */
  async rerender(id: string, organizationId: string): Promise<AvatarVideo> {
    const row = await this.rowForOrganization(id, organizationId);
    if (!["video_ready", "video_approved", "failed"].includes(row.status)) {
      throw new AvatarVideoError(
        "AVATAR_VIDEO_NOT_RERENDERABLE",
        409,
        "Somente um vídeo pronto, aprovado ou com falha pode ser renderizado novamente.",
      );
    }
    if (!this.provider) {
      throw new AvatarVideoError(
        "AVATAR_PROVIDER_UNAVAILABLE",
        503,
        "O gerador de vídeos de avatar ainda não está configurado neste ambiente (HEYGEN_API_KEY).",
      );
    }
    if (row.free_rerenders_used >= AVATAR_INCLUDED_RERENDERS) {
      throw new AvatarVideoError(
        "AVATAR_RERENDER_PAID_REQUIRED",
        402,
        `O re-render gratuito deste vídeo já foi usado. O próximo re-render custa R$ ${AVATAR_EXTRA_RERENDER_PRICE_CENTS / 100}.`,
      );
    }
    const heygenAvatarId = this.avatarIds[row.presenter_id];
    if (!heygenAvatarId) {
      throw new AvatarVideoError(
        "AVATAR_PRESENTER_NOT_CONFIGURED",
        503,
        "O apresentador escolhido ainda não foi mapeado no painel da HeyGen.",
      );
    }
    await this.updateRow(row, {
      status: "rendering",
      free_rerenders_used: row.free_rerenders_used + 1,
      error: null,
    });
    try {
      const generated = await this.provider.generate({
        avatarId: heygenAvatarId,
        script: row.script,
      });
      return await this.updateRow(row, {
        status: "video_ready",
        video_url: generated.videoUrl,
        render_count: row.render_count + 1,
        error: null,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message.slice(0, 1000) : "Falha ao gerar o vídeo de avatar.";
      return await this.updateRow(row, { status: "failed", error: message });
    }
  }

  /** Passo 3: vídeo aprovado pelo cliente. */
  async approveVideo(id: string, organizationId: string): Promise<AvatarVideo> {
    const row = await this.rowForOrganization(id, organizationId);
    if (row.status !== "video_ready") {
      throw new AvatarVideoError(
        "AVATAR_VIDEO_NOT_READY",
        409,
        "Somente um vídeo pronto pode ser aprovado.",
      );
    }
    return this.updateRow(row, { status: "video_approved", error: null });
  }

  /** Entrega: vídeo aprovado + legenda final com o selo de IA obrigatório. */
  async deliver(id: string, organizationId: string): Promise<AvatarVideo> {
    const row = await this.rowForOrganization(id, organizationId);
    if (row.status !== "video_approved") {
      throw new AvatarVideoError(
        "AVATAR_VIDEO_NOT_APPROVED",
        409,
        "Aprove o vídeo antes de entregá-lo.",
      );
    }
    return this.updateRow(row, { status: "delivered", error: null });
  }

  async cancel(id: string, organizationId: string): Promise<AvatarVideo> {
    const row = await this.rowForOrganization(id, organizationId);
    if (["delivered", "cancelled"].includes(row.status)) {
      throw new AvatarVideoError(
        "AVATAR_VIDEO_NOT_CANCELLABLE",
        409,
        "Este vídeo de avatar já foi entregue ou cancelado.",
      );
    }
    return this.updateRow(row, { status: "cancelled", error: "Cancelado pelo usuário." });
  }

  async getForOrganization(id: string, organizationId: string): Promise<AvatarVideo> {
    return mapVideo(await this.rowForOrganization(id, organizationId));
  }

  async list(organizationId: string, brandId?: string): Promise<AvatarVideo[]> {
    if (this.pool) {
      const values: unknown[] = [organizationId];
      let where = "organization_id=$1";
      if (brandId) {
        values.push(brandId);
        where += ` AND brand_id=$${values.length}`;
      }
      const result = await this.pool.query<AvatarVideoRow>(
        `SELECT * FROM modo_avatar_videos WHERE ${where} ORDER BY created_at DESC LIMIT 100`,
        values,
      );
      return result.rows.map(mapVideo);
    }
    return [...this.memoryVideos.values()]
      .filter(
        (row) => row.organization_id === organizationId && (!brandId || row.brand_id === brandId),
      )
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
      .map(mapVideo);
  }

  /**
   * Credita um pacote avulso (chamado após a confirmação do pagamento no
   * checkout — Woovi/Stripe — ou manualmente pelo admin). O checkout em si
   * ainda não vende pacotes: ver docs/AVATAR-VIDEOS.md.
   */
  async grantPack(input: {
    organizationId: string;
    packSlug: AvatarPackSlug;
  }): Promise<AvatarPackGrant> {
    const pack = AVATAR_PACKS[input.packSlug];
    if (!pack) {
      throw new AvatarVideoError("AVATAR_PACK_NOT_FOUND", 404, "Pacote de avatar não encontrado.");
    }
    const now = this.clock();
    const expiresAt = new Date(now.getTime() + pack.validityDays * 24 * 60 * 60 * 1000);
    const row: AvatarPackRow = {
      id: randomUUID(),
      organization_id: input.organizationId,
      pack_slug: input.packSlug,
      videos_total: pack.videos,
      videos_remaining: pack.videos,
      expires_at: expiresAt,
      created_at: now,
    };
    if (this.pool) {
      const result = await this.pool.query<AvatarPackRow>(
        `INSERT INTO modo_avatar_packs(id, organization_id, pack_slug, videos_total, videos_remaining, expires_at)
         VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
        [
          row.id,
          row.organization_id,
          row.pack_slug,
          row.videos_total,
          row.videos_remaining,
          row.expires_at,
        ],
      );
      return mapPack(result.rows[0]);
    }
    this.memoryPacks.set(row.id, row);
    return mapPack(row);
  }

  async listPacks(organizationId: string): Promise<AvatarPackGrant[]> {
    if (this.pool) {
      const result = await this.pool.query<AvatarPackRow>(
        `SELECT * FROM modo_avatar_packs WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100`,
        [organizationId],
      );
      return result.rows.map(mapPack);
    }
    return [...this.memoryPacks.values()]
      .filter((row) => row.organization_id === organizationId)
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
      .map(mapPack);
  }

  // ---- internals ----

  private assertScriptAllowed(profession: string, script: string, caption: string): void {
    const current = toProfession(profession);
    const ethics = evaluateProfessionalEthics(current, `${script}\n${caption}`);
    const blocks = ethics.findings.filter((finding) => finding.severity === "block");
    if (blocks.length > 0) {
      throw new AvatarVideoError(
        "AVATAR_SCRIPT_BLOCKED",
        409,
        `O roteiro foi bloqueado pelas regras da profissão: ${blocks.map((finding) => finding.message).join("; ")}.`,
      );
    }
    const registry = validateAvatarRegistry(current, caption);
    if (registry.length > 0) {
      throw new AvatarVideoError("AVATAR_REGISTRY_REQUIRED", 409, registry.join(" "));
    }
  }

  private async resolveSource(row: AvatarVideoRow, usage: AvatarUsage): Promise<AvatarVideoSource> {
    const now = this.clock();
    const subscriptionActive = ["active", "retrying"].includes(usage.status);
    if (subscriptionActive) {
      const { remaining } = await this.quotaUsage({
        organizationId: row.organization_id,
        brandId: row.brand_id,
        plan: usage.plan,
      });
      if (remaining > 0) return "plan";
    }
    const pack = await this.findUsablePack(row.organization_id, now);
    if (pack) {
      await this.consumePack(pack.id, row.organization_id);
      return "pack";
    }
    if (!subscriptionActive) {
      throw new AvatarVideoError(
        "AVATAR_PLAN_INACTIVE",
        409,
        "A assinatura não está ativa e não há crédito de pacote avulso. Regularize o plano ou compre um pacote de vídeos de avatar.",
      );
    }
    throw new AvatarVideoError(
      "AVATAR_QUOTA_EXCEEDED",
      402,
      `A cota de vídeos de avatar do plano acabou neste mês. O vídeo extra custa R$ ${AVATAR_EXTRA_VIDEO_PRICE_CENTS / 100} — compre um vídeo avulso ou um pacote para continuar.`,
    );
  }

  private async findUsablePack(organizationId: string, now: Date): Promise<AvatarPackRow | null> {
    if (this.pool) {
      const result = await this.pool.query<AvatarPackRow>(
        `SELECT * FROM modo_avatar_packs
         WHERE organization_id=$1 AND videos_remaining > 0 AND expires_at > $2
         ORDER BY expires_at ASC LIMIT 1`,
        [organizationId, now],
      );
      return result.rows[0] || null;
    }
    return (
      [...this.memoryPacks.values()]
        .filter(
          (pack) =>
            pack.organization_id === organizationId &&
            pack.videos_remaining > 0 &&
            pack.expires_at.getTime() > now.getTime(),
        )
        .sort((a, b) => a.expires_at.getTime() - b.expires_at.getTime())[0] || null
    );
  }

  private async consumePack(packId: string, organizationId: string): Promise<void> {
    if (this.pool) {
      await this.pool.query(
        `UPDATE modo_avatar_packs SET videos_remaining = videos_remaining - 1
         WHERE id=$1 AND organization_id=$2 AND videos_remaining > 0`,
        [packId, organizationId],
      );
      return;
    }
    const pack = this.memoryPacks.get(packId);
    if (pack && pack.organization_id === organizationId && pack.videos_remaining > 0) {
      pack.videos_remaining -= 1;
    }
  }

  private async countPlanVideosThisMonth(input: {
    organizationId: string;
    brandId: string;
    plan: PlanSlug;
  }): Promise<number> {
    const start = monthStart(this.clock());
    const perBrand = avatarQuotaIsPerBrand(input.plan);
    if (this.pool) {
      const values: unknown[] = [input.organizationId, start];
      // Só conta o vídeo que de fato foi gerado (render_count > 0): rascunho
      // aprovado ou falhado não consome a cota do plano.
      let where =
        "organization_id=$1 AND source='plan' AND render_count > 0 AND status NOT IN ('cancelled') AND created_at >= $2";
      if (perBrand) {
        values.push(input.brandId);
        where += ` AND brand_id=$${values.length}`;
      }
      const result = await this.pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM modo_avatar_videos WHERE ${where}`,
        values,
      );
      return Number(result.rows[0]?.count || 0);
    }
    return [...this.memoryVideos.values()].filter(
      (row) =>
        row.organization_id === input.organizationId &&
        row.source === "plan" &&
        row.render_count > 0 &&
        row.status !== "cancelled" &&
        row.created_at.getTime() >= start.getTime() &&
        (!perBrand || row.brand_id === input.brandId),
    ).length;
  }

  private async rowForOrganization(id: string, organizationId: string): Promise<AvatarVideoRow> {
    if (this.pool) {
      const result = await this.pool.query<AvatarVideoRow>(
        `SELECT * FROM modo_avatar_videos WHERE id=$1 AND organization_id=$2 LIMIT 1`,
        [id, organizationId],
      );
      if (!result.rows[0]) {
        throw new AvatarVideoError(
          "AVATAR_VIDEO_NOT_FOUND",
          404,
          "Vídeo de avatar não encontrado nesta organização.",
        );
      }
      return result.rows[0];
    }
    const row = this.memoryVideos.get(id);
    if (!row || row.organization_id !== organizationId) {
      throw new AvatarVideoError(
        "AVATAR_VIDEO_NOT_FOUND",
        404,
        "Vídeo de avatar não encontrado nesta organização.",
      );
    }
    return row;
  }

  private async updateRow(
    row: AvatarVideoRow,
    patch: Partial<{
      status: AvatarVideoStatus;
      source: AvatarVideoSource;
      video_url: string | null;
      render_count: number;
      free_rerenders_used: number;
      error: string | null;
    }>,
  ): Promise<AvatarVideo> {
    // Sempre parte do estado atual persistido: render/rerender chamam
    // updateRow duas vezes e a segunda não pode desfazer a primeira.
    const current = await this.rowForOrganization(row.id, row.organization_id);
    const updated: AvatarVideoRow = {
      ...current,
      status: patch.status ?? current.status,
      source: patch.source ?? current.source,
      video_url: patch.video_url !== undefined ? patch.video_url : current.video_url,
      render_count: patch.render_count ?? current.render_count,
      free_rerenders_used: patch.free_rerenders_used ?? current.free_rerenders_used,
      error: patch.error !== undefined ? patch.error : current.error,
      updated_at: this.clock(),
    };
    if (this.pool) {
      const result = await this.pool.query<AvatarVideoRow>(
        `UPDATE modo_avatar_videos
         SET status=$3, source=$4, video_url=$5, render_count=$6, free_rerenders_used=$7, error=$8, updated_at=NOW()
         WHERE id=$1 AND organization_id=$2 RETURNING *`,
        [
          updated.id,
          updated.organization_id,
          updated.status,
          updated.source,
          updated.video_url,
          updated.render_count,
          updated.free_rerenders_used,
          updated.error,
        ],
      );
      return mapVideo(result.rows[0]);
    }
    this.memoryVideos.set(updated.id, updated);
    return mapVideo(updated);
  }
}
