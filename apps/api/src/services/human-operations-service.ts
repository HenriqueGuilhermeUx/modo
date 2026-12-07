import { randomUUID } from "node:crypto";
import pg, { type Pool } from "pg";

const { Pool: PgPool } = pg;

interface Options {
  databaseUrl?: string;
  databaseSsl?: boolean;
}

export class HumanOperationsError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "HumanOperationsError";
  }
}

export class HumanOperationsService {
  private readonly pool?: Pool;

  constructor(options: Options = {}) {
    if (options.databaseUrl) {
      this.pool = new PgPool({
        connectionString: options.databaseUrl,
        ssl: options.databaseSsl ? { rejectUnauthorized: false } : undefined,
        max: 3,
      });
    }
  }

  async initialize() {
    if (!this.pool) return;
    await this.pool.query(`
      -- As tabelas-base são criadas pelo StrategyNetworkService e pelo
      -- PartnerService, mas o StrategyNetwork só é inicializado em
      -- server.ts, DEPOIS de createApp. Num banco novo, os ALTERs abaixo
      -- falhariam ("relation does not exist") e derrubariam o boot da API.
      -- Criá-las aqui (IF NOT EXISTS, mesmas definições) deixa este
      -- initialize() autocontido; os donos depois só confirmam que já
      -- existem.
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

      CREATE TABLE IF NOT EXISTS modo_specialist_applications (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        whatsapp TEXT NOT NULL DEFAULT '',
        city TEXT NOT NULL DEFAULT '',
        primary_role TEXT NOT NULL,
        secondary_roles TEXT[] NOT NULL DEFAULT '{}',
        experience_years INTEGER NOT NULL DEFAULT 0,
        portfolio_url TEXT NOT NULL,
        linkedin_url TEXT NOT NULL DEFAULT '',
        availability TEXT NOT NULL,
        engagement_preference TEXT NOT NULL,
        about TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'received',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS modo_specialist_applications_status_idx
        ON modo_specialist_applications(status, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS modo_specialist_applications_email_portfolio_idx
        ON modo_specialist_applications(LOWER(email), portfolio_url);

      CREATE TABLE IF NOT EXISTS modo_partner_applications (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        whatsapp TEXT NOT NULL,
        company_name TEXT NOT NULL,
        city TEXT NOT NULL DEFAULT '',
        website_url TEXT NOT NULL DEFAULT '',
        instagram_url TEXT NOT NULL DEFAULT '',
        business_type TEXT NOT NULL,
        active_clients INTEGER NOT NULL DEFAULT 0,
        monthly_service_revenue_cents INTEGER,
        current_services TEXT[] NOT NULL DEFAULT '{}',
        why_partner TEXT NOT NULL,
        target_clients_with_modo INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'received',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS modo_partner_applications_status_idx
        ON modo_partner_applications(status, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS modo_partner_applications_email_company_idx
        ON modo_partner_applications(LOWER(email), LOWER(company_name));

      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS internal_notes TEXT NOT NULL DEFAULT '';
      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS assigned_application_id TEXT;
      ALTER TABLE modo_human_support_requests
        ADD COLUMN IF NOT EXISTS triaged_at TIMESTAMPTZ;

      ALTER TABLE modo_specialist_applications
        ADD COLUMN IF NOT EXISTS internal_notes TEXT NOT NULL DEFAULT '';
      ALTER TABLE modo_specialist_applications
        ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

      ALTER TABLE modo_partner_applications
        ADD COLUMN IF NOT EXISTS internal_notes TEXT NOT NULL DEFAULT '';
      ALTER TABLE modo_partner_applications
        ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
    `);
  }

  async close() {
    await this.pool?.end();
  }

  async overview() {
    if (!this.pool) return { support: {}, talent: {}, partners: {} };
    const [support, talent, partners] = await Promise.all([
      this.pool.query<{ status: string; count: number }>(
        `SELECT status,COUNT(*)::int AS count FROM modo_human_support_requests GROUP BY status`,
      ),
      this.pool.query<{ status: string; count: number }>(
        `SELECT status,COUNT(*)::int AS count FROM modo_specialist_applications GROUP BY status`,
      ),
      this.pool.query<{ status: string; count: number }>(
        `SELECT status,COUNT(*)::int AS count FROM modo_partner_applications GROUP BY status`,
      ),
    ]);
    return {
      support: Object.fromEntries(support.rows.map((row) => [row.status, Number(row.count)])),
      talent: Object.fromEntries(talent.rows.map((row) => [row.status, Number(row.count)])),
      partners: Object.fromEntries(partners.rows.map((row) => [row.status, Number(row.count)])),
    };
  }

  async listSupportRequests() {
    if (!this.pool) return [];
    const result = await this.pool.query(
      `SELECT r.*,o.name AS organization_name,b.name AS brand_name,
        u.name AS requester_name,u.email AS requester_email,
        a.name AS assigned_name,a.primary_role AS assigned_role
       FROM modo_human_support_requests r
       JOIN modo_organizations o ON o.id=r.organization_id
       JOIN modo_brands b ON b.id=r.brand_id
       JOIN modo_users u ON u.id=r.user_id
       LEFT JOIN modo_specialist_applications a ON a.id=r.assigned_application_id
       ORDER BY
         CASE r.status WHEN 'requested' THEN 0 WHEN 'triage' THEN 1 WHEN 'proposal' THEN 2 WHEN 'in_progress' THEN 3 ELSE 4 END,
         CASE r.urgency WHEN 'priority' THEN 0 ELSE 1 END,
         r.created_at ASC
       LIMIT 300`,
    );
    return result.rows.map((row) => ({
      id: row.id,
      organizationId: row.organization_id,
      organizationName: row.organization_name,
      brandId: row.brand_id,
      brandName: row.brand_name,
      requesterName: row.requester_name,
      requesterEmail: row.requester_email,
      contentRequestId: row.content_request_id,
      type: row.support_type,
      context: row.context,
      desiredOutcome: row.desired_outcome,
      urgency: row.urgency,
      status: row.status,
      pricingStatus: row.pricing_status,
      internalNotes: row.internal_notes || "",
      assignedApplicationId: row.assigned_application_id,
      assignedName: row.assigned_name || null,
      assignedRole: row.assigned_role || null,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    }));
  }

  async listApplications() {
    if (!this.pool) return [];
    const result = await this.pool.query(
      `SELECT * FROM modo_specialist_applications
       ORDER BY
         CASE status WHEN 'received' THEN 0 WHEN 'under_review' THEN 1 WHEN 'approved' THEN 2 WHEN 'talent_pool' THEN 3 ELSE 4 END,
         created_at ASC
       LIMIT 500`,
    );
    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      whatsapp: row.whatsapp,
      city: row.city,
      primaryRole: row.primary_role,
      secondaryRoles: row.secondary_roles,
      experienceYears: Number(row.experience_years),
      portfolioUrl: row.portfolio_url,
      linkedinUrl: row.linkedin_url,
      availability: row.availability,
      engagementPreference: row.engagement_preference,
      about: row.about,
      status: row.status,
      internalNotes: row.internal_notes || "",
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    }));
  }

  async updateApplication(id: string, input: { status?: string; internalNotes?: string }) {
    if (!this.pool)
      throw new HumanOperationsError(
        "DATABASE_REQUIRED",
        503,
        "A operação humana exige PostgreSQL.",
      );
    const result = await this.pool.query(
      `UPDATE modo_specialist_applications SET
        status=COALESCE($2,status),
        internal_notes=COALESCE($3,internal_notes),
        reviewed_at=CASE WHEN COALESCE($2,status)<>'received' THEN COALESCE(reviewed_at,NOW()) ELSE reviewed_at END,
        updated_at=NOW()
       WHERE id=$1 RETURNING id,status,internal_notes,updated_at`,
      [id, input.status || null, input.internalNotes ?? null],
    );
    if (!result.rowCount)
      throw new HumanOperationsError("APPLICATION_NOT_FOUND", 404, "Candidatura não encontrada.");
    await this.audit("specialist_application.updated", "specialist_application", id, input);
    return result.rows[0];
  }

  async listPartnerApplications() {
    if (!this.pool) return [];
    const result = await this.pool.query(
      `SELECT * FROM modo_partner_applications
       ORDER BY
         CASE status
           WHEN 'received' THEN 0
           WHEN 'under_review' THEN 1
           WHEN 'interview' THEN 2
           WHEN 'approved' THEN 3
           WHEN 'waitlist' THEN 4
           ELSE 5
         END,
         created_at ASC
       LIMIT 500`,
    );
    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      whatsapp: row.whatsapp,
      companyName: row.company_name,
      city: row.city,
      websiteUrl: row.website_url,
      instagramUrl: row.instagram_url,
      businessType: row.business_type,
      activeClients: Number(row.active_clients),
      monthlyServiceRevenueCents:
        row.monthly_service_revenue_cents === null
          ? null
          : Number(row.monthly_service_revenue_cents),
      currentServices: row.current_services || [],
      whyPartner: row.why_partner,
      targetClientsWithModo: Number(row.target_clients_with_modo),
      status: row.status,
      internalNotes: row.internal_notes || "",
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    }));
  }

  async updatePartnerApplication(id: string, input: { status?: string; internalNotes?: string }) {
    if (!this.pool)
      throw new HumanOperationsError(
        "DATABASE_REQUIRED",
        503,
        "A operação humana exige PostgreSQL.",
      );
    const result = await this.pool.query(
      `UPDATE modo_partner_applications SET
        status=COALESCE($2,status),
        internal_notes=COALESCE($3,internal_notes),
        reviewed_at=CASE WHEN COALESCE($2,status)<>'received' THEN COALESCE(reviewed_at,NOW()) ELSE reviewed_at END,
        updated_at=NOW()
       WHERE id=$1 RETURNING id,status,internal_notes,updated_at`,
      [id, input.status || null, input.internalNotes ?? null],
    );
    if (!result.rowCount)
      throw new HumanOperationsError(
        "PARTNER_APPLICATION_NOT_FOUND",
        404,
        "Candidatura de Partner não encontrada.",
      );
    await this.audit("partner_application.updated", "partner_application", id, input);
    return result.rows[0];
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
