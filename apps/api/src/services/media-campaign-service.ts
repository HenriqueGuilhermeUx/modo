import { randomUUID } from "node:crypto";
import pg from "pg";
export class MediaCampaignError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
type Provider = "google_ads" | "meta_ads";
type Status = "draft" | "review" | "ready";
export type MediaCampaignActivation = {
  status?: "activated";
  approvalId?: string;
  customerId?: string;
  budgetResourceName?: string;
  campaignResourceName?: string;
  adGroupResourceName?: string;
  adResourceName?: string;
  keywordResourceNames?: string[];
  keywordsError?: string;
  dailyBudgetMicros?: number;
  monthlyBudget?: number;
  activatedAt?: string;
  alreadyActivated?: boolean;
};
export type MediaCampaignAdCopy = {
  headlines: string[];
  descriptions: string[];
  finalUrl: string;
  keywords: string[];
  cpcBrl?: number;
};
export type MediaCampaignActivationInput = {
  confirmActivation?: boolean;
  approvalId?: string;
  finalUrl?: string;
  headlines?: string[];
  descriptions?: string[];
  keywords?: string[];
  cpcBrl?: number;
};
export type MediaCampaignActivationExecutor = (
  campaign: any,
  adCopy: MediaCampaignAdCopy,
) => Promise<Omit<MediaCampaignActivation, "status" | "approvalId" | "activatedAt">>;
export class MediaCampaignService {
  private pool?: pg.Pool;
  private items = new Map<string, any>();
  private activationLog: any[] = [];
  public readonly storage: "postgres" | "memory";
  constructor(private options: { databaseUrl?: string; databaseSsl?: boolean }) {
    this.storage = options.databaseUrl ? "postgres" : "memory";
    if (options.databaseUrl)
      this.pool = new pg.Pool({
        connectionString: options.databaseUrl,
        ssl: options.databaseSsl ? { rejectUnauthorized: false } : undefined,
      });
  }
  private owner(c: any) {
    const id = c?.organization?.id || c?.organizationId || c?.user?.id || c?.id;
    if (!id) throw new MediaCampaignError("OWNER_REQUIRED", 401, "Sessão inválida.");
    return String(id);
  }
  async initialize() {
    if (!this.pool) return;
    await this.pool.query(
      `create table if not exists media_campaign_drafts(id uuid primary key,owner_id text not null,project_id uuid not null references demand_projects(id) on delete cascade,provider text not null,name text not null,status text not null default 'draft',monthly_budget numeric not null default 0,plan jsonb not null default '{}'::jsonb,review jsonb not null default '{}'::jsonb,created_at timestamptz not null default now(),updated_at timestamptz not null default now())`,
    );
    await this.pool.query(
      `create index if not exists idx_media_campaign_owner on media_campaign_drafts(owner_id,created_at desc)`,
    );
    // Activation record: Google resource names + approval id, for idempotency.
    await this.pool.query(
      `alter table media_campaign_drafts add column if not exists activation jsonb not null default '{}'::jsonb`,
    );
    // Audit log for every activation attempt (success, duplicate, failure).
    await this.pool.query(
      `create table if not exists media_campaign_activation_log(id uuid primary key, campaign_id uuid not null, owner_id text not null, approval_id text, customer_id text, status text not null, monthly_budget numeric not null default 0, resource_names jsonb not null default '{}'::jsonb, error text, created_at timestamptz not null default now())`,
    );
    await this.pool.query(
      `create index if not exists idx_media_campaign_activation_log on media_campaign_activation_log(campaign_id, created_at desc)`,
    );
  }
  async close() {
    await this.pool?.end();
  }
  private provider(v: any): Provider {
    if (v !== "google_ads" && v !== "meta_ads")
      throw new MediaCampaignError("INVALID_PROVIDER", 400, "Canal de mídia inválido.");
    return v;
  }
  async create(context: any, input: any) {
    const owner = this.owner(context),
      provider = this.provider(input?.provider),
      projectId = String(input?.projectId || "");
    if (!projectId) throw new MediaCampaignError("PROJECT_REQUIRED", 400, "Projeto obrigatório.");
    if (this.pool) {
      const p = await this.pool.query(
        `select id,business,offer,monthly_budget::float8 as budget from demand_projects where id=$1 and owner_id=$2`,
        [projectId, owner],
      );
      if (!p.rowCount)
        throw new MediaCampaignError("PROJECT_NOT_FOUND", 404, "Projeto não encontrado.");
      const project = p.rows[0],
        id = randomUUID(),
        name = String(input?.name || `${project.business} | ${project.offer}`).slice(0, 160),
        budget = Math.max(0, Number(input?.monthlyBudget ?? project.budget ?? 0)),
        plan = input?.plan && typeof input.plan === "object" ? input.plan : {};
      await this.pool.query(
        `insert into media_campaign_drafts(id,owner_id,project_id,provider,name,monthly_budget,plan) values($1,$2,$3,$4,$5,$6,$7::jsonb)`,
        [id, owner, projectId, provider, name, budget, JSON.stringify(plan)],
      );
      return this.get(context, id);
    }
    const id = randomUUID(),
      row = {
        id,
        ownerId: owner,
        projectId,
        provider,
        name: String(input?.name || "Campanha MODO").slice(0, 160),
        status: "draft" as Status,
        monthlyBudget: Math.max(0, Number(input?.monthlyBudget || 0)),
        plan: input?.plan || {},
        review: {},
        activation: {},
        createdAt: new Date().toISOString(),
      };
    this.items.set(id, row);
    return row;
  }
  async list(context: any, projectId?: string) {
    const owner = this.owner(context);
    if (this.pool) {
      const q = projectId
        ? `select id,project_id as "projectId",provider,name,status,monthly_budget::float8 as "monthlyBudget",plan,review,activation,created_at as "createdAt",updated_at as "updatedAt" from media_campaign_drafts where owner_id=$1 and project_id=$2 order by created_at desc`
        : `select id,project_id as "projectId",provider,name,status,monthly_budget::float8 as "monthlyBudget",plan,review,activation,created_at as "createdAt",updated_at as "updatedAt" from media_campaign_drafts where owner_id=$1 order by created_at desc`;
      return (await this.pool.query(q, projectId ? [owner, projectId] : [owner])).rows;
    }
    return [...this.items.values()].filter(
      (x) => x.ownerId === owner && (!projectId || x.projectId === projectId),
    );
  }
  async get(context: any, id: string) {
    const owner = this.owner(context);
    if (this.pool) {
      const { rows } = await this.pool.query(
        `select id,project_id as "projectId",provider,name,status,monthly_budget::float8 as "monthlyBudget",plan,review,activation,created_at as "createdAt",updated_at as "updatedAt" from media_campaign_drafts where id=$1 and owner_id=$2`,
        [id, owner],
      );
      if (!rows[0]) throw new MediaCampaignError("NOT_FOUND", 404, "Campanha não encontrada.");
      return rows[0];
    }
    const row = this.items.get(id);
    if (!row || row.ownerId !== owner)
      throw new MediaCampaignError("NOT_FOUND", 404, "Campanha não encontrada.");
    return row;
  }
  async submitReview(context: any, id: string) {
    const owner = this.owner(context);
    if (this.pool) {
      const r = await this.pool.query(
        `update media_campaign_drafts set status='review',updated_at=now() where id=$1 and owner_id=$2 and status='draft' returning id`,
        [id, owner],
      );
      if (!r.rowCount)
        throw new MediaCampaignError("INVALID_STATE", 409, "A campanha não está em rascunho.");
      return this.get(context, id);
    }
    const row = await this.get(context, id);
    if (row.status !== "draft")
      throw new MediaCampaignError("INVALID_STATE", 409, "A campanha não está em rascunho.");
    row.status = "review";
    return row;
  }
  async markReady(context: any, id: string, input: any) {
    const owner = this.owner(context),
      row = await this.get(context, id);
    if (row.status !== "review")
      throw new MediaCampaignError("INVALID_STATE", 409, "Envie a campanha para revisão primeiro.");
    const approved = input?.approved === true;
    if (!approved)
      throw new MediaCampaignError("APPROVAL_REQUIRED", 400, "Confirme a revisão da campanha.");
    if (this.pool) {
      const connection = await this.pool.query(
        `select id from media_connections where owner_id=$1 and provider=$2 and status='connected' limit 1`,
        [owner, row.provider],
      );
      if (!connection.rowCount)
        throw new MediaCampaignError(
          "MEDIA_NOT_CONNECTED",
          409,
          "Conecte uma conta de mídia autorizada antes de deixar a campanha pronta.",
        );
      const review = {
        approved: true,
        approvedAt: new Date().toISOString(),
        budgetConfirmed: Number(row.monthlyBudget),
      };
      await this.pool.query(
        `update media_campaign_drafts set status='ready',review=$1::jsonb,updated_at=now() where id=$2 and owner_id=$3`,
        [JSON.stringify(review), id, owner],
      );
      return this.get(context, id);
    }
    throw new MediaCampaignError(
      "MEDIA_NOT_CONNECTED",
      409,
      "Conecte uma conta de mídia autorizada antes de deixar a campanha pronta.",
    );
  }

  // ---------------------------------------------------------------------------
  // Activation (v1) — gates + idempotency + persistence + audit.
  //
  // Order of checks (cheapest / safest first, no external call until all
  // local gates pass):
  //   1. confirmActivation === true (explicit human confirmation)
  //   2. provider === google_ads (only provider with an activation executor)
  //   3. status === 'ready'
  //   4. review.approved === true (with approvedAt timestamp)
  //   5. monthlyBudget > 0 and <= cap (default R$500, env-overridable)
  //   6. final URL present (in the request or in the campaign plan)
  // Idempotency: same campaign + same approvalId never creates a second
  // Google campaign — it returns the stored resource names with
  // alreadyActivated: true. A different approvalId on an already activated
  // campaign is rejected (ALREADY_ACTIVATED) instead of duplicating spend
  // surface. The executor (GoogleAdsService) is injected so this service
  // stays testable without real Google calls.
  // ---------------------------------------------------------------------------
  private async logActivation(entry: any) {
    if (this.pool) {
      try {
        await this.pool.query(
          `insert into media_campaign_activation_log(id,campaign_id,owner_id,approval_id,customer_id,status,monthly_budget,resource_names,error) values($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
          [
            randomUUID(),
            entry.campaignId,
            entry.ownerId,
            entry.approvalId || null,
            entry.customerId || null,
            entry.status,
            entry.monthlyBudget || 0,
            JSON.stringify(entry.resourceNames || {}),
            entry.error || null,
          ],
        );
      } catch {
        // Audit must never mask the activation outcome.
      }
    } else {
      this.activationLog.push({ ...entry, createdAt: new Date().toISOString() });
    }
  }

  listActivationLog(context: any, campaignId: string) {
    const owner = this.owner(context);
    return this.activationLog.filter(
      (x) => x.campaignId === campaignId && x.ownerId === owner,
    );
  }

  private buildAdCopy(campaign: any, input: MediaCampaignActivationInput): MediaCampaignAdCopy {
    const plan = (campaign.plan && typeof campaign.plan === "object" ? campaign.plan : {}) as any;
    const finalUrl = String(input.finalUrl || plan.finalUrl || plan.landingUrl || "").trim();
    if (!finalUrl)
      throw new MediaCampaignError(
        "FINAL_URL_REQUIRED",
        400,
        "Informe a URL final (landing) do anúncio para ativar a campanha.",
      );
    const pick = (values: unknown[], fallback: string[]) => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const v of [...values, ...fallback]) {
        const t = String(v || "").trim();
        if (t && !seen.has(t.toLowerCase())) {
          seen.add(t.toLowerCase());
          out.push(t);
        }
      }
      return out;
    };
    const headlines = pick(
      [...(input.headlines || []), ...(plan.headlines || [])],
      [campaign.name, plan.offer, plan.business, "Saiba mais", "Fale conosco"],
    )
      .map((h) => h.slice(0, 30))
      .filter(Boolean)
      .slice(0, 15);
    const descriptions = pick(
      [...(input.descriptions || []), ...(plan.descriptions || [])],
      ["Conheça a oferta e fale com a nossa equipe.", "Atendimento e proposta sem compromisso."],
    )
      .map((d) => d.slice(0, 90))
      .filter(Boolean)
      .slice(0, 4);
    const keywords = pick([...(input.keywords || []), ...(plan.keywords || [])], []).slice(0, 20);
    const cpcBrl = Number(input.cpcBrl ?? plan.cpc ?? plan.cpcBrl ?? 0.5);
    return { headlines, descriptions, finalUrl, keywords, cpcBrl };
  }

  async activate(
    context: any,
    id: string,
    input: MediaCampaignActivationInput,
    options: { capBrl?: number; executor: MediaCampaignActivationExecutor },
  ) {
    const owner = this.owner(context);
    if (input?.confirmActivation !== true)
      throw new MediaCampaignError(
        "ACTIVATION_CONFIRMATION_REQUIRED",
        400,
        "Confirme explicitamente a ativação (confirmActivation=true).",
      );
    const campaign = await this.get(context, id);
    if (campaign.provider !== "google_ads")
      throw new MediaCampaignError(
        "ACTIVATION_PROVIDER_UNSUPPORTED",
        400,
        "Ativação v1 só existe para Google Ads.",
      );
    if (campaign.status !== "ready")
      throw new MediaCampaignError(
        "ACTIVATION_NOT_READY",
        409,
        "A campanha precisa estar pronta (ready) e aprovada antes da ativação.",
      );
    const review = campaign.review || {};
    if (review.approved !== true || !review.approvedAt)
      throw new MediaCampaignError(
        "ACTIVATION_NOT_APPROVED",
        409,
        "A campanha precisa de aprovação registrada (approved=true com data) antes da ativação.",
      );
    const capBrl = Number(options.capBrl) > 0 ? Number(options.capBrl) : 500;
    const monthlyBudget = Number(campaign.monthlyBudget || 0);
    if (!Number.isFinite(monthlyBudget) || monthlyBudget <= 0 || monthlyBudget > capBrl)
      throw new MediaCampaignError(
        "ACTIVATION_OVER_CAP",
        400,
        `Orçamento mensal R$${monthlyBudget} fora do limite de ativação (R$${capBrl}).`,
      );
    const approvalId = String(input.approvalId || review.approvedAt || "approval");
    const existing = (campaign.activation || {}) as MediaCampaignActivation;
    if (existing.status === "activated") {
      if (existing.approvalId === approvalId) {
        await this.logActivation({
          campaignId: id,
          ownerId: owner,
          approvalId,
          customerId: existing.customerId,
          status: "duplicate",
          monthlyBudget,
          resourceNames: existing,
        });
        return { ...campaign, activation: { ...existing, alreadyActivated: true } };
      }
      throw new MediaCampaignError(
        "ALREADY_ACTIVATED",
        409,
        "Esta campanha já foi ativada no Google Ads. Crie uma nova campanha para outro ciclo.",
      );
    }
    const adCopy = this.buildAdCopy(campaign, input);
    let resources: Omit<MediaCampaignActivation, "status" | "approvalId" | "activatedAt">;
    try {
      resources = await options.executor(campaign, adCopy);
    } catch (e) {
      await this.logActivation({
        campaignId: id,
        ownerId: owner,
        approvalId,
        status: "failed",
        monthlyBudget,
        error: e instanceof Error ? e.message : "Falha na ativação.",
      });
      throw e;
    }
    const activation: MediaCampaignActivation = {
      status: "activated",
      approvalId,
      customerId: resources.customerId,
      budgetResourceName: resources.budgetResourceName,
      campaignResourceName: resources.campaignResourceName,
      adGroupResourceName: resources.adGroupResourceName,
      adResourceName: resources.adResourceName,
      keywordResourceNames: resources.keywordResourceNames || [],
      ...(resources.keywordsError ? { keywordsError: resources.keywordsError } : {}),
      dailyBudgetMicros: resources.dailyBudgetMicros,
      monthlyBudget,
      activatedAt: new Date().toISOString(),
    };
    if (this.pool) {
      await this.pool.query(
        `update media_campaign_drafts set activation=$1::jsonb, updated_at=now() where id=$2 and owner_id=$3`,
        [JSON.stringify(activation), id, owner],
      );
    } else {
      const row = this.items.get(id);
      if (row) row.activation = activation;
    }
    await this.logActivation({
      campaignId: id,
      ownerId: owner,
      approvalId,
      customerId: activation.customerId,
      status: "activated",
      monthlyBudget,
      resourceNames: activation,
    });
    return this.get(context, id);
  }
}
