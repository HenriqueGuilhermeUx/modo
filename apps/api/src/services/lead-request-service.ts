import { randomUUID } from "node:crypto";
import pg from "pg";

/**
 * Pedidos de "Leads sob consulta" — serviço operado manualmente pela equipe
 * MODO (sem busca automática). O pedido é persistido e notificado; a entrega
 * é feita em até 1 dia útil após a cotação (Pix avulso) ou, para assinantes
 * com plano pago ativo, na primeira geração de teste gratuita.
 *
 * Regra do teste grátis: 1 geração por conta (organização), até 20 leads,
 * apenas para plano pago ativo. Trial e visitantes pedem sob consulta.
 * A trava é garantida no banco por índice único parcial, não só na aplicação.
 */

export const FREE_TEST_LEAD_QUANTITY = 20;
export const LEAD_QUANTITY_OPTIONS = [20, 50, 100] as const;

export class LeadRequestError extends Error {
  constructor(
    public code: string,
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export type LeadRequestKind = "free_test" | "quote";

export interface LeadRequestInput {
  segment: string;
  city: string;
  decisionRole: string;
  quantity: number;
  offer: string;
  contactName: string;
  contactEmail: string;
  contactWhatsapp: string;
  useFreeTest?: boolean;
}

export interface StoredLeadRequest extends LeadRequestInput {
  id: string;
  kind: LeadRequestKind;
  status: string;
  organizationId: string | null;
  userId: string | null;
  createdAt: string;
}

export interface LeadRequestEligibility {
  isPaidSubscriber: boolean;
  freeTestAvailable: boolean;
  freeTestUsed: boolean;
  freeTestQuantity: number;
}

interface Options {
  databaseUrl?: string;
  databaseSsl?: boolean;
}

export class LeadRequestService {
  private pool?: pg.Pool;
  private readonly memory = new Map<string, StoredLeadRequest>();
  public readonly storage: "postgres" | "memory";

  constructor(options: Options = {}) {
    this.storage = options.databaseUrl ? "postgres" : "memory";
    if (options.databaseUrl) {
      this.pool = new pg.Pool({
        connectionString: options.databaseUrl,
        ssl: options.databaseSsl ? { rejectUnauthorized: false } : undefined,
      });
    }
  }

  async initialize() {
    if (!this.pool) return;
    await this.pool.query(
      `create table if not exists modo_lead_requests (
        id uuid primary key,
        organization_id text,
        user_id text,
        kind text not null check (kind in ('free_test', 'quote')),
        status text not null default 'new',
        segment text not null,
        city text not null,
        decision_role text not null,
        quantity integer not null,
        offer text not null,
        contact_name text not null,
        contact_email text not null,
        contact_whatsapp text not null,
        created_at timestamptz not null default now()
      )`,
    );
    // Trava dura: no máximo 1 geração de teste grátis por conta.
    await this.pool.query(
      `create unique index if not exists idx_modo_lead_requests_free_test_once
         on modo_lead_requests (organization_id)
         where kind = 'free_test' and organization_id is not null`,
    );
    await this.pool.query(
      `create index if not exists idx_modo_lead_requests_created
         on modo_lead_requests (created_at desc)`,
    );
  }

  async close() {
    await this.pool?.end();
  }

  async eligibility(
    organizationId: string | null,
    isPaidSubscriber: boolean,
  ): Promise<LeadRequestEligibility> {
    const freeTestUsed = organizationId
      ? await this.hasUsedFreeTest(organizationId)
      : false;
    return {
      isPaidSubscriber,
      freeTestUsed,
      freeTestAvailable: Boolean(organizationId && isPaidSubscriber && !freeTestUsed),
      freeTestQuantity: FREE_TEST_LEAD_QUANTITY,
    };
  }

  async create(input: {
    request: LeadRequestInput;
    organizationId?: string | null;
    userId?: string | null;
    isPaidSubscriber?: boolean;
  }): Promise<StoredLeadRequest> {
    const { request } = input;
    const organizationId = input.organizationId ?? null;
    let kind: LeadRequestKind = "quote";

    if (request.useFreeTest) {
      if (!organizationId || !input.isPaidSubscriber) {
        throw new LeadRequestError(
          "FREE_TEST_NOT_ELIGIBLE",
          403,
          "A geração de teste gratuita é para assinantes com plano pago ativo. Você pode pedir sob consulta.",
        );
      }
      if (request.quantity !== FREE_TEST_LEAD_QUANTITY) {
        throw new LeadRequestError(
          "FREE_TEST_QUANTITY",
          400,
          `A geração de teste gratuita é de até ${FREE_TEST_LEAD_QUANTITY} leads. Para quantidades maiores, peça sob consulta.`,
        );
      }
      if (await this.hasUsedFreeTest(organizationId)) {
        throw new LeadRequestError(
          "FREE_TEST_ALREADY_USED",
          409,
          "Sua geração de teste gratuita já foi usada. Os próximos pedidos são sob consulta.",
        );
      }
      kind = "free_test";
    }

    const stored: StoredLeadRequest = {
      ...request,
      useFreeTest: kind === "free_test",
      id: randomUUID(),
      kind,
      status: "new",
      organizationId,
      userId: input.userId ?? null,
      createdAt: new Date().toISOString(),
    };

    if (!this.pool) {
      this.memory.set(stored.id, stored);
      return stored;
    }

    try {
      const result = await this.pool.query(
        `insert into modo_lead_requests
           (id, organization_id, user_id, kind, status, segment, city,
            decision_role, quantity, offer, contact_name, contact_email,
            contact_whatsapp)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         returning created_at`,
        [
          stored.id,
          stored.organizationId,
          stored.userId,
          stored.kind,
          stored.status,
          stored.segment,
          stored.city,
          stored.decisionRole,
          stored.quantity,
          stored.offer,
          stored.contactName,
          stored.contactEmail,
          stored.contactWhatsapp,
        ],
      );
      stored.createdAt = new Date(result.rows[0].created_at).toISOString();
      return stored;
    } catch (error) {
      // Corrida entre dois pedidos grátis simultâneos: o índice único decide.
      if (
        kind === "free_test" &&
        error instanceof Error &&
        "code" in error &&
        (error as { code?: string }).code === "23505"
      ) {
        throw new LeadRequestError(
          "FREE_TEST_ALREADY_USED",
          409,
          "Sua geração de teste gratuita já foi usada. Os próximos pedidos são sob consulta.",
        );
      }
      throw error;
    }
  }

  private async hasUsedFreeTest(organizationId: string): Promise<boolean> {
    if (!this.pool) {
      return [...this.memory.values()].some(
        (item) => item.organizationId === organizationId && item.kind === "free_test",
      );
    }
    const result = await this.pool.query(
      `select 1 from modo_lead_requests
        where organization_id = $1 and kind = 'free_test' limit 1`,
      [organizationId],
    );
    return result.rowCount !== null && result.rowCount > 0;
  }
}
