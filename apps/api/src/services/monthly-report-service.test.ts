import { describe, expect, it } from "vitest";
import {
  aggregateMonthlyReport,
  currentPeriod,
  MONTHLY_REPORT_SCHEMA_SQL,
  MonthlyReportService,
  monthRange,
} from "./monthly-report-service.js";

describe("monthRange / currentPeriod", () => {
  it("cobre o mês inteiro em UTC", () => {
    const { start, end } = monthRange("2026-12");
    expect(start.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(end.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("rejeita período fora do formato YYYY-MM", () => {
    expect(() => monthRange("2026-13")).toThrow("Período inválido");
    expect(() => monthRange("12/2026")).toThrow("Período inválido");
    expect(() => monthRange("2026-2")).toThrow("Período inválido");
  });

  it("formata o período corrente como YYYY-MM", () => {
    expect(currentPeriod(new Date("2026-12-07T14:00:00Z"))).toBe("2026-12");
  });
});

describe("aggregateMonthlyReport", () => {
  const base = {
    period: "2026-12",
    source: "postgres",
    metrics: { views: null, interactions: null, profileVisits: null },
  };

  it("conta criadas no mês, aprovadas por approved_at e créditos", () => {
    const result = aggregateMonthlyReport({
      ...base,
      pieces: [
        {
          channel: "Instagram",
          contentType: "static_post",
          status: "approved",
          creditsCharged: 2,
          createdAt: "2026-12-03T10:00:00.000Z",
          approvedAt: "2026-12-04T10:00:00.000Z",
        },
        {
          channel: "Instagram",
          contentType: "carousel",
          status: "ready",
          creditsCharged: 3,
          createdAt: "2026-12-10T10:00:00.000Z",
          approvedAt: null,
        },
        {
          // Criada em novembro, aprovada em dezembro: conta só na aprovação.
          channel: "Facebook",
          contentType: "static_post",
          status: "approved",
          creditsCharged: 2,
          createdAt: "2026-11-28T10:00:00.000Z",
          approvedAt: "2026-12-02T10:00:00.000Z",
        },
        {
          // Fora do mês: não conta em nada.
          channel: "Instagram",
          contentType: "static_post",
          status: "approved",
          creditsCharged: 2,
          createdAt: "2026-11-05T10:00:00.000Z",
          approvedAt: "2026-11-06T10:00:00.000Z",
        },
      ],
      publications: [
        { provider: "instagram", publishedAt: "2026-12-05T10:00:00.000Z" },
        { provider: "instagram", publishedAt: null },
      ],
      supportRequests: [
        { status: "completed", createdAt: "2026-12-08T10:00:00.000Z" },
        { status: "requested", createdAt: "2026-12-20T10:00:00.000Z" },
      ],
    });
    expect(result.piecesCreated).toBe(2);
    expect(result.piecesApproved).toBe(2);
    expect(result.piecesPublished).toBe(1);
    expect(result.creditsConsumed).toBe(5);
    expect(result.supportRequests).toBe(2);
    expect(result.byChannel).toEqual({ Instagram: 2 });
    expect(result.byContentType).toEqual({ static_post: 1, carousel: 1 });
    expect(result.supportRequestsByStatus).toEqual({ completed: 1, requested: 1 });
    expect(result.recommendation.join(" ")).toContain(
      "1 peça(s) aprovada(s) ainda não publicada(s)",
    );
  });

  it("recomenda revisar aprovações quando nada foi publicado", () => {
    const result = aggregateMonthlyReport({
      ...base,
      pieces: [],
      publications: [],
      supportRequests: [],
    });
    expect(result.piecesPublished).toBe(0);
    expect(result.recommendation[0]).toContain("Nenhuma peça foi publicada");
  });

  it("nunca inventa números sem fonte: mês vazio zera tudo", () => {
    const result = aggregateMonthlyReport({
      ...base,
      pieces: [],
      publications: [],
      supportRequests: [],
      metrics: { views: 0, interactions: 0, profileVisits: 0 },
    });
    expect(result).toMatchObject({
      piecesCreated: 0,
      piecesApproved: 0,
      piecesPublished: 0,
      creditsConsumed: 0,
      supportRequests: 0,
    });
  });
});

describe("MonthlyReportService (memória)", () => {
  it("gera um relatório vazio marcado como memory e o reutiliza", async () => {
    const service = new MonthlyReportService({});
    expect(service.storage).toBe("memory");
    const first = await service.getOrGenerate("brand-1", "org-1", "2026-12", "Marca Teste");
    expect(first.piecesCreated).toBe(0);
    expect(first.reportJson.source).toBe("memory");
    expect(first.brandName).toBe("Marca Teste");
    const second = await service.getOrGenerate("brand-1", "org-1", "2026-12", "Marca Teste");
    expect(second.id).toBe(first.id);
  });

  it("valida o período antes de gerar", async () => {
    const service = new MonthlyReportService({});
    await expect(service.generate("brand-1", "org-1", "2026-13")).rejects.toThrow(
      "Período inválido",
    );
  });
});

describe("MonthlyReportService (pool injetado)", () => {
  it("agrega do Postgres e faz upsert idempotente por (brand, period)", async () => {
    const queries: Array<{ text: string; values: unknown[] }> = [];
    const fakePool = {
      query: async (text: string, values: unknown[] = []) => {
        queries.push({ text, values });
        if (text.includes("FROM modo_brands")) return { rows: [{ name: "Clínica Teste" }] };
        if (text.includes("FROM modo_content_requests")) {
          return {
            rows: [
              {
                channel: "Instagram",
                content_type: "static_post",
                status: "approved",
                credits_charged: 2,
                created_at: new Date("2026-12-03T10:00:00.000Z"),
                approved_at: new Date("2026-12-04T10:00:00.000Z"),
              },
            ],
          };
        }
        if (text.includes("FROM modo_native_social_publications")) {
          return {
            rows: [{ provider: "instagram", published_at: new Date("2026-12-05T10:00:00.000Z") }],
          };
        }
        if (text.includes("FROM modo_human_support_requests")) return { rows: [] };
        if (text.includes("FROM modo_native_social_analytics")) return { rows: [] };
        if (text.includes("INSERT INTO modo_monthly_client_reports")) {
          return {
            rows: [
              {
                id: "report-1",
                brand_id: values[1],
                brand_name: null,
                organization_id: values[2],
                period: values[3],
                pieces_created: values[4],
                pieces_approved: values[5],
                pieces_published: values[6],
                credits_consumed: values[7],
                support_requests: values[8],
                report_json: JSON.parse(String(values[9])),
                pdf_url: null,
                emailed_at: null,
                created_at: new Date("2026-12-07T00:00:00.000Z"),
              },
            ],
          };
        }
        return { rows: [] };
      },
    };
    const service = new MonthlyReportService({ pool: fakePool });
    expect(service.storage).toBe("postgres");
    const report = await service.generate("brand-1", "org-1", "2026-12");
    expect(report.piecesCreated).toBe(1);
    expect(report.piecesApproved).toBe(1);
    expect(report.piecesPublished).toBe(1);
    expect(report.creditsConsumed).toBe(2);
    expect(report.brandName).toBe("Clínica Teste");
    expect(report.reportJson.source).toBe("postgres");
    expect(queries.some((q) => q.text.includes("ON CONFLICT (brand_id, period)"))).toBe(true);
    // Segunda geração no mesmo mês reutiliza o upsert, sem duplicar.
    await service.generate("brand-1", "org-1", "2026-12");
    expect(
      queries.filter((q) => q.text.includes("INSERT INTO modo_monthly_client_reports")),
    ).toHaveLength(2);
  });

  it("tolera tabelas-fonte ausentes (42P01) somando zero", async () => {
    const missingTable = Object.assign(new Error("relation does not exist"), { code: "42P01" });
    const fakePool = {
      query: async (text: string) => {
        if (text.includes("FROM modo_brands")) return { rows: [] };
        if (text.includes("INSERT INTO modo_monthly_client_reports")) {
          return {
            rows: [
              {
                id: "report-2",
                brand_id: "brand-1",
                brand_name: null,
                organization_id: "org-1",
                period: "2026-12",
                pieces_created: 0,
                pieces_approved: 0,
                pieces_published: 0,
                credits_consumed: 0,
                support_requests: 0,
                report_json: { source: "postgres", recommendation: [] },
                pdf_url: null,
                emailed_at: null,
                created_at: new Date("2026-12-07T00:00:00.000Z"),
              },
            ],
          };
        }
        throw missingTable;
      },
    };
    const service = new MonthlyReportService({ pool: fakePool });
    const report = await service.generate("brand-1", "org-1", "2026-12");
    expect(report.piecesCreated).toBe(0);
    expect(report.reportJson.source).toBe("postgres");
  });

  it("devolve lista vazia de marcas do parceiro quando a tabela de vínculos não existe", async () => {
    const missingTable = Object.assign(new Error("relation does not exist"), { code: "42P01" });
    const fakePool = {
      query: async () => {
        throw missingTable;
      },
    };
    const service = new MonthlyReportService({ pool: fakePool });
    expect(await service.findPartnerByUserId("user-1")).toBeNull();
    expect(await service.listPartnerBrandIds("partner-1")).toEqual([]);
    expect(await service.getBrandPartner("brand-1")).toBeNull();
  });
});

describe("MONTHLY_REPORT_SCHEMA_SQL", () => {
  it("cria a tabela da especificação §4.5 com unique (brand_id, period)", () => {
    expect(MONTHLY_REPORT_SCHEMA_SQL).toContain(
      "CREATE TABLE IF NOT EXISTS modo_monthly_client_reports",
    );
    expect(MONTHLY_REPORT_SCHEMA_SQL).toContain("UNIQUE (brand_id, period)");
    expect(MONTHLY_REPORT_SCHEMA_SQL).toContain("pieces_created");
    expect(MONTHLY_REPORT_SCHEMA_SQL).toContain("report_json JSONB");
  });
});
