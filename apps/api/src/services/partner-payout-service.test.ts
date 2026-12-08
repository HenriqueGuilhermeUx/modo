import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PartnerPayoutService,
  isPayoutReleasable,
} from "./partner-payout-service.js";
import {
  type MarketplaceSupportRequest,
  SupportRequestService,
} from "./support-request-service.js";

const ORG_ID = randomUUID();
const CLIENT_USER_ID = randomUUID();
const PARTNER_USER_ID = randomUUID();
const PARTNER_ORG_ID = randomUUID();
const BRAND_ID = randomUUID();

function baseRequest(overrides: Partial<MarketplaceSupportRequest> = {}) {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    organizationId: ORG_ID,
    userId: CLIENT_USER_ID,
    brandId: BRAND_ID,
    contentRequestId: null,
    partnerLinkId: null,
    type: "strategy",
    context: "Contexto do pedido.",
    desiredOutcome: "",
    urgency: "normal",
    status: "completed",
    pricingStatus: "proposal_required",
    internalNotes: "",
    assignedApplicationId: null,
    assignedPartnerId: null,
    proposalAmountCents: 75000,
    proposalDueAt: null,
    proposalNotes: "",
    completionSummary: "Trabalho entregue.",
    completedAt: now,
    confirmedAt: null,
    declinedReason: "",
    attachmentUrl: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as MarketplaceSupportRequest;
}

function daysAgo(days: number) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

async function completedRequest() {
  const support = new SupportRequestService();
  const payouts = new PartnerPayoutService({ supportRequests: support });
  const partner = await support.seedPartner({
    userId: PARTNER_USER_ID,
    organizationId: PARTNER_ORG_ID,
    displayName: "Ana Parceira",
    companyName: "Agência Teste",
  });
  await support.seedLink({ partnerId: partner.id, brandId: BRAND_ID, organizationId: ORG_ID });
  const created = await support.createRequest({
    organizationId: ORG_ID,
    userId: CLIENT_USER_ID,
    brandId: BRAND_ID,
    body: {
      type: "strategy",
      context: "Preciso de revisão estratégica do calendário do mês.",
      desiredOutcome: "",
      urgency: "normal",
    },
  });
  await support.assignRequest(created.id, { assignedPartnerId: partner.id });
  await support.proposeRequest(created.id, { amountCents: 75000 });
  await support.updateRequest(created.id, { status: "in_progress" });
  await support.updateRequest(created.id, {
    status: "completed",
    completionSummary: "Calendário revisado e peças entregues.",
  });
  return { support, payouts, partner, request: await support.getRequest(created.id) };
}

describe("PartnerPayoutService — repasse", () => {
  it("bloqueia o pagamento antes da confirmação e libera após confirmar", async () => {
    const { support, payouts, partner, request } = await completedRequest();
    if (!request) throw new Error("Pedido não criado.");

    const payout = await payouts.createPayout({
      partnerId: partner.id,
      supportRequestId: request.id,
      amountCents: 60000,
    });
    expect(payout.status).toBe("pending");
    expect(payout.amountCents).toBe(60000);

    await expect(
      payouts.payPayout({
        partnerId: partner.id,
        payoutId: payout.id,
        receiptRef: "pix-comprovante-123",
      }),
    ).rejects.toMatchObject({ code: "PAYOUT_NOT_RELEASED", statusCode: 409 });

    await support.confirmRequest(request.id, ORG_ID);

    const paid = await payouts.payPayout({
      partnerId: partner.id,
      payoutId: payout.id,
      receiptRef: "pix-comprovante-123",
    });
    expect(paid.status).toBe("paid");
    expect(paid.paidAt).not.toBeNull();
    expect(paid.receiptRef).toBe("pix-comprovante-123");

    // Pagar duas vezes falha.
    await expect(
      payouts.payPayout({
        partnerId: partner.id,
        payoutId: payout.id,
        receiptRef: "pix-comprovante-456",
      }),
    ).rejects.toMatchObject({ code: "PAYOUT_NOT_PENDING", statusCode: 409 });
  });

  it("não registra repasse para quem não executou o pedido", async () => {
    const { payouts, request } = await completedRequest();
    if (!request) throw new Error("Pedido não criado.");
    const stranger = randomUUID();

    await expect(
      payouts.createPayout({
        partnerId: stranger,
        supportRequestId: request.id,
        amountCents: 10000,
      }),
    ).rejects.toMatchObject({ code: "PARTNER_NOT_FOUND", statusCode: 404 });
  });

  it("não registra repasse antes da execução começar", async () => {
    const support = new SupportRequestService();
    const payouts = new PartnerPayoutService({ supportRequests: support });
    const partner = await support.seedPartner({
      userId: PARTNER_USER_ID,
      organizationId: PARTNER_ORG_ID,
      displayName: "Ana Parceira",
      companyName: "Agência Teste",
    });
    await support.seedLink({ partnerId: partner.id, brandId: BRAND_ID, organizationId: ORG_ID });
    const created = await support.createRequest({
      organizationId: ORG_ID,
      userId: CLIENT_USER_ID,
      brandId: BRAND_ID,
      body: {
        type: "strategy",
        context: "Preciso de revisão estratégica do calendário do mês.",
        desiredOutcome: "",
        urgency: "normal",
      },
    });
    await support.assignRequest(created.id, { assignedPartnerId: partner.id });

    await expect(
      payouts.createPayout({
        partnerId: partner.id,
        supportRequestId: created.id,
        amountCents: 10000,
      }),
    ).rejects.toMatchObject({ code: "PAYOUT_TOO_EARLY", statusCode: 409 });
  });

  it("não duplica o repasse do mesmo pedido", async () => {
    const { payouts, partner, request } = await completedRequest();
    if (!request) throw new Error("Pedido não criado.");

    await payouts.createPayout({
      partnerId: partner.id,
      supportRequestId: request.id,
      amountCents: 60000,
    });
    await expect(
      payouts.createPayout({
        partnerId: partner.id,
        supportRequestId: request.id,
        amountCents: 60000,
      }),
    ).rejects.toMatchObject({ code: "PAYOUT_ALREADY_EXISTS", statusCode: 409 });
  });

  it("lista repasses do parceiro e exige conta de parceiro para o 'me'", async () => {
    const { payouts, partner, request } = await completedRequest();
    if (!request) throw new Error("Pedido não criado.");
    await payouts.createPayout({
      partnerId: partner.id,
      supportRequestId: request.id,
      amountCents: 60000,
    });

    const mine = await payouts.listForUser(PARTNER_USER_ID);
    expect(mine).toHaveLength(1);
    expect(mine[0].partnerId).toBe(partner.id);

    await expect(payouts.listForUser(randomUUID())).rejects.toMatchObject({
      code: "PARTNER_NOT_FOUND",
      statusCode: 404,
    });
  });

  it("regra anti-fraude: 7 dias sem contestação liberam o repasse", () => {
    expect(isPayoutReleasable(baseRequest({ status: "in_progress" }))).toBe(false);
    expect(isPayoutReleasable(baseRequest({ confirmedAt: null }))).toBe(false);
    expect(isPayoutReleasable(baseRequest({ confirmedAt: new Date().toISOString() }))).toBe(
      true,
    );
    expect(
      isPayoutReleasable(baseRequest({ completedAt: daysAgo(8), confirmedAt: null })),
    ).toBe(true);
    expect(
      isPayoutReleasable(baseRequest({ completedAt: daysAgo(6), confirmedAt: null })),
    ).toBe(false);
    expect(isPayoutReleasable(baseRequest({ completedAt: null, confirmedAt: null }))).toBe(
      false,
    );
  });
});
