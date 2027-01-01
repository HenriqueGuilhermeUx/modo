import { createHash, randomUUID } from "node:crypto";
import pg, { type Pool } from "pg";

const { Pool: PgPool } = pg;

// Funil sell-now da Modo: scan -> cadastro/trial -> 1a peca -> download -> Pix.
// Sem dado pessoal: metadata so aceita valores curtos e nao-pessoais
// (plano, provedor, workspace). Nunca gravar email, nome, site ou documento.
// Leitura: GET /api/v1/admin/funnel (autenticado como admin da plataforma).
export const funnelEventNames = [
  "scan_completed",
  "signup",
  "trial_started",
  "first_piece",
  "piece_downloaded",
  "checkout_started",
  "pix_paid",
] as const;

export type FunnelEventName = (typeof funnelEventNames)[number];

type FunnelEvent = {
  id: string;
  name: FunnelEventName;
  organizationId: string | null;
  dedupeKey: string | null;
  metadata: Record<string, string | number | boolean | null>;
  createdAt: string;
};

interface FunnelServiceOptions {
  databaseUrl?: string;
  databaseSsl?: boolean;
}

function sanitizeMetadata(
  metadata?: Record<string, string | number | boolean | null>,
): Record<string, string | number | boolean | null> {
  const allowed = new Set(["plan", "provider", "workspace", "contentType", "source"]);
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(metadata ?? {})) {
    if (!allowed.has(key)) continue;
    out[key] = typeof value === "string" ? value.slice(0, 60) : value;
  }
  return out;
}

export function funnelDedupeHash(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export class FunnelService {
  private readonly pool?: Pool;
  private readonly memory: FunnelEvent[] = [];

  constructor(options: FunnelServiceOptions = {}) {
    if (options.databaseUrl) {
      this.pool = new PgPool({
        connectionString: options.databaseUrl,
        ssl: options.databaseSsl ? { rejectUnauthorized: false } : undefined,
        max: 3,
      });
    }
  }

  get storage(): "memory" | "postgres" {
    return this.pool ? "postgres" : "memory";
  }

  async initialize() {
    if (!this.pool) return;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS modo_funnel_events (
        id TEXT PRIMARY KEY,
        event_name TEXT NOT NULL,
        organization_id TEXT,
        dedupe_key TEXT,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS modo_funnel_events_name_idx
        ON modo_funnel_events(event_name, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS modo_funnel_events_dedupe_idx
        ON modo_funnel_events(event_name, dedupe_key)
        WHERE dedupe_key IS NOT NULL;
    `);
  }

  async close() {
    await this.pool?.end();
  }

  // Nunca lanca para o chamador de negocio: medicao nao pode quebrar
  // cadastro, checkout ou webhook. Falha vira log do chamador via retorno.
  async record(input: {
    name: FunnelEventName;
    organizationId?: string | null;
    dedupeKey?: string | null;
    metadata?: Record<string, string | number | boolean | null>;
  }): Promise<boolean> {
    const event: FunnelEvent = {
      id: randomUUID(),
      name: input.name,
      organizationId: input.organizationId ?? null,
      dedupeKey: input.dedupeKey ?? null,
      metadata: sanitizeMetadata(input.metadata),
      createdAt: new Date().toISOString(),
    };
    try {
      if (this.pool) {
        await this.pool.query(
          `INSERT INTO modo_funnel_events(id, event_name, organization_id, dedupe_key, metadata)
           VALUES($1,$2,$3,$4,$5::jsonb)
           ON CONFLICT (event_name, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
          [
            event.id,
            event.name,
            event.organizationId,
            event.dedupeKey,
            JSON.stringify(event.metadata),
          ],
        );
      } else {
        if (
          event.dedupeKey &&
          this.memory.some((e) => e.name === event.name && e.dedupeKey === event.dedupeKey)
        ) {
          return true;
        }
        this.memory.unshift(event);
      }
      return true;
    } catch {
      return false;
    }
  }

  async summary(days = 30) {
    const windowDays = Math.min(Math.max(Math.trunc(days) || 30, 1), 365);
    const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
    let rows: Array<{ name: FunnelEventName; week: string; count: number }> = [];
    if (this.pool) {
      const result = await this.pool.query<{ event_name: FunnelEventName; week: Date; count: string }>(
        `SELECT event_name,
                date_trunc('week', created_at) AS week,
                COUNT(*)::text AS count
           FROM modo_funnel_events
          WHERE created_at >= $1
          GROUP BY event_name, week
          ORDER BY week ASC`,
        [since],
      );
      rows = result.rows.map((r) => ({
        name: r.event_name,
        week: new Date(r.week).toISOString().slice(0, 10),
        count: Number(r.count),
      }));
    } else {
      const byKey = new Map<string, number>();
      for (const e of this.memory) {
        if (new Date(e.createdAt) < since) continue;
        const d = new Date(e.createdAt);
        const monday = new Date(d);
        monday.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
        const week = monday.toISOString().slice(0, 10);
        const key = `${e.name}|${week}`;
        byKey.set(key, (byKey.get(key) ?? 0) + 1);
      }
      rows = [...byKey.entries()].map(([key, count]) => {
        const [name, week] = key.split("|");
        return { name: name as FunnelEventName, week, count };
      });
    }
    const totals = Object.fromEntries(funnelEventNames.map((n) => [n, 0])) as Record<
      FunnelEventName,
      number
    >;
    for (const row of rows) totals[row.name] = (totals[row.name] ?? 0) + row.count;
    const conversion = (from: FunnelEventName, to: FunnelEventName) =>
      totals[from] > 0 ? Math.round((totals[to] / totals[from]) * 1000) / 10 : null;
    return {
      windowDays,
      storage: this.storage,
      totals,
      weekly: rows,
      conversionPct: {
        scanToSignup: conversion("scan_completed", "signup"),
        signupToFirstPiece: conversion("signup", "first_piece"),
        firstPieceToDownload: conversion("first_piece", "piece_downloaded"),
        checkoutToPixPaid: conversion("checkout_started", "pix_paid"),
      },
    };
  }
}
