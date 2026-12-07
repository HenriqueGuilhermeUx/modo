import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Pool as PgPool } from "pg";
import {
  MUSE_CONNECTOR_OPERATION_SCOPES,
  type MuseConnectorApiKey,
  type MuseConnectorAuditEntry,
  type MuseConnectorOperation,
  type MuseConnectorScope,
} from "@modo/contracts/muse-connector";

/**
 * Conector Modo ↔ Muse — chaves de API por organização.
 *
 * Esqueleto v1 (leitura primeiro). Segue o padrão do AuthService:
 * - a chave em texto claro só existe no retorno de createApiKey();
 * - guardado, só o hash SHA-256 + prefixo de identificação;
 * - comparação por timingSafeEqual;
 * - Postgres quando há DATABASE_URL, memória (dev/teste) quando não há.
 *
 * Sem DATABASE_URL em produção, as chaves se perdem a cada restart —
 * igual às sessões em memória. Não usar em produção sem banco.
 */

export class MuseConnectorError extends Error {
  readonly code: string;
  readonly statusCode: number;
  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

const KEY_PREFIX = "modo_muse_";

function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

function safeEqual(received: string, expected: string): boolean {
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

type ApiKeyRow = {
  id: string;
  organization_id: string;
  name: string;
  key_hash: string;
  key_prefix: string;
  key_last4: string | null;
  scopes: string[];
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
};

type StoredKey = MuseConnectorApiKey & { keyHash: string };

function mapKey(row: ApiKeyRow): StoredKey {
  return {
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    keyPrefix: row.key_prefix,
    // Chaves criadas antes do key_last4 ficam com "" até serem recriadas.
    keyLast4: row.key_last4 ?? "",
    scopes: row.scopes as MuseConnectorScope[],
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
    revokedAt: row.revoked_at?.toISOString() ?? null,
    keyHash: row.key_hash,
  };
}

function publicKey(key: StoredKey): MuseConnectorApiKey {
  const { keyHash: _keyHash, ...rest } = key;
  return rest;
}

export interface MuseConnectorServiceOptions {
  databaseUrl?: string;
  databaseSsl?: boolean;
}

export class MuseConnectorService {
  private readonly pool?: PgPool;
  private readonly keys = new Map<string, StoredKey>();
  private readonly audit: MuseConnectorAuditEntry[] = [];

  constructor(options: MuseConnectorServiceOptions = {}) {
    if (options.databaseUrl) {
      this.pool = new PgPool({
        connectionString: options.databaseUrl,
        ssl: options.databaseSsl ? { rejectUnauthorized: false } : undefined,
        max: 4,
      });
    }
  }

  async initialize(): Promise<void> {
    if (!this.pool) return;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS modo_muse_api_keys (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL REFERENCES modo_organizations(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        key_prefix TEXT NOT NULL,
        scopes TEXT[] NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_used_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ,
        revoked_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS modo_muse_api_keys_org_idx
        ON modo_muse_api_keys(organization_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS modo_muse_api_keys_hash_idx
        ON modo_muse_api_keys(key_hash);
      -- Coluna nova (chaves anteriores ficam com "" até serem recriadas).
      ALTER TABLE modo_muse_api_keys
        ADD COLUMN IF NOT EXISTS key_last4 TEXT NOT NULL DEFAULT '';

      CREATE TABLE IF NOT EXISTS modo_muse_audit_log (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        key_id TEXT,
        operation TEXT NOT NULL,
        brand_id TEXT,
        status TEXT NOT NULL,
        detail TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS modo_muse_audit_log_org_idx
        ON modo_muse_audit_log(organization_id, created_at DESC);
    `);
  }

  async close(): Promise<void> {
    await this.pool?.end();
  }

  get storage(): "memory" | "postgres" {
    return this.pool ? "postgres" : "memory";
  }

  /** Cria uma chave. O valor em texto claro é devolvido UMA vez — guardar fora daqui. */
  async createApiKey(
    organizationId: string,
    name: string,
    scopes: MuseConnectorScope[],
  ): Promise<MuseConnectorApiKey & { apiKey: string }> {
    const apiKey = `${KEY_PREFIX}${randomBytes(32).toString("hex")}`;
    const key: StoredKey = {
      id: randomUUID(),
      organizationId,
      name,
      keyPrefix: apiKey.slice(0, 18),
      keyLast4: apiKey.slice(-4),
      scopes,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      revokedAt: null,
      keyHash: hashKey(apiKey),
    };
    if (this.pool) {
      await this.pool.query(
        `INSERT INTO modo_muse_api_keys(id, organization_id, name, key_hash, key_prefix, key_last4, scopes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [key.id, organizationId, name, key.keyHash, key.keyPrefix, key.keyLast4, scopes],
      );
    } else {
      this.keys.set(key.id, key);
    }
    return { ...publicKey(key), apiKey };
  }

  async listApiKeys(organizationId: string): Promise<MuseConnectorApiKey[]> {
    if (this.pool) {
      const result = await this.pool.query<ApiKeyRow>(
        `SELECT * FROM modo_muse_api_keys WHERE organization_id=$1 ORDER BY created_at DESC`,
        [organizationId],
      );
      return result.rows.map((row) => publicKey(mapKey(row)));
    }
    return [...this.keys.values()]
      .filter((key) => key.organizationId === organizationId)
      .map(publicKey);
  }

  async revokeApiKey(organizationId: string, keyId: string): Promise<MuseConnectorApiKey> {
    if (this.pool) {
      const result = await this.pool.query<ApiKeyRow>(
        `UPDATE modo_muse_api_keys SET revoked_at=NOW()
         WHERE id=$1 AND organization_id=$2 AND revoked_at IS NULL
         RETURNING *`,
        [keyId, organizationId],
      );
      if (!result.rowCount) {
        throw new MuseConnectorError(
          "MUSE_KEY_NOT_FOUND",
          404,
          "Chave não encontrada ou já revogada.",
        );
      }
      return publicKey(mapKey(result.rows[0]));
    }
    const key = this.keys.get(keyId);
    if (!key || key.organizationId !== organizationId || key.revokedAt) {
      throw new MuseConnectorError(
        "MUSE_KEY_NOT_FOUND",
        404,
        "Chave não encontrada ou já revogada.",
      );
    }
    key.revokedAt = new Date().toISOString();
    return publicKey(key);
  }

  /**
   * Verifica uma chave e o escopo exigido pela operação.
   * Retorna null quando a chave não existe, está revogada ou sem escopo.
   */
  async verifyApiKey(
    apiKey: string,
    operation: MuseConnectorOperation,
  ): Promise<{ organizationId: string; keyId: string; scopes: MuseConnectorScope[] } | null> {
    const requiredScope = MUSE_CONNECTOR_OPERATION_SCOPES[operation];
    const candidate = await this.findByHash(hashKey(apiKey));
    if (!candidate || candidate.revokedAt) return null;
    if (!safeEqual(candidate.keyHash, hashKey(apiKey))) return null;
    if (!candidate.scopes.includes(requiredScope)) return null;
    await this.touchLastUsed(candidate);
    return {
      organizationId: candidate.organizationId,
      keyId: candidate.id,
      scopes: candidate.scopes,
    };
  }

  /**
   * Identifica a chave sem validar escopo ou revogação — só para a
   * auditoria registrar negações com a organização real em vez de
   * "unknown". Nunca devolve a chave em texto claro nem o hash.
   */
  async findKeyContext(apiKey: string): Promise<{ organizationId: string; keyId: string } | null> {
    const candidate = await this.findByHash(hashKey(apiKey));
    return candidate ? { organizationId: candidate.organizationId, keyId: candidate.id } : null;
  }

  private async findByHash(keyHash: string): Promise<StoredKey | null> {
    if (this.pool) {
      const result = await this.pool.query<ApiKeyRow>(
        `SELECT * FROM modo_muse_api_keys WHERE key_hash=$1 LIMIT 1`,
        [keyHash],
      );
      return result.rowCount ? mapKey(result.rows[0]) : null;
    }
    return [...this.keys.values()].find((key) => safeEqual(key.keyHash, keyHash)) ?? null;
  }

  private async touchLastUsed(key: StoredKey): Promise<void> {
    if (this.pool) {
      await this.pool.query(
        `UPDATE modo_muse_api_keys SET last_used_at=NOW() WHERE id=$1`,
        [key.id],
      );
      return;
    }
    key.lastUsedAt = new Date().toISOString();
  }

  /** Auditoria: nunca guarda chave, token ou segredo — só operação e resultado. */
  async auditLog(entry: {
    organizationId: string;
    keyId: string | null;
    operation: string;
    brandId: string | null;
    status: "ok" | "denied" | "error";
    detail?: string | null;
  }): Promise<MuseConnectorAuditEntry> {
    const record: MuseConnectorAuditEntry = {
      id: randomUUID(),
      organizationId: entry.organizationId,
      keyId: entry.keyId,
      operation: entry.operation,
      brandId: entry.brandId,
      status: entry.status,
      detail: entry.detail?.slice(0, 500) ?? null,
      createdAt: new Date().toISOString(),
    };
    if (this.pool) {
      await this.pool.query(
        `INSERT INTO modo_muse_audit_log(id, organization_id, key_id, operation, brand_id, status, detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          record.id,
          record.organizationId,
          record.keyId,
          record.operation,
          record.brandId,
          record.status,
          record.detail,
        ],
      );
    } else {
      this.audit.push(record);
    }
    return record;
  }

  async listAuditLog(organizationId: string, limit = 50): Promise<MuseConnectorAuditEntry[]> {
    if (this.pool) {
      const result = await this.pool.query<{
        id: string;
        organization_id: string;
        key_id: string | null;
        operation: string;
        brand_id: string | null;
        status: string;
        detail: string | null;
        created_at: Date;
      }>(
        `SELECT * FROM modo_muse_audit_log WHERE organization_id=$1 ORDER BY created_at DESC LIMIT $2`,
        [organizationId, limit],
      );
      return result.rows.map((row) => ({
        id: row.id,
        organizationId: row.organization_id,
        keyId: row.key_id,
        operation: row.operation,
        brandId: row.brand_id,
        status: row.status as "ok" | "denied" | "error",
        detail: row.detail,
        createdAt: row.created_at.toISOString(),
      }));
    }
    return this.audit
      .filter((entry) => entry.organizationId === organizationId)
      .slice(-limit)
      .reverse();
  }
}
