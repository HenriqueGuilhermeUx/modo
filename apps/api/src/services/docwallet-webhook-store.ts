/**
 * Dedupe persistente do webhook DocWallet no Modo (rodada 3).
 * Tabela docwallet_webhook_events (SQL_DOCWALLET_WEBHOOK_EVENTS.sql na raiz
 * do repo, NAO aplicado): insert com unique(event_id); conflito = replay.
 * So e instanciado com a flag ligada (rota webhook); flag off = 503 antes.
 */
import pg from "pg";
import type { DocWalletWebhookStore } from "./docwallet-hidden.js";

const { Pool: PgPool } = pg;

export function createDocWalletWebhookStore(options: {
  databaseUrl?: string; databaseSsl?: boolean;
} = {}): DocWalletWebhookStore {
  const connectionString = options.databaseUrl ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL nao configurado p/ dedupe DocWallet.");
  const pool = new PgPool({
    connectionString,
    ssl: options.databaseSsl ? { rejectUnauthorized: false } : undefined,
    max: 2,
  });
  return {
    claim: async (eventId) => {
      try {
        const r = await pool.query(
          `insert into docwallet_webhook_events (event_id, event_type)
           values ($1, 'signature.completed') on conflict (event_id) do nothing`,
          [eventId]);
        return (r.rowCount ?? 0) > 0;
      } finally { await pool.end().catch(() => {}); }
    },
    release: async (eventId) => {
      const p = new PgPool({ connectionString,
        ssl: options.databaseSsl ? { rejectUnauthorized: false } : undefined, max: 1 });
      try { await p.query("delete from docwallet_webhook_events where event_id = $1", [eventId]); }
      finally { await p.end().catch(() => {}); }
    },
  };
}
