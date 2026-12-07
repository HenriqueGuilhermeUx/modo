import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  SupportRequestError,
  SupportRequestService,
} from "./support-request-service.js";

const ORG_ID = randomUUID();
const CLIENT_USER_ID = randomUUID();
const PARTNER_USER_ID = randomUUID();
const PARTNER_ORG_ID = randomUUID();
const BRAND_ID = randomUUID();
const OTHER_BRAND_ID = randomUUID();

function createBody(overrides: Record<string, unknown> = {}) {
  return {
    type: "strategy" as const,
    context: "Preciso de revisão estratégica do calendário do mês.",
    desiredOutcome: "Calendário revisado e priorizado.",
    urgency: "alta" as const,
    ...overrides,
  };
}

async function createRequest(service: SupportRequestService, brandId = BRAND_ID) {
  return service.createRequest({
    organizationId: ORG_ID,
    userId: CLIENT_USER_ID,
    brandId,
    body: createBody(),
  });
}

async function seedPartnerLink(service: SupportRequestService, brandId = BRAND_ID) {
  const partner = await service.seedPartner({
    userId: PARTNER_USER_ID,
    organizationId: PARTNER_ORG_ID,
    displayName: "Ana Parceira",
    companyName: "Agência Teste",
  });
  const link = await service.seedLink({
    partnerId: partner.id,
    brandId,
    organizationId: ORG_ID,
  });
  return { partner, link };
}

describe("SupportRequestService — transbordo", () => {
  it("cria o pedido em requested, com urgência alta mapeada para priority", async () => {
    const service = new SupportRequestService();
    const created = await createRequest(service);

    expect(created.status).toBe("requested");
    expect(created.urgency).toBe("priority");
    expect(created.pricingStatus).toBe("under_review");
    expect(created.partnerLinkId).toBeNull();
    expect(created.proposalAmountCents).toBeNull();
  });

  it("vincula o pedido ao vínculo primário da marca, quando houver", async () => {
    const service = new SupportRequestService();
    const { link } = await seedPartnerLink(service);
    const created = await createRequest(service);

    expect(created.partnerLinkId).toBe(link.id);
  });

  it("leva o pedido de requested a completed com proposta aceita e executor atribuído", async () => {
    const service = new SupportRequestService();
    const { partner } = await seedPartnerLink(service);
    const created = await createRequest(service);

    const assigned = await service.assignRequest(created.id, {
      assignedPartnerId: partner.id,
    });
    expect(assigned.status).toBe("triage");
    expect(assigned.assignedPartnerId).toBe(partner.id);

    const proposed = await service.proposeRequest(created.id, {
      amountCents: 75000,
      notes: "Revisão estratégica + 2 peças.",
    });
    expect(proposed.status).toBe("proposal");
    expect(proposed.pricingStatus).toBe("proposal_required");
    expect(proposed.proposalAmountCents).toBe(75000);

    const inProgress = await service.updateRequest(created.id, { status: "in_progress" });
    expect(inProgress.status).toBe("in_progress");

    const completed = await service.updateRequest(created.id, {
      status: "completed",
      completionSummary: "Calendário revisado, 2 peças entregues e aprovadas.",
    });
    expect(completed.status).toBe("completed");
    expect(completed.completedAt).not.toBeNull();
    expect(completed.completionSummary).toContain("Calendário revisado");

    const confirmed = await service.confirmRequest(created.id, ORG_ID);
    expect(confirmed.confirmedAt).not.toBeNull();

    // Confirmar duas vezes é idempotente.
    const confirmedAgain = await service.confirmRequest(created.id, ORG_ID);
    expect(confirmedAgain.confirmedAt).toBe(confirmed.confirmedAt);
  });

  it("recusa com motivo e registra o motivo", async () => {
    const service = new SupportRequestService();
    const created = await createRequest(service);
    await service.assignRequest(created.id, { assignedApplicationId: randomUUID() });

    const declined = await service.declineRequest(created.id, {
      organizationId: ORG_ID,
      reason: "O transbordo não está disponível para este tipo de pedido.",
    });
    expect(declined.status).toBe("declined");
    expect(declined.declinedReason).toContain("não está disponível");
  });

  it("exige motivo ao recusar (PATCH sem motivo falha)", async () => {
    const service = new SupportRequestService();
    const created = await createRequest(service);

    await expect(
      service.updateRequest(created.id, { status: "declined" }),
    ).rejects.toMatchObject({ code: "DECLINE_REASON_REQUIRED", statusCode: 409 });
    await expect(
      service.declineRequest(created.id, { organizationId: ORG_ID, reason: "" }),
    ).rejects.toBeInstanceOf(SupportRequestError);
  });

  it("rejeita transições inválidas", async () => {
    const service = new SupportRequestService();
    const created = await createRequest(service);

    // requested → completed direto não existe.
    await expect(
      service.updateRequest(created.id, {
        status: "completed",
        completionSummary: "Resumo longo o suficiente para concluir.",
      }),
    ).rejects.toMatchObject({ code: "INVALID_TRANSITION", statusCode: 409 });

    // Proposta exige triagem antes.
    await expect(
      service.proposeRequest(created.id, { amountCents: 10000 }),
    ).rejects.toMatchObject({ code: "INVALID_TRANSITION", statusCode: 409 });

    // in_progress a partir de triage exige proposta ou plano incluído.
    await service.assignRequest(created.id, { assignedApplicationId: randomUUID() });
    await expect(
      service.updateRequest(created.id, { status: "in_progress" }),
    ).rejects.toMatchObject({ code: "PROPOSAL_REQUIRED", statusCode: 409 });

    // Com o transbordo incluído no plano, triage → in_progress é permitido.
    const included = await service.updateRequest(created.id, {
      status: "in_progress",
      pricingStatus: "included",
    });
    expect(included.status).toBe("in_progress");

    // Concluir exige resumo.
    await expect(
      service.updateRequest(created.id, { status: "completed" }),
    ).rejects.toMatchObject({ code: "COMPLETION_SUMMARY_REQUIRED", statusCode: 409 });

    // Recusar depois da execução começar não é permitido.
    await expect(
      service.declineRequest(created.id, {
        organizationId: ORG_ID,
        reason: "Motivo qualquer para recusar.",
      }),
    ).rejects.toMatchObject({ code: "INVALID_TRANSITION", statusCode: 409 });

    // completed é terminal.
    await service.updateRequest(created.id, {
      status: "completed",
      completionSummary: "Trabalho entregue conforme a proposta.",
    });
    await expect(
      service.updateRequest(created.id, { status: "triage" }),
    ).rejects.toMatchObject({ code: "INVALID_TRANSITION", statusCode: 409 });
    await expect(
      service.assignRequest(created.id, { assignedApplicationId: randomUUID() }),
    ).rejects.toMatchObject({ code: "INVALID_TRANSITION", statusCode: 409 });
  });

  it("não confirma antes da conclusão e só o cliente da marca confirma", async () => {
    const service = new SupportRequestService();
    const created = await createRequest(service);

    await expect(service.confirmRequest(created.id, ORG_ID)).rejects.toMatchObject({
      code: "NOT_COMPLETED",
      statusCode: 409,
    });

    await service.assignRequest(created.id, { assignedApplicationId: randomUUID() });
    await service.proposeRequest(created.id, { amountCents: 50000 });
    await service.updateRequest(created.id, { status: "in_progress" });
    await service.updateRequest(created.id, {
      status: "completed",
      completionSummary: "Entrega concluída e revisada com o cliente.",
    });

    await expect(
      service.confirmRequest(created.id, randomUUID()),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
  });

  it("não atribui parceiro sem vínculo ativo com a marca", async () => {
    const service = new SupportRequestService();
    const stranger = await service.seedPartner({
      userId: randomUUID(),
      organizationId: randomUUID(),
      displayName: "Parceiro sem vínculo",
      companyName: "Sem vínculo",
    });
    const created = await createRequest(service);

    await expect(
      service.assignRequest(created.id, { assignedPartnerId: stranger.id }),
    ).rejects.toMatchObject({ code: "PARTNER_NOT_LINKED", statusCode: 409 });
  });

  it("exige exatamente um executor ao atribuir", async () => {
    const service = new SupportRequestService();
    const created = await createRequest(service);

    await expect(service.assignRequest(created.id, {})).rejects.toMatchObject({
      code: "INVALID_ASSIGNEE",
      statusCode: 400,
    });
    await expect(
      service.assignRequest(created.id, {
        assignedApplicationId: randomUUID(),
        assignedPartnerId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "INVALID_ASSIGNEE", statusCode: 400 });
  });

  it("parceiro vê só os pedidos da marca vinculada (ou atribuídos a ele)", async () => {
    const service = new SupportRequestService();
    const { partner } = await seedPartnerLink(service, BRAND_ID);
    const otherPartner = await service.seedPartner({
      userId: randomUUID(),
      organizationId: randomUUID(),
      displayName: "Outro parceiro",
      companyName: "Outra agência",
    });
    await service.seedLink({
      partnerId: otherPartner.id,
      brandId: OTHER_BRAND_ID,
      organizationId: ORG_ID,
    });

    const linked = await createRequest(service, BRAND_ID);
    await createRequest(service, OTHER_BRAND_ID);

    const mine = await service.listPartnerBrandRequests(partner.id, BRAND_ID);
    expect(mine.map((item) => item.id)).toEqual([linked.id]);

    const notMine = await service.listPartnerBrandRequests(otherPartner.id, BRAND_ID);
    expect(notMine).toEqual([]);

    const clientView = await service.listBrandRequests(ORG_ID, BRAND_ID);
    expect(clientView.map((item) => item.id)).toEqual([linked.id]);
  });

  it("não aceita proposta sem valor (valor é informado, sem default)", async () => {
    const service = new SupportRequestService();
    const created = await createRequest(service);
    await service.assignRequest(created.id, { assignedApplicationId: randomUUID() });

    // amountCents ausente: o schema da rota barra; o serviço também barra
    // (sem default — o valor da proposta é informado pelo admin).
    await expect(
      service.proposeRequest(created.id, { amountCents: undefined as never }),
    ).rejects.toMatchObject({ code: "INVALID_PROPOSAL_AMOUNT", statusCode: 400 });
  });
});
