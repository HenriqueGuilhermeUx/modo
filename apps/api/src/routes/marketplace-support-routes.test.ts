import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { DemoDiagnosticProvider } from "../providers/demo-diagnostic-provider.js";
import { PartnerPayoutService } from "../services/partner-payout-service.js";
import { SupportRequestService } from "../services/support-request-service.js";

const REQUEST_BODY = {
  type: "strategy",
  context: "Preciso de revisão estratégica do calendário do mês.",
  desiredOutcome: "Calendário revisado e priorizado.",
  urgency: "alta",
};

describe("rotas do marketplace — transbordo e repasse", () => {
  let app: FastifyInstance;
  let supportRequests: SupportRequestService;
  let partnerPayouts: PartnerPayoutService;
  let adminToken: string;
  let clientToken: string;
  let clientOrgId: string;
  let brandId: string;

  async function register(name: string, email: string) {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        name,
        email,
        password: "Senha12345",
        organizationName: `Org ${name}`,
      },
    });
    expect(response.statusCode).toBe(201);
    const body = JSON.parse(response.body);
    return {
      token: body.token as string,
      userId: body.user.id as string,
      organizationId: body.organization.id as string,
    };
  }

  async function createBrand(token: string, name: string) {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/brands",
      headers: { authorization: `Bearer ${token}` },
      payload: { name, websiteUrl: "https://exemplo.com", niche: "outro" },
    });
    expect(response.statusCode).toBe(201);
    return JSON.parse(response.body).id as string;
  }

  async function createSupportRequest(token: string, brand: string) {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/brands/${brand}/support-requests`,
      headers: { authorization: `Bearer ${token}` },
      payload: REQUEST_BODY,
    });
    expect(response.statusCode).toBe(201);
    return JSON.parse(response.body);
  }

  beforeEach(async () => {
    vi.stubEnv("PLATFORM_ADMIN_EMAIL", "admin@modo.test");
    vi.stubEnv("PLATFORM_ADMIN_PASSWORD", "senha-admin-12345");
    supportRequests = new SupportRequestService();
    partnerPayouts = new PartnerPayoutService({ supportRequests });
    app = await createApp({
      provider: new DemoDiagnosticProvider(0),
      diagnosticProviderName: "demo",
      logger: false,
      allowedOrigins: ["http://localhost:5173"],
      supportRequests,
      partnerPayouts,
    });
    await app.ready();

    const login = await app.inject({
      method: "POST",
      url: "/api/v1/admin/login",
      payload: { email: "admin@modo.test", password: "senha-admin-12345" },
    });
    expect(login.statusCode).toBe(200);
    adminToken = JSON.parse(login.body).token as string;

    const client = await register("Cliente Piloto", "cliente@piloto.example.com");
    clientToken = client.token;
    clientOrgId = client.organizationId;
    brandId = await createBrand(clientToken, "Marca Piloto");
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it("registra as rotas do transbordo e do repasse no app", async () => {
    expect(app.hasRoute({ method: "POST", url: "/api/v1/brands/:brandId/support-requests" })).toBe(
      true,
    );
    expect(app.hasRoute({ method: "GET", url: "/api/v1/brands/:brandId/support-requests" })).toBe(
      true,
    );
    expect(app.hasRoute({ method: "POST", url: "/api/v1/support-requests/:id/confirm" })).toBe(
      true,
    );
    expect(app.hasRoute({ method: "POST", url: "/api/v1/support-requests/:id/decline" })).toBe(
      true,
    );
    expect(
      app.hasRoute({
        method: "POST",
        url: "/api/v1/admin/human-operations/support-requests/:id/assign",
      }),
    ).toBe(true);
    expect(
      app.hasRoute({
        method: "POST",
        url: "/api/v1/admin/human-operations/support-requests/:id/proposal",
      }),
    ).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/api/v1/partners/me/payouts" })).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/api/v1/admin/partners/:id/payouts" })).toBe(true);
    expect(app.hasRoute({ method: "POST", url: "/api/v1/admin/partners/:id/payouts" })).toBe(true);
    expect(
      app.hasRoute({
        method: "POST",
        url: "/api/v1/admin/partners/:id/payouts/:payoutId/pay",
      }),
    ).toBe(true);
  });

  it("cliente abre e lista pedidos da marca", async () => {
    const created = await createSupportRequest(clientToken, brandId);
    expect(created.status).toBe("requested");
    expect(created.urgency).toBe("priority");
    expect(created.brandId).toBe(brandId);

    const list = await app.inject({
      method: "GET",
      url: `/api/v1/brands/${brandId}/support-requests`,
      headers: { authorization: `Bearer ${clientToken}` },
    });
    expect(list.statusCode).toBe(200);
    expect(JSON.parse(list.body).requests).toHaveLength(1);

    const noToken = await app.inject({
      method: "GET",
      url: `/api/v1/brands/${brandId}/support-requests`,
    });
    expect(noToken.statusCode).toBe(401);

    const shortContext = await app.inject({
      method: "POST",
      url: `/api/v1/brands/${brandId}/support-requests`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: { ...REQUEST_BODY, context: "curto" },
    });
    expect(shortContext.statusCode).toBe(400);
  });

  it("leva o pedido de requested a completed com proposta e executor via HTTP", async () => {
    const created = await createSupportRequest(clientToken, brandId);

    const assigned = await app.inject({
      method: "POST",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}/assign`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { assignedApplicationId: randomUUID() },
    });
    expect(assigned.statusCode).toBe(200);
    expect(JSON.parse(assigned.body).status).toBe("triage");

    const proposed = await app.inject({
      method: "POST",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}/proposal`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { amountCents: 75000, notes: "Revisão + 2 peças." },
    });
    expect(proposed.statusCode).toBe(200);
    const proposalBody = JSON.parse(proposed.body);
    expect(proposalBody.status).toBe("proposal");
    expect(proposalBody.proposalAmountCents).toBe(75000);

    const inProgress = await app.inject({
      method: "PATCH",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { status: "in_progress" },
    });
    expect(inProgress.statusCode).toBe(200);

    const completed = await app.inject({
      method: "PATCH",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        status: "completed",
        completionSummary: "Calendário revisado, 2 peças entregues e aprovadas.",
      },
    });
    expect(completed.statusCode).toBe(200);
    expect(JSON.parse(completed.body).status).toBe("completed");

    const confirmed = await app.inject({
      method: "POST",
      url: `/api/v1/support-requests/${created.id}/confirm`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: {},
    });
    expect(confirmed.statusCode).toBe(200);
    expect(JSON.parse(confirmed.body).confirmedAt).not.toBeNull();

    const list = await app.inject({
      method: "GET",
      url: `/api/v1/brands/${brandId}/support-requests`,
      headers: { authorization: `Bearer ${clientToken}` },
    });
    const [listed] = JSON.parse(list.body).requests;
    expect(listed.status).toBe("completed");
    expect(listed.completionSummary).toContain("Calendário revisado");
  });

  it("rejeita transição inválida e proposta sem triagem via HTTP", async () => {
    const created = await createSupportRequest(clientToken, brandId);

    const invalid = await app.inject({
      method: "PATCH",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        status: "completed",
        completionSummary: "Resumo longo o suficiente para concluir.",
      },
    });
    expect(invalid.statusCode).toBe(409);
    expect(JSON.parse(invalid.body).code).toBe("INVALID_TRANSITION");

    const earlyProposal = await app.inject({
      method: "POST",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}/proposal`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { amountCents: 50000 },
    });
    expect(earlyProposal.statusCode).toBe(409);

    const noAmount = await app.inject({
      method: "POST",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}/assign`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { assignedApplicationId: randomUUID() },
    });
    expect(noAmount.statusCode).toBe(200);
    const proposalWithoutAmount = await app.inject({
      method: "POST",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}/proposal`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {},
    });
    expect(proposalWithoutAmount.statusCode).toBe(400);
  });

  it("recusa com motivo via HTTP e exige o motivo", async () => {
    const created = await createSupportRequest(clientToken, brandId);

    const noReason = await app.inject({
      method: "POST",
      url: `/api/v1/support-requests/${created.id}/decline`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: {},
    });
    expect(noReason.statusCode).toBe(400);

    const declined = await app.inject({
      method: "POST",
      url: `/api/v1/support-requests/${created.id}/decline`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: { reason: "O transbordo não cobre este tipo de pedido." },
    });
    expect(declined.statusCode).toBe(200);
    const body = JSON.parse(declined.body);
    expect(body.status).toBe("declined");
    expect(body.declinedReason).toContain("não cobre");
  });

  it("parceiro não vê pedido de marca sem vínculo", async () => {
    await createSupportRequest(clientToken, brandId);

    // Segunda marca pertence a outro cliente (outra organização).
    const otherClient = await register("Outro Cliente", "outro@cliente.example.com");
    const otherBrandId = await createBrand(otherClient.token, "Outra Marca");

    const partner = await register("Ana Parceira", "ana@parceira.example.com");
    const partnerRecord = await supportRequests.seedPartner({
      userId: partner.userId,
      organizationId: partner.organizationId,
      displayName: "Ana Parceira",
      companyName: "Agência Teste",
    });
    await supportRequests.seedLink({
      partnerId: partnerRecord.id,
      brandId,
      organizationId: clientOrgId,
    });

    // Com vínculo: vê o pedido da marca.
    const linked = await app.inject({
      method: "GET",
      url: `/api/v1/brands/${brandId}/support-requests`,
      headers: { authorization: `Bearer ${partner.token}` },
    });
    expect(linked.statusCode).toBe(200);
    expect(JSON.parse(linked.body).requests).toHaveLength(1);

    // Sem vínculo com a outra marca: não vê (404, sem vazar existência).
    const unlinked = await app.inject({
      method: "GET",
      url: `/api/v1/brands/${otherBrandId}/support-requests`,
      headers: { authorization: `Bearer ${partner.token}` },
    });
    expect(unlinked.statusCode).toBe(404);

    // Outro parceiro, sem vínculo nenhum: também não vê.
    const stranger = await register("Parceiro Estranho", "estranho@parceira.example.com");
    const strangerList = await app.inject({
      method: "GET",
      url: `/api/v1/brands/${brandId}/support-requests`,
      headers: { authorization: `Bearer ${stranger.token}` },
    });
    expect(strangerList.statusCode).toBe(404);
  });

  it("repasse via HTTP: bloqueado antes da confirmação, liberado após", async () => {
    const partner = await register("Ana Parceira", "ana@parceira.example.com");
    const partnerRecord = await supportRequests.seedPartner({
      userId: partner.userId,
      organizationId: partner.organizationId,
      displayName: "Ana Parceira",
      companyName: "Agência Teste",
    });
    await supportRequests.seedLink({
      partnerId: partnerRecord.id,
      brandId,
      organizationId: clientOrgId,
    });
    const created = await createSupportRequest(clientToken, brandId);

    const assigned = await app.inject({
      method: "POST",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}/assign`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { assignedPartnerId: partnerRecord.id },
    });
    expect(assigned.statusCode).toBe(200);

    const proposed = await app.inject({
      method: "POST",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}/proposal`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { amountCents: 75000 },
    });
    expect(proposed.statusCode).toBe(200);

    await app.inject({
      method: "PATCH",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { status: "in_progress" },
    });
    const completed = await app.inject({
      method: "PATCH",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        status: "completed",
        completionSummary: "Calendário revisado e peças entregues.",
      },
    });
    expect(completed.statusCode).toBe(200);

    const payoutCreated = await app.inject({
      method: "POST",
      url: `/api/v1/admin/partners/${partnerRecord.id}/payouts`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { supportRequestId: created.id, amountCents: 60000 },
    });
    expect(payoutCreated.statusCode).toBe(201);
    const payout = JSON.parse(payoutCreated.body);
    expect(payout.status).toBe("pending");

    const blocked = await app.inject({
      method: "POST",
      url: `/api/v1/admin/partners/${partnerRecord.id}/payouts/${payout.id}/pay`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { receiptRef: "pix-comprovante-123" },
    });
    expect(blocked.statusCode).toBe(409);
    expect(JSON.parse(blocked.body).code).toBe("PAYOUT_NOT_RELEASED");

    const confirmed = await app.inject({
      method: "POST",
      url: `/api/v1/support-requests/${created.id}/confirm`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: {},
    });
    expect(confirmed.statusCode).toBe(200);

    const paid = await app.inject({
      method: "POST",
      url: `/api/v1/admin/partners/${partnerRecord.id}/payouts/${payout.id}/pay`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { receiptRef: "pix-comprovante-123" },
    });
    expect(paid.statusCode).toBe(200);
    const paidBody = JSON.parse(paid.body);
    expect(paidBody.status).toBe("paid");
    expect(paidBody.receiptRef).toBe("pix-comprovante-123");

    const mine = await app.inject({
      method: "GET",
      url: "/api/v1/partners/me/payouts",
      headers: { authorization: `Bearer ${partner.token}` },
    });
    expect(mine.statusCode).toBe(200);
    expect(JSON.parse(mine.body).payouts).toHaveLength(1);
    expect(JSON.parse(mine.body).payouts[0].status).toBe("paid");

    const adminList = await app.inject({
      method: "GET",
      url: `/api/v1/admin/partners/${partnerRecord.id}/payouts`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(adminList.statusCode).toBe(200);
    expect(JSON.parse(adminList.body).payouts).toHaveLength(1);
  });

  it("rotas de admin exigem sessão administrativa", async () => {
    const created = await createSupportRequest(clientToken, brandId);

    const noToken = await app.inject({
      method: "POST",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}/assign`,
      payload: { assignedApplicationId: randomUUID() },
    });
    expect(noToken.statusCode).toBe(401);

    const badToken = await app.inject({
      method: "POST",
      url: `/api/v1/admin/human-operations/support-requests/${created.id}/assign`,
      headers: { authorization: "Bearer token-invalido" },
      payload: { assignedApplicationId: randomUUID() },
    });
    expect(badToken.statusCode).toBe(401);

    const meNoToken = await app.inject({ method: "GET", url: "/api/v1/partners/me/payouts" });
    expect(meNoToken.statusCode).toBe(401);
  });
});
