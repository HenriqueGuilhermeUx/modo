import { CreativeFeedbackSchema } from "@modo/contracts/creative-intelligence";
import { type MuseConnectorOperation } from "@modo/contracts/muse-connector";
import { PerformanceSignalCreateSchema } from "@modo/contracts/signal";
import { z } from "zod";
import { AuthError, type AuthService } from "./auth-service.js";
import { ContentService } from "./content-service.js";
import { CreativeIntelligenceService } from "./creative-intelligence-service.js";
import { MuseConnectorError, MuseConnectorService } from "./muse-connector-service.js";
import { SignalService } from "./signal-service.js";

/**
 * Operações do conector Modo ↔ Muse — lógica compartilhada entre o REST
 * (apps/api/src/routes/muse-connector-routes.ts) e o servidor MCP
 * (apps/api/src/mcp/muse-connector-mcp-server.ts).
 *
 * Uma única implementação por operação: autenticação por chave do conector
 * (modo_muse_ + hash SHA-256), verificação de escopo, verificação de que a
 * marca pertence à organização da chave, chamada ao serviço de negócio e
 * registro de auditoria. Nenhuma operação publica, agenda ou cria conteúdo:
 * a única escrita é sinal/feedback de performance.
 *
 * Ordem preservada do REST v1:
 * 1. validação da entrada (ZodError);
 * 2. verificação da chave (falha → auditoria "denied" + 401);
 * 3. verificação da marca (404 quando não pertence à organização);
 * 4. chamada ao serviço de negócio e auditoria "ok".
 * Chave ausente lança MUSE_KEY_REQUIRED (401) sem auditoria, como no REST.
 */

const BrandIdInputSchema = z.object({ brandId: z.string().uuid() });
const FeedbackInputSchema = z.object({
  brandId: z.string().uuid(),
  feedback: CreativeFeedbackSchema,
});

/** Esquema de entrada (Zod) de cada operação — fonte única para REST e MCP. */
export const MUSE_CONNECTOR_OPERATION_INPUT_SCHEMAS: Record<MuseConnectorOperation, z.ZodType> = {
  getBrandProfile: BrandIdInputSchema,
  getWeeklyPlan: BrandIdInputSchema,
  listApprovedContent: BrandIdInputSchema,
  getPublicationAnalytics: BrandIdInputSchema,
  submitSignal: PerformanceSignalCreateSchema,
  submitFeedback: FeedbackInputSchema,
};

export interface MuseConnectorOperationsOptions {
  auth: AuthService;
  databaseUrl?: string;
  databaseSsl?: boolean;
  /** Serviços injetados (testes). Sem eles, são criados a partir das opções. */
  connector?: MuseConnectorService;
  creative?: CreativeIntelligenceService;
  content?: ContentService;
  signal?: SignalService;
}

export class MuseConnectorOperations {
  private readonly auth: AuthService;
  private readonly connectorService: MuseConnectorService;
  private readonly creativeService: CreativeIntelligenceService;
  private readonly contentService: ContentService;
  private readonly signalService: SignalService;

  constructor(options: MuseConnectorOperationsOptions) {
    this.auth = options.auth;
    const db = { databaseUrl: options.databaseUrl, databaseSsl: options.databaseSsl };
    this.connectorService = options.connector ?? new MuseConnectorService(db);
    this.creativeService = options.creative ?? new CreativeIntelligenceService(db);
    this.contentService = options.content ?? new ContentService(db);
    this.signalService = options.signal ?? new SignalService(db);
  }

  async initialize(): Promise<void> {
    await this.connectorService.initialize();
    await this.creativeService.initialize();
    await this.contentService.initialize();
    await this.signalService.initialize();
  }

  async close(): Promise<void> {
    await Promise.all([
      this.connectorService.close(),
      this.creativeService.close(),
      this.contentService.close(),
      this.signalService.close(),
    ]);
  }

  get storage(): "memory" | "postgres" {
    return this.connectorService.storage;
  }

  /** O serviço de chaves/auditoria — as rotas REST de gestão usam esta instância. */
  get connector(): MuseConnectorService {
    return this.connectorService;
  }

  /** Executa uma operação do conector. Retorna o mesmo payload do REST. */
  async execute(
    operation: MuseConnectorOperation,
    apiKey: string | null | undefined,
    rawInput: unknown,
  ): Promise<unknown> {
    const input = MUSE_CONNECTOR_OPERATION_INPUT_SCHEMAS[operation].parse(rawInput);
    const verified = await this.requireKey(apiKey ?? "", operation, brandIdOf(input));
    // Falha após a verificação da chave (marca inexistente, conteúdo de
    // outra marca, erro interno) gera uma entrada de auditoria "error" —
    // exatamente uma por chamada, como no REST v1.
    try {
      return await this.run(operation, verified, input);
    } catch (error) {
      await this.connectorService.auditLog({
        organizationId: verified.organizationId,
        keyId: verified.keyId,
        operation,
        brandId: brandIdOf(input),
        status: "error",
        detail: error instanceof Error ? error.message : null,
      });
      throw error;
    }
  }

  private async run(
    operation: MuseConnectorOperation,
    verified: { organizationId: string; keyId: string },
    input: unknown,
  ): Promise<unknown> {
    switch (operation) {
      case "getBrandProfile": {
        const { brandId } = input as { brandId: string };
        await this.requireBrand(verified.organizationId, brandId);
        const profile = await this.creativeService.getProfile(verified.organizationId, brandId);
        await this.auditOk(verified, operation, brandId);
        return { profile };
      }
      case "getWeeklyPlan": {
        const { brandId } = input as { brandId: string };
        await this.requireBrand(verified.organizationId, brandId);
        const recommendations = await this.creativeService.listRecommendations(
          verified.organizationId,
          brandId,
        );
        await this.auditOk(verified, operation, brandId);
        return { brandId, recommendations };
      }
      case "listApprovedContent": {
        const { brandId } = input as { brandId: string };
        await this.requireBrand(verified.organizationId, brandId);
        const all = await this.contentService.list(verified.organizationId);
        const approved = all.filter(
          (item) => item.brandId === brandId && item.status === "approved",
        );
        await this.auditOk(verified, operation, brandId);
        return { brandId, approved };
      }
      case "getPublicationAnalytics": {
        const { brandId } = input as { brandId: string };
        await this.requireBrand(verified.organizationId, brandId);
        const summary = await this.signalService.summary(verified.organizationId, brandId);
        await this.auditOk(verified, operation, brandId);
        return { analytics: summary };
      }
      case "submitSignal": {
        const signalInput = input as z.infer<typeof PerformanceSignalCreateSchema>;
        const item = await this.contentService.getForOrganization(
          signalInput.contentRequestId,
          verified.organizationId,
        );
        if (item.brandId !== signalInput.brandId) {
          throw new MuseConnectorError(
            "MUSE_SIGNAL_BRAND_MISMATCH",
            400,
            "O conteúdo não pertence à marca informada.",
          );
        }
        const recorded = await this.signalService.record(verified.organizationId, signalInput);
        await this.auditOk(verified, operation, signalInput.brandId);
        return recorded;
      }
      case "submitFeedback": {
        const { brandId, feedback } = input as {
          brandId: string;
          feedback: z.infer<typeof CreativeFeedbackSchema>;
        };
        await this.requireBrand(verified.organizationId, brandId);
        const recorded = await this.creativeService.recordFeedback(
          verified.organizationId,
          brandId,
          feedback,
        );
        await this.auditOk(verified, operation, brandId);
        return recorded;
      }
    }
  }

  private async requireKey(
    apiKey: string,
    operation: MuseConnectorOperation,
    brandId: string | null,
  ) {
    if (!apiKey.trim()) {
      throw new MuseConnectorError(
        "MUSE_KEY_REQUIRED",
        401,
        "Informe a chave do conector no header x-modo-muse-key.",
      );
    }
    const verified = await this.connectorService.verifyApiKey(apiKey, operation);
    if (!verified) {
      // Chave existente (revogada ou sem o escopo) audita com a
      // organização real; só chave desconhecida fica "unknown".
      const identified = await this.connectorService.findKeyContext(apiKey);
      await this.connectorService.auditLog({
        organizationId: identified?.organizationId ?? "unknown",
        keyId: identified?.keyId ?? null,
        operation,
        brandId,
        status: "denied",
        detail: "Chave inválida, revogada ou sem o escopo da operação.",
      });
      throw new MuseConnectorError(
        "MUSE_KEY_UNAUTHORIZED",
        401,
        "Chave inválida, revogada ou sem o escopo desta operação.",
      );
    }
    return verified;
  }

  private async requireBrand(organizationId: string, brandId: string) {
    const brands = await this.auth.listBrands(organizationId);
    const brand = brands.find((item) => item.id === brandId);
    if (!brand) {
      throw new AuthError("BRAND_NOT_FOUND", 404, "Marca não encontrada nesta organização.");
    }
    return brand;
  }

  private async auditOk(
    verified: { organizationId: string; keyId: string },
    operation: MuseConnectorOperation,
    brandId: string,
  ): Promise<void> {
    await this.connectorService.auditLog({
      organizationId: verified.organizationId,
      keyId: verified.keyId,
      operation,
      brandId,
      status: "ok",
    });
  }
}

function brandIdOf(input: unknown): string | null {
  if (typeof input === "object" && input !== null && "brandId" in input) {
    const brandId = (input as { brandId: unknown }).brandId;
    return typeof brandId === "string" ? brandId : null;
  }
  return null;
}
