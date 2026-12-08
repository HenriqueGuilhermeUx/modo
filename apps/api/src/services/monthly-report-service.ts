import type { MonthlyClientReport } from "@modo/contracts/marketplace";
import { randomUUID } from "node:crypto";
import pg, { type Pool } from "pg";

const { Pool: PgPool } = pg;

/**
 * Relatório mensal por cliente (Fase C, especificação §3.6, §4.5 e §5).
 *
 * O relatório é gerado mesmo sem parceiro: o plano Presença já promete
 * "relatório mensal do que funcionou". O marketplace só acrescenta o espelho
 * no painel do parceiro e os pedidos de transbordo.
 *
 * Fontes (todas já existem no código):
 * - peças criadas/aprovadas e créditos: `modo_content_requests`;
 * - peças publicadas e métricas: `modo_native_social_publications` +
 *   `modo_native_social_analytics`;
 * - transbordo: `modo_human_support_requests`.
 *
 * Cada fonte é consultada com tolerância a tabela ausente (código 42P01):
 * numa implantação parcial a fonte soma zero em vez de derrubar o relatório.
 * Sem Postgres, o serviço gera um relatório vazio em memória, marcado com
 * `source: "memory"`, para o modo demonstração — nunca inventa números.
 */

export class MonthlyReportError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "MonthlyReportError";
  }
}

export const MONTH_PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function currentPeriod(now = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/** Janela [start, end) do mês, em UTC. */
export function monthRange(period: string): { start: Date; end: Date } {
  if (!MONTH_PERIOD_RE.test(period)) {
    throw new MonthlyReportError("INVALID_PERIOD", 400, "Período inválido. Use o formato YYYY-MM.");
  }
  const [year, month] = period.split("-").map(Number);
  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 1)),
  };
}

export interface MonthlyReportPieceRow {
  channel: string;
  contentType: string;
  status: string;
  creditsCharged: number;
  createdAt: string;
  approvedAt: string | null;
}

export interface MonthlyReportPublicationRow {
  provider: string;
  publishedAt: string | null;
}

export interface MonthlyReportSupportRow {
  status: string;
  createdAt: string;
}

export interface MonthlyReportMetricsInput {
  views: number | null;
  interactions: number | null;
  profileVisits: number | null;
}

export interface AggregateMonthlyInput {
  pieces: MonthlyReportPieceRow[];
  publications: MonthlyReportPublicationRow[];
  supportRequests: MonthlyReportSupportRow[];
  metrics: MonthlyReportMetricsInput;
  source: string;
  period: string;
}

export interface AggregatedMonthlyReport {
  piecesCreated: number;
  piecesApproved: number;
  piecesPublished: number;
  creditsConsumed: number;
  supportRequests: number;
  byChannel: Record<string, number>;
  byContentType: Record<string, number>;
  supportRequestsByStatus: Record<string, number>;
  metrics: MonthlyReportMetricsInput;
  recommendation: string[];
}

const CHANNEL_LABELS: Record<string, string> = {
  Instagram: "Instagram",
  instagram: "Instagram",
  Facebook: "Facebook",
  facebook: "Facebook",
  LinkedIn: "LinkedIn",
  linkedin: "LinkedIn",
  Threads: "Threads",
  threads: "Threads",
};

/**
 * Agregação pura (testável sem banco): conta peças, créditos e transbordo e
 * monta a recomendação do próximo mês a partir do que funcionou.
 */
export function aggregateMonthlyReport(input: AggregateMonthlyInput): AggregatedMonthlyReport {
  const { start, end } = monthRange(input.period);
  const inRange = (value: string | null) => {
    if (!value) return false;
    const date = new Date(value);
    return date >= start && date < end;
  };
  const byChannel: Record<string, number> = {};
  const byContentType: Record<string, number> = {};
  let piecesCreated = 0;
  let piecesApproved = 0;
  let creditsConsumed = 0;
  for (const piece of input.pieces) {
    if (inRange(piece.createdAt)) {
      piecesCreated += 1;
      creditsConsumed += piece.creditsCharged;
      const channel = CHANNEL_LABELS[piece.channel] ?? piece.channel;
      byChannel[channel] = (byChannel[channel] ?? 0) + 1;
      byContentType[piece.contentType] = (byContentType[piece.contentType] ?? 0) + 1;
    }
    if (inRange(piece.approvedAt)) piecesApproved += 1;
  }
  const piecesPublished = input.publications.filter((item) => inRange(item.publishedAt)).length;
  const supportRequestsByStatus: Record<string, number> = {};
  for (const item of input.supportRequests) {
    supportRequestsByStatus[item.status] = (supportRequestsByStatus[item.status] ?? 0) + 1;
  }
  const supportRequests = input.supportRequests.length;

  const recommendation: string[] = [];
  const bestChannel = Object.entries(byChannel).sort((a, b) => b[1] - a[1])[0];
  if (piecesPublished === 0) {
    recommendation.push(
      "Nenhuma peça foi publicada neste mês. Revise as aprovações pendentes e publique o que já está aprovado antes de criar material novo.",
    );
  } else if (bestChannel) {
    recommendation.push(
      `O canal com mais peças criadas foi ${bestChannel[0]} (${bestChannel[1]}). Repita o formato que funcionou por lá na próxima semana.`,
    );
  }
  if (piecesApproved > piecesPublished) {
    recommendation.push(
      `${piecesApproved - piecesPublished} peça(s) aprovada(s) ainda não publicada(s). Publique para transformar aprovação em presença.`,
    );
  }
  if (supportRequests > 0) {
    recommendation.push(
      `${supportRequests} pedido(s) de ajuda humana neste mês. Use o resumo do atendimento para alimentar a memória da marca.`,
    );
  }
  if (input.source === "memory") {
    recommendation.push(
      "Relatório gerado sem banco de dados conectado: os números refletem apenas o período atual em memória. Conecte o Postgres para agregar o histórico real.",
    );
  }
  if (recommendation.length === 0) {
    recommendation.push(
      "Mês sem movimento registrado. Crie a próxima semana para manter a constância.",
    );
  }

  return {
    piecesCreated,
    piecesApproved,
    piecesPublished,
    creditsConsumed,
    supportRequests,
    byChannel,
    byContentType,
    supportRequestsByStatus,
    metrics: input.metrics,
    recommendation,
  };
}

/** SQL idempotente da tabela `modo_monthly_client_reports` (§4.5). */
export const MONTHLY_REPORT_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS modo_monthly_client_reports (
    id TEXT PRIMARY KEY,
    brand_id TEXT NOT NULL,
    organization_id TEXT NOT NULL,
    period TEXT NOT NULL,
    pieces_created INTEGER NOT NULL DEFAULT 0,
    pieces_approved INTEGER NOT NULL DEFAULT 0,
    pieces_published INTEGER NOT NULL DEFAULT 0,
    credits_consumed INTEGER NOT NULL DEFAULT 0,
    support_requests INTEGER NOT NULL DEFAULT 0,
    report_json JSONB NOT NULL DEFAULT '{}',
    pdf_url TEXT,
    emailed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (brand_id, period)
  );
  CREATE INDEX IF NOT EXISTS modo_monthly_client_reports_org_period_idx
    ON modo_monthly_client_reports(organization_id, period);
`;

type Queryable = { query: Pool["query"] };

interface MonthlyReportServiceOptions {
  databaseUrl?: string;
  databaseSsl?: boolean;
  /** Pool injetável (testes usam um falso; produção usa o pool real). */
  pool?: Queryable;
}

type ReportRow = {
  id: string;
  brand_id: string;
  brand_name: string | null;
  organization_id: string;
  period: string;
  pieces_created: number;
  pieces_approved: number;
  pieces_published: number;
  credits_consumed: number;
  support_requests: number;
  report_json: AggregatedMonthlyReport & { source: string };
  pdf_url: string | null;
  emailed_at: Date | null;
  created_at: Date;
};

function mapReportRow(row: ReportRow): MonthlyClientReport {
  return {
    id: row.id,
    brandId: row.brand_id,
    brandName: row.brand_name,
    organizationId: row.organization_id,
    period: row.period,
    piecesCreated: row.pieces_created,
    piecesApproved: row.pieces_approved,
    piecesPublished: row.pieces_published,
    creditsConsumed: row.credits_consumed,
    supportRequests: row.support_requests,
    reportJson: row.report_json,
    pdfUrl: row.pdf_url,
    emailedAt: row.emailed_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
  };
}

function isMissingTable(error: unknown): boolean {
  return (error as { code?: string }).code === "42P01";
}

export class MonthlyReportService {
  private readonly pool?: Queryable;
  private readonly realPool?: Pool;
  private readonly memory = new Map<string, MonthlyClientReport>();

  constructor(options: MonthlyReportServiceOptions = {}) {
    if (options.pool) {
      this.pool = options.pool;
    } else if (options.databaseUrl) {
      this.realPool = new PgPool({
        connectionString: options.databaseUrl,
        ssl: options.databaseSsl ? { rejectUnauthorized: false } : undefined,
        max: 3,
      });
      this.pool = this.realPool;
    }
  }

  get storage(): "postgres" | "memory" {
    return this.pool ? "postgres" : "memory";
  }

  async initialize() {
    if (!this.pool) return;
    await this.pool.query(MONTHLY_REPORT_SCHEMA_SQL);
  }

  async close() {
    await this.realPool?.end();
  }

  private memoryKey(brandId: string, period: string) {
    return `${brandId}:${period}`;
  }

  async get(brandId: string, period: string): Promise<MonthlyClientReport | null> {
    if (!this.pool) return this.memory.get(this.memoryKey(brandId, period)) ?? null;
    const result = await this.pool.query<ReportRow>(
      `SELECT * FROM modo_monthly_client_reports WHERE brand_id=$1 AND period=$2 LIMIT 1`,
      [brandId, period],
    );
    return result.rows[0] ? mapReportRow(result.rows[0]) : null;
  }

  /**
   * Gera (ou regenera) o relatório do mês. Idempotente por (brand, period):
   * gerar de novo no mesmo mês atualiza os números em vez de duplicar.
   */
  async generate(
    brandId: string,
    organizationId: string,
    period: string,
    brandName: string | null = null,
  ): Promise<MonthlyClientReport> {
    const { start, end } = monthRange(period);
    if (!this.pool) {
      const aggregated = aggregateMonthlyReport({
        pieces: [],
        publications: [],
        supportRequests: [],
        metrics: { views: null, interactions: null, profileVisits: null },
        source: "memory",
        period,
      });
      const report: MonthlyClientReport = {
        id: randomUUID(),
        brandId,
        brandName,
        organizationId,
        period,
        piecesCreated: 0,
        piecesApproved: 0,
        piecesPublished: 0,
        creditsConsumed: 0,
        supportRequests: 0,
        reportJson: { ...aggregated, source: "memory" },
        pdfUrl: null,
        emailedAt: null,
        createdAt: new Date().toISOString(),
      };
      this.memory.set(this.memoryKey(brandId, period), report);
      return report;
    }

    const resolvedBrandName = brandName ?? (await this.queryBrandName(brandId)) ?? null;
    const [pieces, publications, supportRequests, metrics] = await Promise.all([
      this.queryPieces(brandId, start, end),
      this.queryPublications(brandId, start, end),
      this.querySupportRequests(brandId, start, end),
      this.queryMetrics(brandId, start, end),
    ]);
    const aggregated = aggregateMonthlyReport({
      pieces,
      publications,
      supportRequests,
      metrics,
      source: "postgres",
      period,
    });
    const details = { ...aggregated, source: "postgres" };
    const result = await this.pool.query<ReportRow>(
      `INSERT INTO modo_monthly_client_reports(
         id, brand_id, organization_id, period, pieces_created, pieces_approved,
         pieces_published, credits_consumed, support_requests, report_json
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (brand_id, period) DO UPDATE SET
         pieces_created=EXCLUDED.pieces_created,
         pieces_approved=EXCLUDED.pieces_approved,
         pieces_published=EXCLUDED.pieces_published,
         credits_consumed=EXCLUDED.credits_consumed,
         support_requests=EXCLUDED.support_requests,
         report_json=EXCLUDED.report_json
       RETURNING *`,
      [
        randomUUID(),
        brandId,
        organizationId,
        period,
        aggregated.piecesCreated,
        aggregated.piecesApproved,
        aggregated.piecesPublished,
        aggregated.creditsConsumed,
        aggregated.supportRequests,
        JSON.stringify(details),
      ],
    );
    const stored = mapReportRow(result.rows[0]);
    return { ...stored, brandName: resolvedBrandName };
  }

  async getOrGenerate(
    brandId: string,
    organizationId: string,
    period: string,
    brandName: string | null = null,
  ): Promise<MonthlyClientReport> {
    const existing = await this.get(brandId, period);
    if (existing) return existing;
    return this.generate(brandId, organizationId, period, brandName);
  }

  async listForBrands(
    brands: Array<{ brandId: string; organizationId: string; brandName?: string | null }>,
    period: string,
  ): Promise<MonthlyClientReport[]> {
    const reports: MonthlyClientReport[] = [];
    for (const brand of brands) {
      reports.push(
        await this.getOrGenerate(
          brand.brandId,
          brand.organizationId,
          period,
          brand.brandName ?? null,
        ),
      );
    }
    return reports;
  }

  // --- Leituras do vínculo parceiro ↔ marca (§4.2) -------------------------
  // O módulo de vínculos é da Fase A (outra frente). Estas leituras toleram
  // a tabela ainda não existir: sem ela, o parceiro simplesmente não tem
  // marcas vinculadas — nunca derrubam o relatório.

  /** Parceiro dono da conta (por usuário MODO), ou null. */
  async findPartnerByUserId(userId: string): Promise<{ id: string } | null> {
    if (!this.pool) return null;
    try {
      const result = await this.pool.query<{ id: string }>(
        `SELECT id FROM modo_partners WHERE user_id=$1 LIMIT 1`,
        [userId],
      );
      return result.rows[0] ?? null;
    } catch (error) {
      if (isMissingTable(error)) return null;
      throw error;
    }
  }

  /** Marcas com vínculo ativo do parceiro. */
  async listPartnerBrandIds(
    partnerId: string,
  ): Promise<Array<{ brandId: string; organizationId: string }>> {
    if (!this.pool) return [];
    try {
      const result = await this.pool.query<{
        brand_id: string;
        organization_id: string;
      }>(
        `SELECT brand_id, organization_id FROM modo_partner_brand_links
         WHERE partner_id=$1 AND status='active'`,
        [partnerId],
      );
      return result.rows.map((row) => ({
        brandId: row.brand_id,
        organizationId: row.organization_id,
      }));
    } catch (error) {
      if (isMissingTable(error)) return [];
      throw error;
    }
  }

  /** Parceiro principal vinculado a uma marca (leitura do portal do cliente). */
  async getBrandPartner(brandId: string): Promise<{
    partnerId: string;
    displayName: string;
    companyName: string;
    instagramUrl: string;
    role: string;
    canCreate: boolean;
    canApprove: boolean;
    canPublish: boolean;
    canViewMetrics: boolean;
    status: string;
    acceptedAt: string | null;
  } | null> {
    if (!this.pool) return null;
    try {
      const result = await this.pool.query<{
        partner_id: string;
        display_name: string;
        company_name: string;
        instagram_url: string;
        role: string;
        can_create: boolean;
        can_approve: boolean;
        can_publish: boolean;
        can_view_metrics: boolean;
        status: string;
        accepted_at: Date | null;
      }>(
        `SELECT l.partner_id, p.display_name, p.company_name, p.instagram_url,
                l.role, l.can_create, l.can_approve, l.can_publish, l.can_view_metrics,
                l.status, l.accepted_at
         FROM modo_partner_brand_links l
         JOIN modo_partners p ON p.id = l.partner_id
         WHERE l.brand_id=$1 AND l.status='active'
         ORDER BY CASE l.role WHEN 'primary' THEN 0 ELSE 1 END
         LIMIT 1`,
        [brandId],
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        partnerId: row.partner_id,
        displayName: row.display_name,
        companyName: row.company_name,
        instagramUrl: row.instagram_url,
        role: row.role,
        canCreate: row.can_create,
        canApprove: row.can_approve,
        canPublish: row.can_publish,
        canViewMetrics: row.can_view_metrics,
        status: row.status,
        acceptedAt: row.accepted_at?.toISOString() ?? null,
      };
    } catch (error) {
      if (isMissingTable(error)) return null;
      throw error;
    }
  }

  // --- Fontes de dados -----------------------------------------------------

  private async queryBrandName(brandId: string): Promise<string | null> {
    try {
      const result = await this.pool!.query<{ name: string }>(
        `SELECT name FROM modo_brands WHERE id=$1 LIMIT 1`,
        [brandId],
      );
      return result.rows[0]?.name ?? null;
    } catch (error) {
      if (isMissingTable(error)) return null;
      throw error;
    }
  }

  private async queryPieces(
    brandId: string,
    start: Date,
    end: Date,
  ): Promise<MonthlyReportPieceRow[]> {
    try {
      const result = await this.pool!.query<{
        channel: string;
        content_type: string;
        status: string;
        credits_charged: number;
        created_at: Date;
        approved_at: Date | null;
      }>(
        `SELECT channel, content_type, status, credits_charged, created_at, approved_at
         FROM modo_content_requests
         WHERE brand_id=$1
           AND (created_at >= $2 AND created_at < $3
             OR approved_at >= $2 AND approved_at < $3)`,
        [brandId, start, end],
      );
      return result.rows.map((row) => ({
        channel: row.channel,
        contentType: row.content_type,
        status: row.status,
        creditsCharged: row.credits_charged,
        createdAt: row.created_at.toISOString(),
        approvedAt: row.approved_at?.toISOString() ?? null,
      }));
    } catch (error) {
      if (isMissingTable(error)) return [];
      throw error;
    }
  }

  private async queryPublications(
    brandId: string,
    start: Date,
    end: Date,
  ): Promise<MonthlyReportPublicationRow[]> {
    try {
      const result = await this.pool!.query<{ provider: string; published_at: Date | null }>(
        `SELECT provider, published_at
         FROM modo_native_social_publications
         WHERE brand_id=$1 AND status='published'
           AND published_at >= $2 AND published_at < $3`,
        [brandId, start, end],
      );
      return result.rows.map((row) => ({
        provider: row.provider,
        publishedAt: row.published_at?.toISOString() ?? null,
      }));
    } catch (error) {
      if (isMissingTable(error)) return [];
      throw error;
    }
  }

  private async querySupportRequests(
    brandId: string,
    start: Date,
    end: Date,
  ): Promise<MonthlyReportSupportRow[]> {
    try {
      const result = await this.pool!.query<{ status: string; created_at: Date }>(
        `SELECT status, created_at FROM modo_human_support_requests
         WHERE brand_id=$1 AND created_at >= $2 AND created_at < $3`,
        [brandId, start, end],
      );
      return result.rows.map((row) => ({
        status: row.status,
        createdAt: row.created_at.toISOString(),
      }));
    } catch (error) {
      if (isMissingTable(error)) return [];
      throw error;
    }
  }

  private async queryMetrics(
    brandId: string,
    start: Date,
    end: Date,
  ): Promise<MonthlyReportMetricsInput> {
    const empty = { views: null, interactions: null, profileVisits: null };
    try {
      const result = await this.pool!.query<{ metrics: Record<string, unknown> }>(
        `SELECT a.metrics FROM modo_native_social_analytics a
         JOIN modo_native_social_publications p ON p.id = a.publication_id
         WHERE p.brand_id=$1 AND p.status='published'
           AND p.published_at >= $2 AND p.published_at < $3
           AND a.collected_at = (
             SELECT MAX(collected_at) FROM modo_native_social_analytics
             WHERE publication_id = p.id
           )`,
        [brandId, start, end],
      );
      if (!result.rows.length) return empty;
      let views: number | null = null;
      let interactions: number | null = null;
      let profileVisits: number | null = null;
      const num = (value: unknown) => (typeof value === "number" ? value : null);
      for (const { metrics } of result.rows) {
        const view = num(metrics.views) ?? num(metrics.reach) ?? num(metrics.impressions);
        if (view !== null) views = (views ?? 0) + view;
        const likes = num(metrics.likes) ?? 0;
        const comments = num(metrics.comments) ?? 0;
        const shares = num(metrics.shares) ?? 0;
        const saves = num(metrics.saves) ?? 0;
        const total = likes + comments + shares + saves;
        if (total > 0) interactions = (interactions ?? 0) + total;
        const visits = num(metrics.profile_visits) ?? num(metrics.profileVisits);
        if (visits !== null) profileVisits = (profileVisits ?? 0) + visits;
      }
      return { views, interactions, profileVisits };
    } catch (error) {
      if (isMissingTable(error)) return empty;
      throw error;
    }
  }
}
