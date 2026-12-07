import { randomUUID } from "node:crypto";
import pg, { type Pool } from "pg";
import type { PartnerPayout } from "@modo/contracts/partner-marketplace";
import {
  type MarketplaceSupportRequest,
  type SupportRequestService,
} from "./support-request-service.js";

const { Pool: PgPool } = pg;

const RELEASE_GRACE_DAYS = 7;

interface Options {
  databaseUrl?: string;
  databaseSsl?: boolean;
  supportRequests: SupportRequestService;
}

export class PartnerPayoutError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "PartnerPayoutError";
  }
}

export type StoredPayout = PartnerPayout;

/**
 * Regra anti-fraude (§3.7 da especificação): o repasse só é liberado após a
 * conclusão confirmada do pedido — `completed` + confirmação do cliente,
 * ou 7 dias sem contestação após a conclusão. Sem isso, o pagamento falha.
 *
 * Meio de repasse NÃO assumido: sem Stripe Connect e sem Pix automático.
 * O pagamento é só um registro manual com comprovante (receipt_ref).
 */
export function isPayoutReleasable(
  request: MarketplaceSupportRequest,
  now: Date = new Date(),
): boolean {
  if (request.status !== "completed") return false;
  if (request.confirmedAt) return true;
  if (!request.completedAt) return false;
  const completedAt = new Date(request.completedAt).getTime();
  const graceMs = RELEASE_GRACE_DAYS * 24 * 60 * 60 * 1000;
  return now.getTime() - completedAt >= graceMs;
}

interface PayoutRow {
  id: string;
  partner_id: string;
  support_request_id: string;
  amount_cents: number;
  currency: string;
  status: PartnerPayout["status"];
  paid_at: Date | null;
  receipt_ref: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapRow(row: PayoutRow): StoredPayout {
  return {
    id: row.id,
    partnerId: row.partner_id,
    supportRequestId: row.support_request_id,
    amountCents: Number(row.amount_cents),
    currency: row.currency,
    status: row.status,
    paidAt: row.paid_at ? row.paid_at.toISOString() : null,
    receiptRef: row.receipt_ref,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export class PartnerPayoutService {
  private readonly pool?: Pool;
  private readonly supportRequests: SupportRequestService;
  private readonly payouts: StoredPayout[] = [];

  constructor(options: Options) {
    this.supportRequests = options.supportRequests;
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
      CREATE TABLE IF NOT EXISTS modo_partner_payouts (
        id TEXT PRIMARY KEY,
        partner_id TEXT NOT NULL REFERENCES modo_partners(id),
        support_request_id TEXT REFERENCES modo_human_support_requests(id),
        amount_cents INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'BRL',
        status TEXT NOT NULL DEFAULT 'pending',
        paid_at TIMESTAMPTZ,
        receipt_ref TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS modo_partner_payouts_request_idx
        ON modo_partner_payouts(support_request_id);
      CREATE INDEX IF NOT EXISTS modo_partner_payouts_partner_idx
        ON modo_partner_payouts(partner_id, created_at DESC);
    `);
  }

  async close() {
    await this.pool?.end();
  }

  /**
   * Registra um repasse pendente. O valor é informado explicitamente pelo
   * admin — não há fee, comissão ou taxa padrão. Só pode ser criado para um
   * pedido em execução ou concluído, atribuído a este parceiro.
   */
  async createPayout(input: {
    partnerId: string;
    supportRequestId: string;
    amountCents: number;
  }): Promise<StoredPayout> {
    const partner = await this.supportRequests.findPartnerById(input.partnerId);
    if (!partner) {
      throw new PartnerPayoutError("PARTNER_NOT_FOUND", 404, "Parceiro não encontrado.");
    }
    const request = await this.supportRequests.getRequest(input.supportRequestId);
    if (!request) {
      throw new PartnerPayoutError(
        "SUPPORT_REQUEST_NOT_FOUND",
        404,
        "Pedido de apoio não encontrado.",
      );
    }
    if (request.assignedPartnerId !== input.partnerId) {
      throw new PartnerPayoutError(
        "PAYOUT_EXECUTOR_MISMATCH",
        409,
        "O repasse só pode ser registrado para o parceiro que executou o pedido.",
      );
    }
    if (request.status !== "in_progress" && request.status !== "completed") {
      throw new PartnerPayoutError(
        "PAYOUT_TOO_EARLY",
        409,
        "O repasse só pode ser registrado depois que a execução começa.",
      );
    }
    const existing = await this.findBySupportRequest(input.supportRequestId);
    if (existing) {
      throw new PartnerPayoutError(
        "PAYOUT_ALREADY_EXISTS",
        409,
        "Já existe um repasse registrado para este pedido.",
      );
    }
    const createdAt = new Date().toISOString();
    const payout: StoredPayout = {
      id: randomUUID(),
      partnerId: input.partnerId,
      supportRequestId: input.supportRequestId,
      amountCents: input.amountCents,
      currency: "BRL",
      status: "pending",
      paidAt: null,
      receiptRef: null,
      createdAt,
      updatedAt: createdAt,
    };
    if (!this.pool) {
      this.payouts.unshift(payout);
      return payout;
    }
    const result = await this.pool.query<PayoutRow>(
      `INSERT INTO modo_partner_payouts(id,partner_id,support_request_id,amount_cents)
       VALUES($1,$2,$3,$4) RETURNING *`,
      [payout.id, payout.partnerId, payout.supportRequestId, payout.amountCents],
    );
    return mapRow(result.rows[0]);
  }

  async findBySupportRequest(supportRequestId: string): Promise<StoredPayout | null> {
    if (!this.pool) {
      return this.payouts.find((item) => item.supportRequestId === supportRequestId) ?? null;
    }
    const result = await this.pool.query<PayoutRow>(
      "SELECT * FROM modo_partner_payouts WHERE support_request_id=$1 LIMIT 1",
      [supportRequestId],
    );
    const row = result.rows[0];
    return row ? mapRow(row) : null;
  }

  async listForPartner(partnerId: string): Promise<StoredPayout[]> {
    if (!this.pool) {
      return this.payouts.filter((item) => item.partnerId === partnerId);
    }
    const result = await this.pool.query<PayoutRow>(
      `SELECT * FROM modo_partner_payouts
       WHERE partner_id=$1 ORDER BY created_at DESC LIMIT 100`,
      [partnerId],
    );
    return result.rows.map(mapRow);
  }

  /** Repasses do parceiro dono da sessão ("me"). Sem conta de parceiro: 404. */
  async listForUser(userId: string): Promise<StoredPayout[]> {
    const partner = await this.supportRequests.findPartnerByUserId(userId);
    if (!partner) {
      throw new PartnerPayoutError(
        "PARTNER_NOT_FOUND",
        404,
        "Nenhuma conta de parceiro vinculada a este usuário.",
      );
    }
    return this.listForPartner(partner.id);
  }

  async getPayout(id: string): Promise<StoredPayout | null> {
    if (!this.pool) return this.payouts.find((item) => item.id === id) ?? null;
    const result = await this.pool.query<PayoutRow>(
      "SELECT * FROM modo_partner_payouts WHERE id=$1 LIMIT 1",
      [id],
    );
    const row = result.rows[0];
    return row ? mapRow(row) : null;
  }

  /**
   * Registra o pagamento (manual, com comprovante). A liberação exige a
   * regra anti-fraude: pedido `completed` + confirmação do cliente, ou
   * 7 dias sem contestação após a conclusão. Fora disso, falha com 409.
   */
  async payPayout(input: {
    partnerId: string;
    payoutId: string;
    receiptRef: string;
  }): Promise<StoredPayout> {
    const payout = await this.getPayout(input.payoutId);
    if (!payout || payout.partnerId !== input.partnerId) {
      throw new PartnerPayoutError("PAYOUT_NOT_FOUND", 404, "Repasse não encontrado.");
    }
    if (payout.status !== "pending") {
      throw new PartnerPayoutError(
        "PAYOUT_NOT_PENDING",
        409,
        `O repasse já está ${payout.status}.`,
      );
    }
    const request = await this.supportRequests.getRequest(payout.supportRequestId);
    if (!request) {
      throw new PartnerPayoutError(
        "PAYOUT_NOT_RELEASED",
        409,
        "O pedido do repasse não foi encontrado.",
      );
    }
    if (!isPayoutReleasable(request)) {
      if (request.status !== "completed") {
        throw new PartnerPayoutError(
          "PAYOUT_NOT_RELEASED",
          409,
          "O repasse só é liberado após a conclusão do pedido.",
        );
      }
      throw new PartnerPayoutError(
        "PAYOUT_NOT_RELEASED",
        409,
        "O repasse só é liberado após a confirmação do cliente ou 7 dias sem contestação.",
      );
    }
    if (!this.pool) {
      const updated: StoredPayout = {
        ...payout,
        status: "paid",
        paidAt: new Date().toISOString(),
        receiptRef: input.receiptRef,
        updatedAt: new Date().toISOString(),
      };
      const index = this.payouts.findIndex((item) => item.id === payout.id);
      this.payouts[index] = updated;
      return updated;
    }
    const result = await this.pool.query<PayoutRow>(
      `UPDATE modo_partner_payouts SET
        status='paid', paid_at=NOW(), receipt_ref=$2, updated_at=NOW()
       WHERE id=$1 AND status='pending' RETURNING *`,
      [payout.id, input.receiptRef],
    );
    if (!result.rowCount) {
      throw new PartnerPayoutError(
        "PAYOUT_NOT_PENDING",
        409,
        "O repasse já foi pago ou cancelado.",
      );
    }
    return mapRow(result.rows[0]);
  }
}
