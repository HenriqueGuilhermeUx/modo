import { randomUUID } from "node:crypto";
import pg, { type Pool } from "pg";
import type {
  BrandSupportRequestCreate,
  SupportRequestAssign,
  SupportRequestProposal,
} from "@modo/contracts/partner-marketplace";

const { Pool: PgPool } = pg;

export type SupportRequestStatus =
  "requested" | "triage" | "proposal" | "in_progress" | "completed" | "declined";

export type SupportPricingStatus =
  "under_review" | "proposal_required" | "included" | "not_available";

export type SupportRequestUrgency = "normal" | "priority";

export interface MarketplaceSupportRequest {
  id: string;
  organizationId: string;
  userId: string;
  brandId: string;
  contentRequestId: string | null;
  partnerLinkId: string | null;
  type: string;
  context: string;
  desiredOutcome: string;
  urgency: SupportRequestUrgency;
  status: SupportRequestStatus;
  pricingStatus: SupportPricingStatus;
  internalNotes: string;
  assignedApplicationId: string | null;
  assignedPartnerId: string | null;
  proposalAmountCents: number | null;
  proposalDueAt: string | null;
  proposalNotes: string;
  completionSummary: string;
  completedAt: string | null;
  confirmedAt: string | null;
  declinedReason: string;
  attachmentUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MarketplacePartner {
  id: string;
  userId: string;
  organizationId: string;
  displayName: string;
  companyName: string;
  status: string;
}

export interface MarketplacePartnerLink {
  id: string;
  partnerId: string;
  brandId: string;
  organizationId: string;
  role: string;
  status: string;
}

interface Options {
  databaseUrl?: string;
  databaseSsl?: boolean;
}

export class SupportRequestError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "SupportRequestError";
  }
}

/**
 * Máquina de estados do transbordo (reutiliza os estados já existentes em
 * modo_human_support_requests — nenhum estado novo foi inventado):
 *
 *   requested → triage → proposal → in_progress → completed
 *                          ↘ declined (só antes da execução)
 *
 * Regras de transição (única fonte da verdade; o PATCH admin e os endpoints
 * dedicados — assign/proposal — usam a mesma validação):
 * - proposal só a partir de triage (a triagem classifica antes de precificar);
 * - in_progress a partir de triage só quando o transbordo está incluído no
 *   plano (pricing_status = included); a partir de proposal exige proposta
 *   registrada (valor informado pelo admin, sem default);
 * - completed exige o resumo do que foi feito (completionSummary);
 * - declined exige motivo (declinedReason) e só vale antes da execução;
 * - completed e declined são terminais; não há retrocesso.
 */
const ALLOWED_TRANSITIONS: Record<SupportRequestStatus, SupportRequestStatus[]> = {
  requested: ["triage", "declined"],
  triage: ["proposal", "in_progress", "declined"],
  proposal: ["in_progress", "declined"],
  in_progress: ["completed"],
  completed: [],
  declined: [],
};

export function assertSupportRequestTransition(
  request: MarketplaceSupportRequest,
  target: SupportRequestStatus,
  input: {
    completionSummary?: string;
    declinedReason?: string;
    pricingStatus?: SupportPricingStatus;
  } = {},
) {
  const from = request.status;
  if (target === from) return;
  const allowed = ALLOWED_TRANSITIONS[from] ?? [];
  if (!allowed.includes(target)) {
    throw new SupportRequestError(
      "INVALID_TRANSITION",
      409,
      `O pedido não pode ir de ${from} para ${target}.`,
    );
  }
  if (target === "in_progress") {
    const pricing = input.pricingStatus ?? request.pricingStatus;
    if (from === "triage" && pricing !== "included") {
      throw new SupportRequestError(
        "PROPOSAL_REQUIRED",
        409,
        "Envie uma proposta de valor/prazo antes de iniciar a execução (ou marque o transbordo como incluído no plano).",
      );
    }
    if (from === "proposal" && request.proposalAmountCents == null) {
      throw new SupportRequestError(
        "PROPOSAL_REQUIRED",
        409,
        "Não há proposta registrada para este pedido.",
      );
    }
  }
  if (target === "completed") {
    const summary = input.completionSummary ?? request.completionSummary;
    if (!summary || !summary.trim()) {
      throw new SupportRequestError(
        "COMPLETION_SUMMARY_REQUIRED",
        409,
        "Informe o resumo do que foi feito para concluir o pedido.",
      );
    }
  }
  if (target === "declined") {
    const reason = input.declinedReason ?? request.declinedReason;
    if (!reason || !reason.trim()) {
      throw new SupportRequestError("DECLINE_REASON_REQUIRED", 409, "Informe o motivo da recusa.");
    }
  }
}

function normalizeUrgency(urgency: BrandSupportRequestCreate["urgency"]): SupportRequestUrgency {
  // "alta" é o nome da especificação; no banco usa-se "priority", o valor
  // já existente no contrato. Nenhum valor novo de urgência foi criado.
  return urgency === "normal" ? "normal" : "priority";
}

interface SupportRequestRow {
  id: string;
  organization_id: string;
  user_id: string;
  brand_id: string;
  content_request_id: string | null;
  partner_link_id: string | null;
  support_type: string;
  context: string;
  desired_outcome: string;
  urgency: SupportRequestUrgency;
  status: SupportRequestStatus;
  pricing_status: SupportPricingStatus;
  internal_notes: string;
  assigned_application_id: string | null;
  assigned_partner_id: string | null;
  proposal_amount_cents: number | null;
  proposal_due_at: Date | null;
  proposal_notes: string;
  completion_summary: string;
  completed_at: Date | null;
  confirmed_at: Date | null;
  declined_reason: string;
  attachment_url: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapRow(row: SupportRequestRow): MarketplaceSupportRequest {
  return {
    id: row.id,
    organizationId: row.organization_id,
    userId: row.user_id,
    brandId: row.brand_id,
    contentRequestId: row.content_request_id,
    partnerLinkId: row.partner_link_id,
    type: row.support_type,
    context: row.context,
    desiredOutcome: row.desired_outcome,
    urgency: row.urgency,
    status: row.status,
    pricingStatus: row.pricing_status,
    internalNotes: row.internal_notes || "",
    assignedApplicationId: row.assigned_application_id,
    assignedPartnerId: row.assigned_partner_id,
    proposalAmountCents:
      row.proposal_amount_cents === null ? null : Number(row.proposal_amount_cents),
    proposalDueAt: row.proposal_due_at ? row.proposal_due_at.toISOString() : null,
    proposalNotes: row.proposal_notes || "",
    completionSummary: row.completion_summary || "",
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    confirmedAt: row.confirmed_at ? row.confirmed_at.toISOString() : null,
    declinedReason: row.declined_reason || "",
    attachmentUrl: row.attachment_url,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export class SupportRequestService {
  private readonly pool?: Pool;
  private readonly requests: MarketplaceSupportRequest[] = [];
  private readonly partners: MarketplacePartner[] = [];
  private readonly links: MarketplacePartnerLink[] = [];

  constructor(options: Options = {}) {
    if (options.databaseUrl) {
      this.pool = new PgPool({
        connectionString: options.databaseUrl,
        ssl: options.databaseSsl ? { rejectUnauthorized: false } : undefined,
        max: 3,
      });
    }
  }

  get storage(): "postgres" | "memory" {
    return this.pool ? "postgres" : "memory";
  }

  async initialize() {
    if (!this.pool) return;
    await this.pool.query(`
      -- A tabela-base é criada pelo StrategyNetworkService, mas ele só é
      -- inicializado em server.ts, DEPOIS de createApp. Num banco novo, os
      -- ALTERs abaixo falhariam ("relation does not exist") e derrubariam o
      -- boot da API. Criar a tabela aqui (IF NOT EXISTS, mesma definição)
      -- deixa este initialize() autocontido; o do StrategyNetwork depois
      -- só confirma que ela já existe.
      CREATE TABLE IF NOT EXISTS modo_human_support_requests (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL REFERENCES modo_organizations(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES modo_users(id) ON DELETE CASCADE,
        brand_id TEXT NOT NULL REFERENCES modo_brands(id) ON DELETE CASCADE,
        content_request_id TEXT REFERENCES modo_content_requests(id) ON DELETE SET NULL,
        support_type TEXT NOT NULL,
        context TEXT NOT NULL,
        desired_outcome TEXT NOT NULL DEFAULT '',
        urgency TEXT NOT NULL DEFAULT 'normal',
        status TEXT NOT NULL DEFAULT 'requested',
        pricing_status TEXT NOT NULL DEFAULT 'under_review',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS modo_human_support_org_idx
        ON modo_human_support_requests(organization_id, created_at DESC);

      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS assigned_partner_id TEXT;
      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS partner_link_id TEXT;
      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS proposal_amount_cents INTEGER;
      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS proposal_due_at TIMESTAMPTZ;
      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS proposal_notes TEXT NOT NULL DEFAULT '';
      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS completion_summary TEXT NOT NULL DEFAULT '';
      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;
      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS declined_reason TEXT NOT NULL DEFAULT '';
      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS attachment_url TEXT;

      -- Tabelas do marketplace (§4.1/§4.2 da especificação). A Fase A é dona
      -- dos fluxos que as populam (aprovação → conta de parceiro; aceite de
      -- convite → vínculo); a Fase B só as lê. IDs em TEXT, como o restante
      -- do código (modo_partner_applications usa TEXT, não UUID).
      -- invite_id fica sem REFERENCES: a tabela modo_partner_invites (§4.3)
      -- ainda não existe (é da Fase A); o FK vem com ela. O mesmo vale para
      -- assigned_partner_id/partner_link_id em modo_human_support_requests:
      -- TEXT sem FK para não acoplar a ordem de criação das tabelas.
      CREATE TABLE IF NOT EXISTS modo_partners (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        organization_id TEXT NOT NULL,
        application_id TEXT REFERENCES modo_partner_applications(id),
        display_name TEXT NOT NULL,
        company_name TEXT NOT NULL,
        instagram_url TEXT NOT NULL DEFAULT '',
        website_url TEXT NOT NULL DEFAULT '',
        specialties TEXT[] NOT NULL DEFAULT '{}',
        segments TEXT[] NOT NULL DEFAULT '{}',
        max_brands INTEGER NOT NULL DEFAULT 5,
        accepting_new BOOLEAN NOT NULL DEFAULT TRUE,
        payout_key TEXT,
        payout_key_type TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS modo_partners_user_idx
        ON modo_partners(user_id);

      CREATE TABLE IF NOT EXISTS modo_partner_brand_links (
        id TEXT PRIMARY KEY,
        partner_id TEXT NOT NULL REFERENCES modo_partners(id),
        brand_id TEXT NOT NULL,
        organization_id TEXT NOT NULL,
        invite_id TEXT,
        role TEXT NOT NULL DEFAULT 'primary',
        can_create BOOLEAN NOT NULL DEFAULT TRUE,
        can_approve BOOLEAN NOT NULL DEFAULT FALSE,
        can_publish BOOLEAN NOT NULL DEFAULT TRUE,
        can_view_metrics BOOLEAN NOT NULL DEFAULT TRUE,
        status TEXT NOT NULL DEFAULT 'active',
        invited_by TEXT NOT NULL DEFAULT 'partner',
        accepted_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ,
        revoked_reason TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (partner_id, brand_id)
      );
      CREATE INDEX IF NOT EXISTS modo_partner_brand_links_brand_idx
        ON modo_partner_brand_links(brand_id, status);
    `);
  }

  async close() {
    await this.pool?.end();
  }

  // -- Parceiros e vínculos (leitura; a criação é da Fase A) ---------------

  async findPartnerByUserId(userId: string): Promise<MarketplacePartner | null> {
    if (!this.pool) return this.partners.find((item) => item.userId === userId) ?? null;
    const result = await this.pool.query<{
      id: string;
      user_id: string;
      organization_id: string;
      display_name: string;
      company_name: string;
      status: string;
    }>(
      `SELECT id,user_id,organization_id,display_name,company_name,status
        FROM modo_partners WHERE user_id=$1 LIMIT 1`,
      [userId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      organizationId: row.organization_id,
      displayName: row.display_name,
      companyName: row.company_name,
      status: row.status,
    };
  }

  async findPartnerById(partnerId: string): Promise<MarketplacePartner | null> {
    if (!this.pool) return this.partners.find((item) => item.id === partnerId) ?? null;
    const result = await this.pool.query<{
      id: string;
      user_id: string;
      organization_id: string;
      display_name: string;
      company_name: string;
      status: string;
    }>(
      `SELECT id,user_id,organization_id,display_name,company_name,status
        FROM modo_partners WHERE id=$1 LIMIT 1`,
      [partnerId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      organizationId: row.organization_id,
      displayName: row.display_name,
      companyName: row.company_name,
      status: row.status,
    };
  }

  async findActiveLink(partnerId: string, brandId: string): Promise<MarketplacePartnerLink | null> {
    if (!this.pool) {
      return (
        this.links.find(
          (item) =>
            item.partnerId === partnerId && item.brandId === brandId && item.status === "active",
        ) ?? null
      );
    }
    const result = await this.pool.query<{
      id: string;
      partner_id: string;
      brand_id: string;
      organization_id: string;
      role: string;
      status: string;
    }>(
      `SELECT id,partner_id,brand_id,organization_id,role,status
       FROM modo_partner_brand_links
       WHERE partner_id=$1 AND brand_id=$2 AND status='active' LIMIT 1`,
      [partnerId, brandId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      partnerId: row.partner_id,
      brandId: row.brand_id,
      organizationId: row.organization_id,
      role: row.role,
      status: row.status,
    };
  }

  async findPrimaryLink(brandId: string): Promise<MarketplacePartnerLink | null> {
    if (!this.pool) {
      return (
        this.links.find(
          (item) => item.brandId === brandId && item.status === "active" && item.role === "primary",
        ) ?? null
      );
    }
    const result = await this.pool.query<{
      id: string;
      partner_id: string;
      brand_id: string;
      organization_id: string;
      role: string;
      status: string;
    }>(
      `SELECT id,partner_id,brand_id,organization_id,role,status
       FROM modo_partner_brand_links
       WHERE brand_id=$1 AND status='active' AND role='primary'
       ORDER BY created_at ASC LIMIT 1`,
      [brandId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      partnerId: row.partner_id,
      brandId: row.brand_id,
      organizationId: row.organization_id,
      role: row.role,
      status: row.status,
    };
  }

  /**
   * Semeia um parceiro/vínculo para testes e para ambientes sem a Fase A.
   * Idempotente: se já existir (mesmo user_id / mesmo par parceiro-marca),
   * devolve o existente. Não inventa valores de fee ou repasse.
   */
  async seedPartner(input: {
    userId: string;
    organizationId: string;
    displayName: string;
    companyName: string;
    status?: string;
  }): Promise<MarketplacePartner> {
    const existing = await this.findPartnerByUserId(input.userId);
    if (existing) return existing;
    const partner: MarketplacePartner = {
      id: randomUUID(),
      userId: input.userId,
      organizationId: input.organizationId,
      displayName: input.displayName,
      companyName: input.companyName,
      status: input.status ?? "active",
    };
    if (!this.pool) {
      this.partners.push(partner);
      return partner;
    }
    await this.pool.query(
      `INSERT INTO modo_partners(id,user_id,organization_id,display_name,company_name,status)
       VALUES($1,$2,$3,$4,$5,$6)`,
      [
        partner.id,
        partner.userId,
        partner.organizationId,
        partner.displayName,
        partner.companyName,
        partner.status,
      ],
    );
    return partner;
  }

  async seedLink(input: {
    partnerId: string;
    brandId: string;
    organizationId: string;
    role?: string;
    status?: string;
  }): Promise<MarketplacePartnerLink> {
    const existing = await this.findActiveLink(input.partnerId, input.brandId);
    if (existing) return existing;
    const link: MarketplacePartnerLink = {
      id: randomUUID(),
      partnerId: input.partnerId,
      brandId: input.brandId,
      organizationId: input.organizationId,
      role: input.role ?? "primary",
      status: input.status ?? "active",
    };
    if (!this.pool) {
      this.links.push(link);
      return link;
    }
    await this.pool.query(
      `INSERT INTO modo_partner_brand_links(id,partner_id,brand_id,organization_id,role,status)
       VALUES($1,$2,$3,$4,$5,$6)`,
      [link.id, link.partnerId, link.brandId, link.organizationId, link.role, link.status],
    );
    return link;
  }

  // -- Pedidos de suporte humano (transbordo) -------------------------------

  async createRequest(input: {
    organizationId: string;
    userId: string;
    brandId: string;
    body: BrandSupportRequestCreate;
  }): Promise<MarketplaceSupportRequest> {
    const createdAt = new Date().toISOString();
    // O pedido nasce vinculado ao vínculo parceiro-cliente, quando houver:
    // o vínculo do próprio solicitante (parceiro) ou o vínculo primário da
    // marca (quando o cliente abre o pedido).
    const partner = await this.findPartnerByUserId(input.userId);
    const ownLink = partner ? await this.findActiveLink(partner.id, input.brandId) : null;
    const link = ownLink ?? (await this.findPrimaryLink(input.brandId));
    const item: MarketplaceSupportRequest = {
      id: randomUUID(),
      organizationId: input.organizationId,
      userId: input.userId,
      brandId: input.brandId,
      contentRequestId: null,
      partnerLinkId: link?.id ?? null,
      type: input.body.type,
      context: input.body.context,
      desiredOutcome: input.body.desiredOutcome ?? "",
      urgency: normalizeUrgency(input.body.urgency ?? "normal"),
      status: "requested",
      pricingStatus: "under_review",
      internalNotes: "",
      assignedApplicationId: null,
      assignedPartnerId: null,
      proposalAmountCents: null,
      proposalDueAt: null,
      proposalNotes: "",
      completionSummary: "",
      completedAt: null,
      confirmedAt: null,
      declinedReason: "",
      attachmentUrl: input.body.attachmentUrl ?? null,
      createdAt,
      updatedAt: createdAt,
    };
    if (!this.pool) {
      this.requests.unshift(item);
      return item;
    }
    const result = await this.pool.query<SupportRequestRow>(
      `INSERT INTO modo_human_support_requests(
        id,organization_id,user_id,brand_id,partner_link_id,support_type,context,
        desired_outcome,urgency,attachment_url
      ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [
        item.id,
        item.organizationId,
        item.userId,
        item.brandId,
        item.partnerLinkId,
        item.type,
        item.context,
        item.desiredOutcome,
        item.urgency,
        item.attachmentUrl,
      ],
    );
    return mapRow(result.rows[0]);
  }

  async getRequest(id: string): Promise<MarketplaceSupportRequest | null> {
    if (!this.pool) return this.requests.find((item) => item.id === id) ?? null;
    const result = await this.pool.query<SupportRequestRow>(
      "SELECT * FROM modo_human_support_requests WHERE id=$1 LIMIT 1",
      [id],
    );
    const row = result.rows[0];
    return row ? mapRow(row) : null;
  }

  async listBrandRequests(
    organizationId: string,
    brandId: string,
  ): Promise<MarketplaceSupportRequest[]> {
    if (!this.pool) {
      return this.requests.filter(
        (item) => item.organizationId === organizationId && item.brandId === brandId,
      );
    }
    const result = await this.pool.query<SupportRequestRow>(
      `SELECT * FROM modo_human_support_requests
       WHERE organization_id=$1 AND brand_id=$2 ORDER BY created_at DESC LIMIT 100`,
      [organizationId, brandId],
    );
    return result.rows.map(mapRow);
  }

  /**
   * Visão do parceiro sobre uma marca: os pedidos atribuídos a ele OU todos
   * os pedidos da marca vinculada (§3.3/§5 da especificação — "só os
   * atribuídos a ele ou da marca vinculada"). A visibilidade vem do vínculo
   * ativo, não do vínculo registrado na criação do pedido: um pedido aberto
   * antes do vínculo também aparece quando o vínculo passa a existir.
   */
  async listPartnerBrandRequests(
    partnerId: string,
    brandId: string,
  ): Promise<MarketplaceSupportRequest[]> {
    const link = await this.findActiveLink(partnerId, brandId);
    if (!this.pool) {
      return this.requests.filter(
        (item) =>
          item.brandId === brandId && (item.assignedPartnerId === partnerId || link !== null),
      );
    }
    const result = await this.pool.query<SupportRequestRow>(
      `SELECT r.* FROM modo_human_support_requests r
       WHERE r.brand_id=$1
         AND (r.assigned_partner_id=$2 OR $3)
       ORDER BY r.created_at DESC LIMIT 100`,
      [brandId, partnerId, link !== null],
    );
    return result.rows.map(mapRow);
  }

  // -- Transições ------------------------------------------------------------

  async updateRequest(
    id: string,
    input: {
      status?: SupportRequestStatus;
      pricingStatus?: SupportPricingStatus;
      internalNotes?: string;
      assignedApplicationId?: string | null;
      completionSummary?: string;
      declinedReason?: string;
    },
  ): Promise<MarketplaceSupportRequest> {
    const current = await this.getRequest(id);
    if (!current) {
      throw new SupportRequestError(
        "SUPPORT_REQUEST_NOT_FOUND",
        404,
        "Pedido de apoio não encontrado.",
      );
    }
    if (input.status) {
      assertSupportRequestTransition(current, input.status, {
        completionSummary: input.completionSummary,
        declinedReason: input.declinedReason,
        pricingStatus: input.pricingStatus,
      });
    }
    if (input.assignedApplicationId) {
      await this.assertSpecialistAvailable(input.assignedApplicationId);
    }
    if (!this.pool) {
      const updated: MarketplaceSupportRequest = {
        ...current,
        status: input.status ?? current.status,
        pricingStatus: input.pricingStatus ?? current.pricingStatus,
        internalNotes: input.internalNotes ?? current.internalNotes,
        assignedApplicationId:
          input.assignedApplicationId !== undefined
            ? input.assignedApplicationId
            : current.assignedApplicationId,
        completionSummary: input.completionSummary ?? current.completionSummary,
        declinedReason: input.declinedReason ?? current.declinedReason,
        completedAt:
          input.status === "completed"
            ? (current.completedAt ?? new Date().toISOString())
            : current.completedAt,
        updatedAt: new Date().toISOString(),
      };
      const index = this.requests.findIndex((item) => item.id === id);
      this.requests[index] = updated;
      return updated;
    }
    const result = await this.pool.query<SupportRequestRow>(
      `UPDATE modo_human_support_requests SET
        status=COALESCE($2,status),
        pricing_status=COALESCE($3,pricing_status),
        internal_notes=COALESCE($4,internal_notes),
        assigned_application_id=$5,
        completion_summary=COALESCE($6,completion_summary),
        declined_reason=COALESCE($7,declined_reason),
        completed_at=CASE WHEN COALESCE($2,status)='completed' THEN COALESCE(completed_at,NOW()) ELSE completed_at END,
        triaged_at=CASE WHEN COALESCE($2,status)<>'requested' THEN COALESCE(triaged_at,NOW()) ELSE triaged_at END,
        updated_at=NOW()
       WHERE id=$1 RETURNING *`,
      [
        id,
        input.status || null,
        input.pricingStatus || null,
        input.internalNotes ?? null,
        input.assignedApplicationId !== undefined
          ? input.assignedApplicationId
          : current.assignedApplicationId,
        input.completionSummary ?? null,
        input.declinedReason ?? null,
      ],
    );
    if (!result.rowCount) {
      throw new SupportRequestError(
        "SUPPORT_REQUEST_NOT_FOUND",
        404,
        "Pedido de apoio não encontrado.",
      );
    }
    await this.audit("human_support.updated", "human_support_request", id, input);
    return mapRow(result.rows[0]);
  }

  async assignRequest(id: string, input: SupportRequestAssign): Promise<MarketplaceSupportRequest> {
    const current = await this.getRequest(id);
    if (!current) {
      throw new SupportRequestError(
        "SUPPORT_REQUEST_NOT_FOUND",
        404,
        "Pedido de apoio não encontrado.",
      );
    }
    if (current.status === "completed" || current.status === "declined") {
      throw new SupportRequestError(
        "INVALID_TRANSITION",
        409,
        `Não é possível atribuir executor a um pedido ${current.status}.`,
      );
    }
    if (Boolean(input.assignedApplicationId) === Boolean(input.assignedPartnerId)) {
      throw new SupportRequestError(
        "INVALID_ASSIGNEE",
        400,
        "Informe exatamente um executor: o especialista ou o parceiro vinculado à marca.",
      );
    }
    if (input.assignedApplicationId) {
      await this.assertSpecialistAvailable(input.assignedApplicationId);
    }
    if (input.assignedPartnerId) {
      const partner = await this.findPartnerById(input.assignedPartnerId);
      if (!partner) {
        throw new SupportRequestError("PARTNER_NOT_FOUND", 404, "Parceiro não encontrado.");
      }
      const link = await this.findActiveLink(partner.id, current.brandId);
      if (!link) {
        throw new SupportRequestError(
          "PARTNER_NOT_LINKED",
          409,
          "O parceiro não tem vínculo ativo com esta marca.",
        );
      }
    }
    // Atribuir é o gesto da triagem: um pedido ainda em "requested" avança
    // para "triage". Depois disso, a atribuição não muda o estado.
    const targetStatus: SupportRequestStatus =
      current.status === "requested" ? "triage" : current.status;
    if (!this.pool) {
      const updated: MarketplaceSupportRequest = {
        ...current,
        status: targetStatus,
        assignedApplicationId: input.assignedApplicationId ?? null,
        assignedPartnerId: input.assignedPartnerId ?? null,
        updatedAt: new Date().toISOString(),
      };
      const index = this.requests.findIndex((item) => item.id === id);
      this.requests[index] = updated;
      return updated;
    }
    const result = await this.pool.query<SupportRequestRow>(
      `UPDATE modo_human_support_requests SET
        status=$2,
        assigned_application_id=$3,
        assigned_partner_id=$4,
        triaged_at=COALESCE(triaged_at,NOW()),
        updated_at=NOW()
       WHERE id=$1 RETURNING *`,
      [id, targetStatus, input.assignedApplicationId ?? null, input.assignedPartnerId ?? null],
    );
    await this.audit("human_support.assigned", "human_support_request", id, input);
    return mapRow(result.rows[0]);
  }

  async proposeRequest(
    id: string,
    input: SupportRequestProposal,
  ): Promise<MarketplaceSupportRequest> {
    const current = await this.getRequest(id);
    if (!current) {
      throw new SupportRequestError(
        "SUPPORT_REQUEST_NOT_FOUND",
        404,
        "Pedido de apoio não encontrado.",
      );
    }
    assertSupportRequestTransition(current, "proposal", {});
    // Sem default: a proposta exige o valor informado pelo admin.
    if (!input.amountCents || !Number.isInteger(input.amountCents) || input.amountCents <= 0) {
      throw new SupportRequestError(
        "INVALID_PROPOSAL_AMOUNT",
        400,
        "Informe o valor da proposta em centavos.",
      );
    }
    if (!this.pool) {
      const updated: MarketplaceSupportRequest = {
        ...current,
        status: "proposal",
        pricingStatus: "proposal_required",
        proposalAmountCents: input.amountCents,
        proposalDueAt: input.dueAt ?? null,
        proposalNotes: input.notes ?? "",
        updatedAt: new Date().toISOString(),
      };
      const index = this.requests.findIndex((item) => item.id === id);
      this.requests[index] = updated;
      return updated;
    }
    const result = await this.pool.query<SupportRequestRow>(
      `UPDATE modo_human_support_requests SET
        status='proposal',
        pricing_status='proposal_required',
        proposal_amount_cents=$2,
        proposal_due_at=$3,
        proposal_notes=$4,
        updated_at=NOW()
       WHERE id=$1 RETURNING *`,
      [id, input.amountCents, input.dueAt ?? null, input.notes ?? ""],
    );
    await this.audit("human_support.proposal", "human_support_request", id, {
      amountCents: input.amountCents,
      dueAt: input.dueAt ?? null,
    });
    return mapRow(result.rows[0]);
  }

  /**
   * O cliente confirma a conclusão. O resumo da execução fica registrado no
   * pedido e é devolvido no histórico da marca — é a memória da marca sobre
   * o transbordo (não existe tabela própria de memória de marca no código).
   * Idempotente: confirmar duas vezes devolve o estado atual.
   */
  async confirmRequest(id: string, organizationId: string): Promise<MarketplaceSupportRequest> {
    const current = await this.getRequest(id);
    if (!current) {
      throw new SupportRequestError(
        "SUPPORT_REQUEST_NOT_FOUND",
        404,
        "Pedido de apoio não encontrado.",
      );
    }
    if (current.organizationId !== organizationId) {
      throw new SupportRequestError(
        "FORBIDDEN",
        403,
        "Só o cliente da marca pode confirmar a conclusão.",
      );
    }
    if (current.status !== "completed") {
      throw new SupportRequestError("NOT_COMPLETED", 409, "O pedido ainda não foi concluído.");
    }
    if (current.confirmedAt) return current;
    if (!this.pool) {
      const updated: MarketplaceSupportRequest = {
        ...current,
        confirmedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const index = this.requests.findIndex((item) => item.id === id);
      this.requests[index] = updated;
      return updated;
    }
    const result = await this.pool.query<SupportRequestRow>(
      `UPDATE modo_human_support_requests SET
        confirmed_at=NOW(), updated_at=NOW()
       WHERE id=$1 AND confirmed_at IS NULL RETURNING *`,
      [id],
    );
    if (!result.rowCount) {
      const fresh = await this.getRequest(id);
      if (!fresh) {
        throw new SupportRequestError(
          "SUPPORT_REQUEST_NOT_FOUND",
          404,
          "Pedido de apoio não encontrado.",
        );
      }
      return fresh;
    }
    return mapRow(result.rows[0]);
  }

  async declineRequest(
    id: string,
    input: { organizationId?: string; reason: string },
  ): Promise<MarketplaceSupportRequest> {
    const current = await this.getRequest(id);
    if (!current) {
      throw new SupportRequestError(
        "SUPPORT_REQUEST_NOT_FOUND",
        404,
        "Pedido de apoio não encontrado.",
      );
    }
    if (input.organizationId && current.organizationId !== input.organizationId) {
      throw new SupportRequestError(
        "FORBIDDEN",
        403,
        "Só o cliente da marca pode recusar este pedido.",
      );
    }
    assertSupportRequestTransition(current, "declined", {
      declinedReason: input.reason,
    });
    if (!this.pool) {
      const updated: MarketplaceSupportRequest = {
        ...current,
        status: "declined",
        declinedReason: input.reason,
        updatedAt: new Date().toISOString(),
      };
      const index = this.requests.findIndex((item) => item.id === id);
      this.requests[index] = updated;
      return updated;
    }
    const result = await this.pool.query<SupportRequestRow>(
      `UPDATE modo_human_support_requests SET
        status='declined', declined_reason=$2, updated_at=NOW()
       WHERE id=$1 RETURNING *`,
      [id, input.reason],
    );
    await this.audit("human_support.declined", "human_support_request", id, {
      reason: input.reason,
    });
    return mapRow(result.rows[0]);
  }

  private async assertSpecialistAvailable(applicationId: string) {
    if (!this.pool) return;
    const candidate = await this.pool.query(
      "SELECT 1 FROM modo_specialist_applications WHERE id=$1 AND status IN ('approved','talent_pool') LIMIT 1",
      [applicationId],
    );
    if (!candidate.rowCount) {
      throw new SupportRequestError(
        "SPECIALIST_NOT_AVAILABLE",
        409,
        "Selecione um profissional aprovado ou no banco de talentos.",
      );
    }
  }

  private async audit(action: string, targetType: string, targetId: string, metadata: unknown) {
    if (!this.pool) return;
    await this.pool.query(
      `INSERT INTO modo_admin_audit_log(id,action,target_type,target_id,metadata)
       VALUES($1,$2,$3,$4,$5::jsonb)`,
      [randomUUID(), action, targetType, targetId, JSON.stringify(metadata)],
    );
  }
}
