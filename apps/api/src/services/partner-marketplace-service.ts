import type {
  Partner,
  PartnerAdminUpdate,
  PartnerApprovalResult,
  PartnerBrandLink,
  PartnerBrandPermissions,
  PartnerInvite,
  PartnerInviteAccept,
  PartnerInviteCreate,
  PartnerInviteCreated,
  PartnerInvitePreview,
  PartnerLinkedBrand,
  PartnerProfileUpdate,
} from "@modo/contracts/partner-marketplace";
import { NicheSchema, type Niche } from "@modo/contracts";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import pg, { type Pool } from "pg";
import { AuthService, type AuthContext } from "./auth-service.js";
import { PartnerService } from "./partner-service.js";

const { Pool: PgPool } = pg;

/** Convite de definição de senha: 72h, uso único (§3.1). */
export const PARTNER_PASSWORD_SETUP_HOURS = 72;
/** Convite para o cliente: 7 dias, uso único (§3.4). */
export const PARTNER_INVITE_DAYS = 7;
/** Anti-spam: no máximo 10 convites/dia por parceiro (§5). */
export const PARTNER_INVITE_DAILY_LIMIT = 10;
/** Marcas que um parceiro aceita por padrão (plano Agência: 5 marcas). */
export const PARTNER_DEFAULT_MAX_BRANDS = 5;

export class PartnerMarketplaceError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "PartnerMarketplaceError";
  }
}

function hashToken(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function nowIso() {
  return new Date().toISOString();
}

function toIso(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** Nicho informado no aceite vira um nicho válido da MODO; o resto é "outro". */
function toNiche(value: string | undefined): Niche {
  if (value && (NicheSchema.options as string[]).includes(value)) return value as Niche;
  return "outro";
}

/**
 * Criptografia do dado de repasse (`payout_key`), AES-256-GCM, no mesmo
 * formato dos tokens sociais (Canva/Instagram): `iv.tag.dados` em
 * base64url. A chave deriva de `payoutEncryptionSecret` (SHA-256).
 * Sem segredo configurado, usa "disabled" — igual ao Canva — e a
 * criptografia não protege contra quem lê o segredo padrão.
 */
export function encryptPartnerPayoutKey(value: string, secret: string | undefined): string {
  const key = createHash("sha256")
    .update(secret || "disabled")
    .digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

export function decryptPartnerPayoutKey(value: string, secret: string | undefined): string {
  const key = createHash("sha256")
    .update(secret || "disabled")
    .digest();
  const [ivValue, tagValue, dataValue] = value.split(".");
  if (!ivValue || !tagValue || !dataValue) {
    throw new PartnerMarketplaceError(
      "PARTNER_PAYOUT_KEY_INVALID",
      500,
      "Dado de repasse inválido.",
    );
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivValue, "base64url"));
  decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(dataValue, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

interface Options {
  auth: AuthService;
  partnerService: PartnerService;
  databaseUrl?: string;
  databaseSsl?: boolean;
  payoutEncryptionSecret?: string;
  publicWebUrl?: string;
  /** Relógio injetável (ms desde epoch) — só para testes de expiração. */
  clock?: () => number;
}

interface PartnerRow {
  id: string;
  user_id: string;
  organization_id: string;
  application_id: string | null;
  display_name: string;
  company_name: string;
  instagram_url: string;
  website_url: string;
  specialties: string[];
  segments: string[];
  max_brands: number;
  accepting_new: boolean;
  payout_key: string | null;
  payout_key_type: string | null;
  status: Partner["status"];
  created_at: Date;
  updated_at: Date;
}

interface LinkRow {
  id: string;
  partner_id: string;
  brand_id: string;
  organization_id: string;
  invite_id: string | null;
  role: PartnerBrandLink["role"];
  can_create: boolean;
  can_approve: boolean;
  can_publish: boolean;
  can_view_metrics: boolean;
  status: PartnerBrandLink["status"];
  invited_by: PartnerBrandLink["invitedBy"];
  accepted_at: Date | null;
  revoked_at: Date | null;
  revoked_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

interface InviteRow {
  id: string;
  partner_id: string;
  brand_id: string | null;
  brand_name: string | null;
  invitee_name: string;
  invitee_email: string;
  invitee_whatsapp: string;
  source: PartnerInvite["source"];
  status: PartnerInvite["status"];
  opened_at: Date | null;
  accepted_at: Date | null;
  declined_at: Date | null;
  expires_at: Date;
  created_at: Date;
}

interface PasswordTokenRow {
  id: string;
  user_id: string;
  partner_id: string;
  expires_at: Date;
  used_at: Date | null;
}

interface MemoryInvite extends PartnerInvite {
  tokenHash: string;
}

interface MemoryPasswordToken {
  id: string;
  tokenHash: string;
  userId: string;
  partnerId: string;
  expiresAt: Date;
  usedAt: Date | null;
}

function mapPartner(row: PartnerRow): Partner {
  return {
    id: row.id,
    userId: row.user_id,
    organizationId: row.organization_id,
    applicationId: row.application_id,
    displayName: row.display_name,
    companyName: row.company_name,
    instagramUrl: row.instagram_url,
    websiteUrl: row.website_url,
    specialties: (row.specialties ?? []) as Partner["specialties"],
    segments: (row.segments ?? []) as Partner["segments"],
    maxBrands: row.max_brands,
    acceptingNew: row.accepting_new,
    payoutKeyType: (row.payout_key_type ?? null) as Partner["payoutKeyType"],
    hasPayoutKey: Boolean(row.payout_key),
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function mapLink(row: LinkRow): PartnerBrandLink {
  return {
    id: row.id,
    partnerId: row.partner_id,
    brandId: row.brand_id,
    organizationId: row.organization_id,
    inviteId: row.invite_id,
    role: row.role,
    canCreate: row.can_create,
    canApprove: row.can_approve,
    canPublish: row.can_publish,
    canViewMetrics: row.can_view_metrics,
    status: row.status,
    invitedBy: row.invited_by,
    acceptedAt: toIso(row.accepted_at),
    revokedAt: toIso(row.revoked_at),
    revokedReason: row.revoked_reason,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function mapInvite(row: InviteRow): PartnerInvite {
  return {
    id: row.id,
    partnerId: row.partner_id,
    brandId: row.brand_id,
    brandName: row.brand_name,
    inviteeName: row.invitee_name,
    inviteeEmail: row.invitee_email,
    inviteeWhatsapp: row.invitee_whatsapp,
    source: row.source,
    status: row.status,
    openedAt: toIso(row.opened_at),
    acceptedAt: toIso(row.accepted_at),
    declinedAt: toIso(row.declined_at),
    expiresAt: new Date(row.expires_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export class PartnerMarketplaceService {
  private readonly pool?: Pool;
  private readonly auth: AuthService;
  private readonly partnerService: PartnerService;
  private readonly payoutEncryptionSecret?: string;
  private readonly publicWebUrl: string;
  private readonly clock: () => number;

  private nowMs() {
    return this.clock();
  }

  // Modo memória (sem DATABASE_URL): os registros vivem aqui, como no
  // PartnerService. O AuthService injetado guarda usuários, organizações
  // e marcas no mesmo modo.
  private readonly partners: Partner[] = [];
  private readonly payoutCiphers = new Map<string, string>();
  private readonly links: PartnerBrandLink[] = [];
  private readonly invites: MemoryInvite[] = [];
  private readonly passwordTokens: MemoryPasswordToken[] = [];

  constructor(options: Options) {
    this.auth = options.auth;
    this.partnerService = options.partnerService;
    this.payoutEncryptionSecret = options.payoutEncryptionSecret;
    this.publicWebUrl = (options.publicWebUrl || "http://localhost:5173").replace(/\/$/, "");
    this.clock = options.clock ?? Date.now;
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
      CREATE TABLE IF NOT EXISTS modo_partners (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES modo_users(id) ON DELETE CASCADE,
        organization_id TEXT NOT NULL REFERENCES modo_organizations(id) ON DELETE CASCADE,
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
      CREATE UNIQUE INDEX IF NOT EXISTS modo_partners_user_idx ON modo_partners(user_id);
      CREATE UNIQUE INDEX IF NOT EXISTS modo_partners_application_idx ON modo_partners(application_id);
      CREATE INDEX IF NOT EXISTS modo_partners_status_idx ON modo_partners(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS modo_partner_invites (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        partner_id TEXT NOT NULL REFERENCES modo_partners(id) ON DELETE CASCADE,
        brand_id TEXT,
        brand_name TEXT,
        invitee_name TEXT NOT NULL,
        invitee_email TEXT NOT NULL,
        invitee_whatsapp TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'partner_panel',
        status TEXT NOT NULL DEFAULT 'sent',
        opened_at TIMESTAMPTZ,
        accepted_at TIMESTAMPTZ,
        declined_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS modo_partner_invites_partner_idx ON modo_partner_invites(partner_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS modo_partner_invites_email_idx ON modo_partner_invites(invitee_email, created_at DESC);

      CREATE TABLE IF NOT EXISTS modo_partner_brand_links (
        id TEXT PRIMARY KEY,
        partner_id TEXT NOT NULL REFERENCES modo_partners(id) ON DELETE CASCADE,
        brand_id TEXT NOT NULL,
        organization_id TEXT NOT NULL REFERENCES modo_organizations(id) ON DELETE CASCADE,
        invite_id TEXT REFERENCES modo_partner_invites(id),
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
      CREATE INDEX IF NOT EXISTS modo_partner_brand_links_brand_idx ON modo_partner_brand_links(brand_id, status);
      CREATE INDEX IF NOT EXISTS modo_partner_brand_links_partner_idx ON modo_partner_brand_links(partner_id, status);

      CREATE TABLE IF NOT EXISTS modo_partner_password_tokens (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES modo_users(id) ON DELETE CASCADE,
        partner_id TEXT NOT NULL REFERENCES modo_partners(id) ON DELETE CASCADE,
        expires_at TIMESTAMPTZ NOT NULL,
        used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS modo_partner_password_tokens_user_idx ON modo_partner_password_tokens(user_id, created_at DESC);
    `);
  }

  async close() {
    await this.pool?.end();
  }

  // ------------------------------------------------------------------
  // Aprovação de candidatura → conta de parceiro (§3.1)
  // ------------------------------------------------------------------

  /**
   * Aprovar uma candidatura cria: usuário com papel `partner`, registro
   * em `modo_partners`, organização do tipo parceiro e convite de
   * definição de senha (token único, 72h, uso único). NÃO cria
   * assinatura paga: o parceiro escolhe o plano Agência no checkout
   * depois de definir a senha.
   */
  async approveApplication(applicationId: string): Promise<PartnerApprovalResult> {
    const application = await this.partnerService.getApplication(applicationId);
    if (!application) {
      throw new PartnerMarketplaceError(
        "PARTNER_APPLICATION_NOT_FOUND",
        404,
        "Candidatura de parceiro não encontrada.",
      );
    }
    if (application.status === "approved") {
      throw new PartnerMarketplaceError(
        "PARTNER_ALREADY_EXISTS",
        409,
        "Esta candidatura já foi aprovada.",
      );
    }
    if (application.status === "declined") {
      throw new PartnerMarketplaceError(
        "PARTNER_APPLICATION_DECLINED",
        409,
        "Esta candidatura foi recusada. Reabra a triagem antes de aprovar.",
      );
    }
    const existing = await this.getPartnerByApplicationId(application.id);
    if (existing) {
      throw new PartnerMarketplaceError(
        "PARTNER_ALREADY_EXISTS",
        409,
        "Já existe uma conta de parceiro para esta candidatura.",
      );
    }

    const account = await this.auth.createPartnerAccount({
      name: application.name,
      email: application.email,
      organizationName: application.companyName,
    });
    const createdAt = nowIso();
    const partner: Partner = {
      id: randomUUID(),
      userId: account.userId,
      organizationId: account.organizationId,
      applicationId: application.id,
      displayName: application.name,
      companyName: application.companyName,
      instagramUrl: application.instagramUrl || "",
      websiteUrl: application.websiteUrl || "",
      specialties: [],
      segments: [],
      maxBrands: PARTNER_DEFAULT_MAX_BRANDS,
      acceptingNew: true,
      payoutKeyType: null,
      hasPayoutKey: false,
      status: "active",
      createdAt,
      updatedAt: createdAt,
    };

    const token = randomBytes(32).toString("base64url");
    const passwordExpiresAt = new Date(
      this.nowMs() + PARTNER_PASSWORD_SETUP_HOURS * 60 * 60 * 1000,
    );

    if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO modo_partners(
            id,user_id,organization_id,application_id,display_name,company_name,
            instagram_url,website_url,specialties,segments,max_brands,accepting_new,status
          ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            partner.id,
            partner.userId,
            partner.organizationId,
            partner.applicationId,
            partner.displayName,
            partner.companyName,
            partner.instagramUrl,
            partner.websiteUrl,
            partner.specialties,
            partner.segments,
            partner.maxBrands,
            partner.acceptingNew,
            partner.status,
          ],
        );
        await client.query(
          `INSERT INTO modo_partner_password_tokens(id,token_hash,user_id,partner_id,expires_at)
           VALUES($1,$2,$3,$4,$5)`,
          [randomUUID(), hashToken(token), account.userId, partner.id, passwordExpiresAt],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    } else {
      this.partners.unshift(partner);
      this.passwordTokens.push({
        id: randomUUID(),
        tokenHash: hashToken(token),
        userId: account.userId,
        partnerId: partner.id,
        expiresAt: passwordExpiresAt,
        usedAt: null,
      });
    }

    await this.partnerService.updateApplicationStatus(application.id, "approved");
    await this.audit("partner.approved", "partner", partner.id, {
      applicationId: application.id,
      email: application.email,
    });

    return {
      partner,
      passwordSetupToken: token,
      passwordSetupUrl: `${this.publicWebUrl}/definir-senha-parceiro?token=${token}`,
      passwordExpiresAt: passwordExpiresAt.toISOString(),
    };
  }

  /** Define a senha do parceiro com o token de 72h (uso único). */
  async setPartnerPassword(token: string, password: string): Promise<Partner> {
    const tokenHash = hashToken(token);
    if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        const result = await client.query<PasswordTokenRow>(
          `SELECT id,user_id,partner_id,expires_at,used_at
           FROM modo_partner_password_tokens WHERE token_hash=$1 LIMIT 1 FOR UPDATE`,
          [tokenHash],
        );
        const record = result.rows[0];
        if (!record || record.used_at || new Date(record.expires_at).getTime() <= this.nowMs()) {
          throw new PartnerMarketplaceError(
            "PARTNER_PASSWORD_TOKEN_INVALID",
            400,
            "Este link de definição de senha é inválido, já foi usado ou expirou.",
          );
        }
        const partner = await this.getPartnerByIdOrThrow(record.partner_id);
        await this.auth.setPassword(record.user_id, password);
        await client.query(`UPDATE modo_partner_password_tokens SET used_at=NOW() WHERE id=$1`, [
          record.id,
        ]);
        await client.query("COMMIT");
        return partner;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }

    const record = this.passwordTokens.find((item) => item.tokenHash === tokenHash);
    if (!record || record.usedAt || record.expiresAt.getTime() <= this.nowMs()) {
      throw new PartnerMarketplaceError(
        "PARTNER_PASSWORD_TOKEN_INVALID",
        400,
        "Este link de definição de senha é inválido, já foi usado ou expirou.",
      );
    }
    const partner = await this.getPartnerByIdOrThrow(record.partnerId);
    await this.auth.setPassword(record.userId, password);
    record.usedAt = new Date();
    return partner;
  }

  // ------------------------------------------------------------------
  // Conta e perfil do parceiro
  // ------------------------------------------------------------------

  async getPartnerByUserId(userId: string): Promise<Partner | null> {
    if (this.pool) {
      const result = await this.pool.query<PartnerRow>(
        `SELECT * FROM modo_partners WHERE user_id=$1 LIMIT 1`,
        [userId],
      );
      return result.rows[0] ? mapPartner(result.rows[0]) : null;
    }
    return this.partners.find((item) => item.userId === userId) ?? null;
  }

  async getPartnerById(id: string): Promise<Partner | null> {
    if (this.pool) {
      const result = await this.pool.query<PartnerRow>(
        `SELECT * FROM modo_partners WHERE id=$1 LIMIT 1`,
        [id],
      );
      return result.rows[0] ? mapPartner(result.rows[0]) : null;
    }
    return this.partners.find((item) => item.id === id) ?? null;
  }

  async getPartnerByApplicationId(applicationId: string): Promise<Partner | null> {
    if (this.pool) {
      const result = await this.pool.query<PartnerRow>(
        `SELECT * FROM modo_partners WHERE application_id=$1 LIMIT 1`,
        [applicationId],
      );
      return result.rows[0] ? mapPartner(result.rows[0]) : null;
    }
    return this.partners.find((item) => item.applicationId === applicationId) ?? null;
  }

  private async getPartnerByIdOrThrow(id: string): Promise<Partner> {
    const partner = await this.getPartnerById(id);
    if (!partner) {
      throw new PartnerMarketplaceError("PARTNER_NOT_FOUND", 404, "Parceiro não encontrado.");
    }
    return partner;
  }

  async updateProfile(partnerId: string, input: PartnerProfileUpdate): Promise<Partner> {
    const partner = await this.getPartnerByIdOrThrow(partnerId);
    const updated: Partner = {
      ...partner,
      displayName: input.displayName ?? partner.displayName,
      companyName: input.companyName ?? partner.companyName,
      instagramUrl: input.instagramUrl ?? partner.instagramUrl,
      websiteUrl: input.websiteUrl ?? partner.websiteUrl,
      specialties: input.specialties ?? partner.specialties,
      segments: input.segments ?? partner.segments,
      maxBrands: input.maxBrands ?? partner.maxBrands,
      acceptingNew: input.acceptingNew ?? partner.acceptingNew,
      payoutKeyType: input.payoutKeyType ?? partner.payoutKeyType,
      hasPayoutKey: input.payoutKey ? true : partner.hasPayoutKey,
      updatedAt: nowIso(),
    };

    if (this.pool) {
      const cipher = input.payoutKey
        ? encryptPartnerPayoutKey(input.payoutKey, this.payoutEncryptionSecret)
        : undefined;
      await this.pool.query(
        `UPDATE modo_partners SET
           display_name=$2, company_name=$3, instagram_url=$4, website_url=$5,
           specialties=$6, segments=$7, max_brands=$8, accepting_new=$9,
           payout_key=COALESCE($10, payout_key), payout_key_type=COALESCE($11, payout_key_type),
           updated_at=NOW()
         WHERE id=$1`,
        [
          partnerId,
          updated.displayName,
          updated.companyName,
          updated.instagramUrl,
          updated.websiteUrl,
          updated.specialties,
          updated.segments,
          updated.maxBrands,
          updated.acceptingNew,
          cipher ?? null,
          input.payoutKeyType ?? null,
        ],
      );
      return updated;
    }

    if (input.payoutKey) {
      this.payoutCiphers.set(
        partnerId,
        encryptPartnerPayoutKey(input.payoutKey, this.payoutEncryptionSecret),
      );
    }
    const index = this.partners.findIndex((item) => item.id === partnerId);
    this.partners[index] = updated;
    return updated;
  }

  // ------------------------------------------------------------------
  // Convites (§3.4, caminho A)
  // ------------------------------------------------------------------

  async createInvite(partnerId: string, input: PartnerInviteCreate): Promise<PartnerInviteCreated> {
    const partner = await this.getPartnerByIdOrThrow(partnerId);
    if (partner.status !== "active") {
      throw new PartnerMarketplaceError(
        "PARTNER_NOT_ACTIVE",
        403,
        "Este parceiro está pausado ou suspenso e não pode convidar.",
      );
    }
    if (!partner.acceptingNew) {
      throw new PartnerMarketplaceError(
        "PARTNER_NOT_ACCEPTING",
        409,
        "Este parceiro pausou novos vínculos no momento.",
      );
    }
    const sentToday = await this.countInvitesCreatedToday(partnerId);
    if (sentToday >= PARTNER_INVITE_DAILY_LIMIT) {
      throw new PartnerMarketplaceError(
        "PARTNER_INVITE_RATE_LIMIT",
        429,
        "Limite de 10 convites por dia atingido. Tente novamente amanhã.",
      );
    }

    const token = randomBytes(32).toString("base64url");
    const createdAt = nowIso();
    const expiresAt = new Date(this.nowMs() + PARTNER_INVITE_DAYS * 24 * 60 * 60 * 1000);
    const invite: PartnerInvite = {
      id: randomUUID(),
      partnerId,
      brandId: input.brandId ?? null,
      brandName: input.brandName ?? null,
      inviteeName: input.inviteeName,
      inviteeEmail: input.inviteeEmail,
      inviteeWhatsapp: input.inviteeWhatsapp ?? "",
      source: input.source ?? "partner_panel",
      status: "sent",
      openedAt: null,
      acceptedAt: null,
      declinedAt: null,
      expiresAt: expiresAt.toISOString(),
      createdAt,
    };

    if (this.pool) {
      await this.pool.query(
        `INSERT INTO modo_partner_invites(
          id,token_hash,partner_id,brand_id,brand_name,invitee_name,invitee_email,
          invitee_whatsapp,source,status,expires_at
        ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          invite.id,
          hashToken(token),
          invite.partnerId,
          invite.brandId,
          invite.brandName,
          invite.inviteeName,
          invite.inviteeEmail,
          invite.inviteeWhatsapp,
          invite.source,
          invite.status,
          expiresAt,
        ],
      );
    } else {
      this.invites.unshift({ ...invite, tokenHash: hashToken(token) });
    }

    return { ...invite, token, inviteUrl: `${this.publicWebUrl}/convite/${token}` };
  }

  async listInvites(partnerId: string): Promise<{
    invites: PartnerInvite[];
    funnel: Record<PartnerInvite["status"], number>;
  }> {
    await this.getPartnerByIdOrThrow(partnerId);
    const invites = await this.findInvitesByPartner(partnerId);
    const funnel: Record<PartnerInvite["status"], number> = {
      sent: 0,
      opened: 0,
      accepted: 0,
      declined: 0,
      expired: 0,
    };
    for (const invite of invites) funnel[invite.status] += 1;
    return { invites, funnel };
  }

  async resendInvite(partnerId: string, inviteId: string): Promise<PartnerInviteCreated> {
    const invite = await this.findInviteById(inviteId);
    if (!invite || invite.partnerId !== partnerId) {
      throw new PartnerMarketplaceError("PARTNER_INVITE_NOT_FOUND", 404, "Convite não encontrado.");
    }
    if (invite.status !== "sent" && invite.status !== "opened") {
      throw new PartnerMarketplaceError(
        "PARTNER_INVITE_NOT_RESENDABLE",
        409,
        "Só é possível reenviar convites enviados ou abertos.",
      );
    }
    const sentToday = await this.countInvitesCreatedToday(partnerId);
    if (sentToday >= PARTNER_INVITE_DAILY_LIMIT) {
      throw new PartnerMarketplaceError(
        "PARTNER_INVITE_RATE_LIMIT",
        429,
        "Limite de 10 convites por dia atingido. Tente novamente amanhã.",
      );
    }
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(this.nowMs() + PARTNER_INVITE_DAYS * 24 * 60 * 60 * 1000);
    if (this.pool) {
      await this.pool.query(
        `UPDATE modo_partner_invites
         SET token_hash=$2, status='sent', opened_at=NULL, expires_at=$3, created_at=NOW()
         WHERE id=$1`,
        [inviteId, hashToken(token), expiresAt],
      );
    } else {
      const record = this.invites.find((item) => item.id === inviteId);
      if (record) {
        record.tokenHash = hashToken(token);
        record.status = "sent";
        record.openedAt = null;
        record.expiresAt = expiresAt.toISOString();
        record.createdAt = nowIso();
      }
    }
    const refreshed = {
      ...invite,
      status: "sent" as const,
      openedAt: null,
      expiresAt: expiresAt.toISOString(),
      createdAt: nowIso(),
    };
    return { ...refreshed, token, inviteUrl: `${this.publicWebUrl}/convite/${token}` };
  }

  /** Cliente abre o link: vê quem convidou e marca o convite como aberto. */
  async previewInvite(token: string): Promise<PartnerInvitePreview> {
    const invite = await this.findInviteByToken(token);
    if (!invite) {
      throw new PartnerMarketplaceError("PARTNER_INVITE_NOT_FOUND", 404, "Convite não encontrado.");
    }
    const partner = await this.getPartnerByIdOrThrow(invite.partnerId);
    if (
      (invite.status === "sent" || invite.status === "opened") &&
      new Date(invite.expiresAt).getTime() <= this.nowMs()
    ) {
      await this.markInviteExpired(invite.id);
    } else {
      await this.markInviteOpenedIfNeeded(invite);
    }
    const current = await this.findInviteById(invite.id);
    const status = current?.status ?? invite.status;
    return {
      token,
      status,
      expiresAt: invite.expiresAt,
      inviteeName: invite.inviteeName,
      inviteeEmail: invite.inviteeEmail,
      brandName: invite.brandName,
      partner: {
        displayName: partner.displayName,
        companyName: partner.companyName,
        instagramUrl: partner.instagramUrl,
      },
    };
  }

  /**
   * Cliente aceita o vínculo (exige login). Cria o vínculo `active` em
   * `modo_partner_brand_links` — único por parceiro+marca — e marca o
   * convite como aceito (uso único).
   */
  async acceptInvite(
    token: string,
    client: AuthContext,
    input: PartnerInviteAccept,
  ): Promise<{ link: PartnerBrandLink; brandId: string }> {
    const invite = await this.findInviteByToken(token);
    if (!invite) {
      throw new PartnerMarketplaceError("PARTNER_INVITE_NOT_FOUND", 404, "Convite não encontrado.");
    }
    if (invite.status === "accepted" || invite.status === "declined") {
      throw new PartnerMarketplaceError(
        "PARTNER_INVITE_ALREADY_USED",
        409,
        "Este convite já foi respondido.",
      );
    }
    if (invite.status === "expired" || new Date(invite.expiresAt).getTime() <= this.nowMs()) {
      await this.markInviteExpired(invite.id);
      throw new PartnerMarketplaceError("PARTNER_INVITE_EXPIRED", 410, "Este convite expirou.");
    }
    if (client.user.email.toLowerCase() !== invite.inviteeEmail.toLowerCase()) {
      throw new PartnerMarketplaceError(
        "PARTNER_INVITE_EMAIL_MISMATCH",
        403,
        "Este convite foi enviado para outro e-mail. Entre com a conta do e-mail convidado.",
      );
    }
    const partner = await this.getPartnerByIdOrThrow(invite.partnerId);
    if (partner.status !== "active" || !partner.acceptingNew) {
      throw new PartnerMarketplaceError(
        "PARTNER_NOT_ACCEPTING",
        409,
        "Este parceiro pausou novos vínculos no momento.",
      );
    }

    // Resolve a marca: a do convite, a informada no aceite, ou uma nova.
    const brandId = input.brandId ?? invite.brandId ?? null;
    let resolvedBrandId: string;
    if (brandId) {
      const brands = await this.auth.listBrands(client.organization.id);
      const brand = brands.find((item) => item.id === brandId);
      if (!brand) {
        throw new PartnerMarketplaceError(
          "BRAND_NOT_FOUND",
          404,
          "Marca não encontrada nesta organização.",
        );
      }
      resolvedBrandId = brand.id;
    } else {
      const brandName = input.brandName ?? invite.brandName;
      if (!brandName) {
        // Cliente com uma única marca não precisa escolhê-la: o aceite
        // vale para ela. Com zero ou várias, a marca é obrigatória.
        const brands = await this.auth.listBrands(client.organization.id);
        if (brands.length === 1) {
          resolvedBrandId = brands[0].id;
        } else {
          throw new PartnerMarketplaceError(
            "PARTNER_INVITE_BRAND_REQUIRED",
            400,
            "Informe a marca (existente ou o nome da nova marca) para aceitar o vínculo.",
          );
        }
      } else {
        const created = await this.auth.createBrand(client.organization.id, {
          name: brandName,
          instagramHandle: "",
          niche: toNiche(input.niche),
        });
        resolvedBrandId = created.id;
      }
    }

    const permissions: PartnerBrandPermissions = {
      canCreate: input.permissions?.canCreate ?? true,
      canApprove: input.permissions?.canApprove ?? false,
      canPublish: input.permissions?.canPublish ?? true,
      canViewMetrics: input.permissions?.canViewMetrics ?? true,
    };

    const existingLinks = await this.findLinksByBrand(resolvedBrandId);
    const activePrimary = existingLinks.find(
      (link) => link.status === "active" && link.role === "primary",
    );
    const role = input.role ?? (activePrimary ? "collaborator" : "primary");
    if (role === "primary" && activePrimary && activePrimary.partnerId !== partner.id) {
      throw new PartnerMarketplaceError(
        "PRIMARY_PARTNER_EXISTS",
        409,
        "Esta marca já tem um parceiro principal. O novo vínculo só pode ser de colaborador.",
      );
    }

    const ownLink = existingLinks.find((link) => link.partnerId === partner.id);
    if (ownLink?.status === "active") {
      throw new PartnerMarketplaceError(
        "PARTNER_LINK_ALREADY_EXISTS",
        409,
        "Este parceiro já está vinculado a esta marca.",
      );
    }
    const activeCount = await this.countActiveLinks(partner.id);
    if (!ownLink && activeCount >= partner.maxBrands) {
      throw new PartnerMarketplaceError(
        "PARTNER_BRAND_LIMIT_REACHED",
        409,
        "Este parceiro já atingiu o limite de marcas que aceita atender.",
      );
    }

    const now = nowIso();
    if (ownLink) {
      // Reaceite após revogação: reativa o mesmo vínculo com as novas
      // permissões, em vez de criar um segundo registro.
      const reactivated: PartnerBrandLink = {
        ...ownLink,
        role,
        canCreate: permissions.canCreate,
        canApprove: permissions.canApprove,
        canPublish: permissions.canPublish,
        canViewMetrics: permissions.canViewMetrics,
        status: "active",
        inviteId: invite.id,
        acceptedAt: now,
        revokedAt: null,
        revokedReason: null,
        updatedAt: now,
      };
      await this.saveLink(reactivated);
      await this.markInviteAccepted(invite.id, now);
      await this.audit("partner.link.reactivated", "partner_brand_link", reactivated.id, {
        partnerId: partner.id,
        brandId: resolvedBrandId,
      });
      return { link: reactivated, brandId: resolvedBrandId };
    }

    const link: PartnerBrandLink = {
      id: randomUUID(),
      partnerId: partner.id,
      brandId: resolvedBrandId,
      organizationId: client.organization.id,
      inviteId: invite.id,
      role,
      canCreate: permissions.canCreate,
      canApprove: permissions.canApprove,
      canPublish: permissions.canPublish,
      canViewMetrics: permissions.canViewMetrics,
      status: "active",
      invitedBy: "partner",
      acceptedAt: now,
      revokedAt: null,
      revokedReason: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.insertLink(link);
    await this.markInviteAccepted(invite.id, now);
    await this.audit("partner.link.created", "partner_brand_link", link.id, {
      partnerId: partner.id,
      brandId: resolvedBrandId,
      role,
    });
    return { link, brandId: resolvedBrandId };
  }

  /** Cliente recusa o vínculo (exige login, como o aceite). */
  async declineInvite(token: string, client: AuthContext): Promise<PartnerInvite> {
    const invite = await this.findInviteByToken(token);
    if (!invite) {
      throw new PartnerMarketplaceError("PARTNER_INVITE_NOT_FOUND", 404, "Convite não encontrado.");
    }
    if (invite.status === "accepted" || invite.status === "declined") {
      throw new PartnerMarketplaceError(
        "PARTNER_INVITE_ALREADY_USED",
        409,
        "Este convite já foi respondido.",
      );
    }
    if (invite.status === "expired" || new Date(invite.expiresAt).getTime() <= this.nowMs()) {
      await this.markInviteExpired(invite.id);
      throw new PartnerMarketplaceError("PARTNER_INVITE_EXPIRED", 410, "Este convite expirou.");
    }
    if (client.user.email.toLowerCase() !== invite.inviteeEmail.toLowerCase()) {
      throw new PartnerMarketplaceError(
        "PARTNER_INVITE_EMAIL_MISMATCH",
        403,
        "Este convite foi enviado para outro e-mail. Entre com a conta do e-mail convidado.",
      );
    }
    const now = nowIso();
    if (this.pool) {
      const result = await this.pool.query<InviteRow>(
        `UPDATE modo_partner_invites SET status='declined', declined_at=$2
         WHERE id=$1 RETURNING *`,
        [invite.id, now],
      );
      return mapInvite(result.rows[0]);
    }
    const record = this.invites.find((item) => item.id === invite.id);
    if (record) {
      record.status = "declined";
      record.declinedAt = now;
    }
    return { ...invite, status: "declined", declinedAt: now };
  }

  // ------------------------------------------------------------------
  // Marcas vinculadas e verificação de acesso
  // ------------------------------------------------------------------

  /** Marcas com vínculo `active` — só elas aparecem para o parceiro. */
  async listLinkedBrands(partnerId: string): Promise<PartnerLinkedBrand[]> {
    await this.getPartnerByIdOrThrow(partnerId);
    const links = await this.findLinksByPartner(partnerId, "active");
    const result: PartnerLinkedBrand[] = [];
    for (const link of links) {
      const brands = await this.auth.listBrands(link.organizationId);
      const brand = brands.find((item) => item.id === link.brandId);
      if (!brand) continue;
      result.push({
        brandId: brand.id,
        organizationId: brand.organizationId,
        name: brand.name,
        websiteUrl: brand.websiteUrl,
        instagramHandle: brand.instagramHandle,
        niche: brand.niche,
        link,
      });
    }
    return result;
  }

  /** Marca vinculada com vínculo `active`, ou null quando não há acesso. */
  async getLinkedBrand(partnerId: string, brandId: string): Promise<PartnerLinkedBrand | null> {
    const links = await this.findLinksByPartner(partnerId, "active");
    const link = links.find((item) => item.brandId === brandId);
    if (!link) return null;
    const brands = await this.auth.listBrands(link.organizationId);
    const brand = brands.find((item) => item.id === brandId);
    if (!brand) return null;
    return {
      brandId: brand.id,
      organizationId: brand.organizationId,
      name: brand.name,
      websiteUrl: brand.websiteUrl,
      instagramHandle: brand.instagramHandle,
      niche: brand.niche,
      link,
    };
  }

  /** O parceiro só vê a marca quando o vínculo está `active`. */
  async canPartnerAccessBrand(partnerId: string, brandId: string): Promise<boolean> {
    return (await this.getLinkedBrand(partnerId, brandId)) !== null;
  }

  async requirePartnerBrandAccess(partnerId: string, brandId: string): Promise<PartnerLinkedBrand> {
    const linked = await this.getLinkedBrand(partnerId, brandId);
    if (!linked) {
      throw new PartnerMarketplaceError(
        "PARTNER_BRAND_ACCESS_DENIED",
        403,
        "Esta marca não está vinculada a este parceiro.",
      );
    }
    return linked;
  }

  /**
   * Revogação pelo próprio parceiro: corta o acesso na hora. O histórico
   * de peças permanece na marca; o vínculo revogado não volta a ver nada.
   */
  async revokeOwnLink(
    partnerId: string,
    brandId: string,
    reason?: string,
  ): Promise<PartnerBrandLink> {
    const links = await this.findLinksByPartner(partnerId, "active");
    const link = links.find((item) => item.brandId === brandId);
    if (!link) {
      throw new PartnerMarketplaceError("PARTNER_LINK_NOT_FOUND", 404, "Vínculo não encontrado.");
    }
    return this.revokeLink(link, reason ?? "Revogado pelo parceiro.");
  }

  /**
   * Revogação pelo cliente (dono da marca): revoga todos os vínculos
   * ativos da marca. O cliente pode revogar a qualquer momento.
   */
  async revokeBrandLinks(
    organizationId: string,
    brandId: string,
    reason?: string,
  ): Promise<PartnerBrandLink[]> {
    const brands = await this.auth.listBrands(organizationId);
    if (!brands.some((item) => item.id === brandId)) {
      throw new PartnerMarketplaceError(
        "BRAND_NOT_FOUND",
        404,
        "Marca não encontrada nesta organização.",
      );
    }
    const links = (await this.findLinksByBrand(brandId)).filter((item) => item.status === "active");
    const revoked: PartnerBrandLink[] = [];
    for (const link of links) {
      revoked.push(await this.revokeLink(link, reason ?? "Revogado pelo cliente."));
    }
    return revoked;
  }

  /** Ajuste de permissões do vínculo — só o cliente (dono da marca). */
  async updateLinkPermissions(
    organizationId: string,
    brandId: string,
    input: {
      partnerId?: string;
      canCreate?: boolean;
      canApprove?: boolean;
      canPublish?: boolean;
      canViewMetrics?: boolean;
    },
  ): Promise<PartnerBrandLink> {
    const brands = await this.auth.listBrands(organizationId);
    if (!brands.some((item) => item.id === brandId)) {
      throw new PartnerMarketplaceError(
        "BRAND_NOT_FOUND",
        404,
        "Marca não encontrada nesta organização.",
      );
    }
    const active = (await this.findLinksByBrand(brandId)).filter(
      (item) => item.status === "active",
    );
    let link: PartnerBrandLink | undefined;
    if (input.partnerId) {
      link = active.find((item) => item.partnerId === input.partnerId);
    } else if (active.length === 1) {
      link = active[0];
    } else {
      link = active.find((item) => item.role === "primary");
    }
    if (!link) {
      throw new PartnerMarketplaceError("PARTNER_LINK_NOT_FOUND", 404, "Vínculo não encontrado.");
    }
    const updated: PartnerBrandLink = {
      ...link,
      canCreate: input.canCreate ?? link.canCreate,
      canApprove: input.canApprove ?? link.canApprove,
      canPublish: input.canPublish ?? link.canPublish,
      canViewMetrics: input.canViewMetrics ?? link.canViewMetrics,
      updatedAt: nowIso(),
    };
    await this.saveLink(updated);
    await this.audit("partner.link.permissions_updated", "partner_brand_link", updated.id, {
      partnerId: updated.partnerId,
      brandId,
      canApprove: updated.canApprove,
    });
    return updated;
  }

  // ------------------------------------------------------------------
  // Admin
  // ------------------------------------------------------------------

  async listPartners(): Promise<
    Array<Partner & { activeLinks: number; invites: Record<PartnerInvite["status"], number> }>
  > {
    const partners = this.pool
      ? (
          await this.pool.query<PartnerRow>(`SELECT * FROM modo_partners ORDER BY created_at DESC`)
        ).rows.map(mapPartner)
      : [...this.partners];
    const result: Array<
      Partner & { activeLinks: number; invites: Record<PartnerInvite["status"], number> }
    > = [];
    for (const partner of partners) {
      const links = await this.findLinksByPartner(partner.id);
      const invites = await this.findInvitesByPartner(partner.id);
      const funnel: Record<PartnerInvite["status"], number> = {
        sent: 0,
        opened: 0,
        accepted: 0,
        declined: 0,
        expired: 0,
      };
      for (const invite of invites) funnel[invite.status] += 1;
      result.push({
        ...partner,
        activeLinks: links.filter((link) => link.status === "active").length,
        invites: funnel,
      });
    }
    return result;
  }

  async updatePartnerAdmin(partnerId: string, input: PartnerAdminUpdate): Promise<Partner> {
    const partner = await this.getPartnerByIdOrThrow(partnerId);
    const updated: Partner = {
      ...partner,
      status: input.status ?? partner.status,
      maxBrands: input.maxBrands ?? partner.maxBrands,
      acceptingNew: input.acceptingNew ?? partner.acceptingNew,
      updatedAt: nowIso(),
    };
    if (this.pool) {
      await this.pool.query(
        `UPDATE modo_partners SET status=$2, max_brands=$3, accepting_new=$4, updated_at=NOW() WHERE id=$1`,
        [partnerId, updated.status, updated.maxBrands, updated.acceptingNew],
      );
    } else {
      const index = this.partners.findIndex((item) => item.id === partnerId);
      this.partners[index] = updated;
    }
    return updated;
  }

  // ------------------------------------------------------------------
  // Acesso interno (memória / Postgres)
  // ------------------------------------------------------------------

  private async countInvitesCreatedToday(partnerId: string): Promise<number> {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    if (this.pool) {
      const result = await this.pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM modo_partner_invites
         WHERE partner_id=$1 AND created_at >= $2`,
        [partnerId, startOfDay],
      );
      return Number(result.rows[0]?.count ?? 0);
    }
    return this.invites.filter(
      (item) => item.partnerId === partnerId && new Date(item.createdAt) >= startOfDay,
    ).length;
  }

  private async findInvitesByPartner(partnerId: string): Promise<PartnerInvite[]> {
    if (this.pool) {
      const result = await this.pool.query<InviteRow>(
        `SELECT * FROM modo_partner_invites WHERE partner_id=$1 ORDER BY created_at DESC`,
        [partnerId],
      );
      return result.rows.map(mapInvite);
    }
    return this.invites
      .filter((item) => item.partnerId === partnerId)
      .map(({ tokenHash: _tokenHash, ...invite }) => invite);
  }

  private async findInviteById(id: string): Promise<PartnerInvite | null> {
    if (this.pool) {
      const result = await this.pool.query<InviteRow>(
        `SELECT * FROM modo_partner_invites WHERE id=$1 LIMIT 1`,
        [id],
      );
      return result.rows[0] ? mapInvite(result.rows[0]) : null;
    }
    const record = this.invites.find((item) => item.id === id);
    if (!record) return null;
    const { tokenHash: _tokenHash, ...invite } = record;
    return invite;
  }

  private async findInviteByToken(token: string): Promise<PartnerInvite | null> {
    const tokenHash = hashToken(token);
    if (this.pool) {
      const result = await this.pool.query<InviteRow>(
        `SELECT * FROM modo_partner_invites WHERE token_hash=$1 LIMIT 1`,
        [tokenHash],
      );
      return result.rows[0] ? mapInvite(result.rows[0]) : null;
    }
    const record = this.invites.find((item) => item.tokenHash === tokenHash);
    if (!record) return null;
    const { tokenHash: _tokenHash, ...invite } = record;
    return invite;
  }

  private async markInviteOpenedIfNeeded(invite: PartnerInvite): Promise<void> {
    if (invite.status !== "sent") return;
    if (this.pool) {
      await this.pool.query(
        `UPDATE modo_partner_invites SET status='opened', opened_at=NOW() WHERE id=$1 AND status='sent'`,
        [invite.id],
      );
      return;
    }
    const record = this.invites.find((item) => item.id === invite.id);
    if (record && record.status === "sent") {
      record.status = "opened";
      record.openedAt = nowIso();
    }
  }

  private async markInviteAccepted(inviteId: string, acceptedAt: string): Promise<void> {
    if (this.pool) {
      await this.pool.query(
        `UPDATE modo_partner_invites SET status='accepted', accepted_at=$2 WHERE id=$1`,
        [inviteId, acceptedAt],
      );
      return;
    }
    const record = this.invites.find((item) => item.id === inviteId);
    if (record) {
      record.status = "accepted";
      record.acceptedAt = acceptedAt;
    }
  }

  private async markInviteExpired(inviteId: string): Promise<void> {
    if (this.pool) {
      await this.pool.query(
        `UPDATE modo_partner_invites SET status='expired' WHERE id=$1 AND status IN ('sent','opened')`,
        [inviteId],
      );
      return;
    }
    const record = this.invites.find((item) => item.id === inviteId);
    if (record && (record.status === "sent" || record.status === "opened")) {
      record.status = "expired";
    }
  }

  private async findLinksByPartner(
    partnerId: string,
    status?: PartnerBrandLink["status"],
  ): Promise<PartnerBrandLink[]> {
    if (this.pool) {
      const result = await this.pool.query<LinkRow>(
        status
          ? `SELECT * FROM modo_partner_brand_links WHERE partner_id=$1 AND status=$2 ORDER BY created_at DESC`
          : `SELECT * FROM modo_partner_brand_links WHERE partner_id=$1 ORDER BY created_at DESC`,
        status ? [partnerId, status] : [partnerId],
      );
      return result.rows.map(mapLink);
    }
    return this.links.filter(
      (item) => item.partnerId === partnerId && (!status || item.status === status),
    );
  }

  private async findLinksByBrand(brandId: string): Promise<PartnerBrandLink[]> {
    if (this.pool) {
      const result = await this.pool.query<LinkRow>(
        `SELECT * FROM modo_partner_brand_links WHERE brand_id=$1 ORDER BY created_at DESC`,
        [brandId],
      );
      return result.rows.map(mapLink);
    }
    return this.links.filter((item) => item.brandId === brandId);
  }

  private async countActiveLinks(partnerId: string): Promise<number> {
    return (await this.findLinksByPartner(partnerId, "active")).length;
  }

  private async insertLink(link: PartnerBrandLink): Promise<void> {
    if (this.pool) {
      try {
        await this.pool.query(
          `INSERT INTO modo_partner_brand_links(
            id,partner_id,brand_id,organization_id,invite_id,role,
            can_create,can_approve,can_publish,can_view_metrics,status,invited_by,accepted_at
          ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            link.id,
            link.partnerId,
            link.brandId,
            link.organizationId,
            link.inviteId,
            link.role,
            link.canCreate,
            link.canApprove,
            link.canPublish,
            link.canViewMetrics,
            link.status,
            link.invitedBy,
            link.acceptedAt,
          ],
        );
      } catch (error) {
        if ((error as { code?: string }).code === "23505") {
          throw new PartnerMarketplaceError(
            "PARTNER_LINK_ALREADY_EXISTS",
            409,
            "Este parceiro já está vinculado a esta marca.",
          );
        }
        throw error;
      }
      return;
    }
    this.links.unshift(link);
  }

  private async saveLink(link: PartnerBrandLink): Promise<void> {
    if (this.pool) {
      await this.pool.query(
        `UPDATE modo_partner_brand_links SET
           role=$2, can_create=$3, can_approve=$4, can_publish=$5, can_view_metrics=$6,
           status=$7, invite_id=$8, accepted_at=$9, revoked_at=$10, revoked_reason=$11,
           updated_at=NOW()
         WHERE id=$1`,
        [
          link.id,
          link.role,
          link.canCreate,
          link.canApprove,
          link.canPublish,
          link.canViewMetrics,
          link.status,
          link.inviteId,
          link.acceptedAt,
          link.revokedAt,
          link.revokedReason,
        ],
      );
      return;
    }
    const index = this.links.findIndex((item) => item.id === link.id);
    if (index >= 0) this.links[index] = link;
  }

  private async revokeLink(link: PartnerBrandLink, reason: string): Promise<PartnerBrandLink> {
    const revoked: PartnerBrandLink = {
      ...link,
      status: "revoked",
      revokedAt: nowIso(),
      revokedReason: reason,
      updatedAt: nowIso(),
    };
    await this.saveLink(revoked);
    await this.audit("partner.link.revoked", "partner_brand_link", revoked.id, {
      partnerId: revoked.partnerId,
      brandId: revoked.brandId,
      reason,
    });
    return revoked;
  }

  private async audit(
    action: string,
    targetType: string,
    targetId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    if (!this.pool) return;
    // Auditoria em modo_admin_audit_log (§4.5). Best-effort: nunca falha
    // a operação se a tabela ainda não existir.
    try {
      await this.pool.query(
        `INSERT INTO modo_admin_audit_log(id,action,target_type,target_id,metadata)
         VALUES($1,$2,$3,$4,$5::jsonb)`,
        [randomUUID(), action, targetType, targetId, JSON.stringify(metadata)],
      );
    } catch {
      // Auditoria indisponível — a operação já foi concluída.
    }
  }
}
