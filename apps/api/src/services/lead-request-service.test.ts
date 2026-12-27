import { describe, expect, it } from "vitest";
import {
  FREE_TEST_LEAD_QUANTITY,
  LeadRequestService,
  type LeadRequestInput,
} from "./lead-request-service.js";

function baseRequest(overrides: Partial<LeadRequestInput> = {}): LeadRequestInput {
  return {
    segment: "Clínicas de estética",
    city: "Santos/SP",
    decisionRole: "Sócio / proprietário",
    quantity: FREE_TEST_LEAD_QUANTITY,
    offer: "Social media para clínicas",
    contactName: "Cliente Teste",
    contactEmail: "cliente@example.com",
    contactWhatsapp: "13999999999",
    useFreeTest: false,
    ...overrides,
  };
}

describe("LeadRequestService", () => {
  it("assinante pago ganha 1 geração de teste grátis e a segunda é bloqueada", async () => {
    const service = new LeadRequestService();
    await service.initialize();

    const before = await service.eligibility("org_1", true);
    expect(before.freeTestAvailable).toBe(true);

    const created = await service.create({
      request: baseRequest({ useFreeTest: true }),
      organizationId: "org_1",
      userId: "user_1",
      isPaidSubscriber: true,
    });
    expect(created.kind).toBe("free_test");
    expect(created.quantity).toBe(FREE_TEST_LEAD_QUANTITY);

    const after = await service.eligibility("org_1", true);
    expect(after.freeTestAvailable).toBe(false);
    expect(after.freeTestUsed).toBe(true);

    await expect(
      service.create({
        request: baseRequest({ useFreeTest: true }),
        organizationId: "org_1",
        userId: "user_1",
        isPaidSubscriber: true,
      }),
    ).rejects.toMatchObject({ code: "FREE_TEST_ALREADY_USED", statusCode: 409 });

    // Depois do teste, o mesmo assinante continua podendo pedir sob consulta.
    const quote = await service.create({
      request: baseRequest({ quantity: 50 }),
      organizationId: "org_1",
      userId: "user_1",
      isPaidSubscriber: true,
    });
    expect(quote.kind).toBe("quote");
  });

  it("trial e visitante não ganham geração grátis, só sob consulta", async () => {
    const service = new LeadRequestService();
    await service.initialize();

    await expect(
      service.create({
        request: baseRequest({ useFreeTest: true }),
        organizationId: "org_trial",
        userId: "user_trial",
        isPaidSubscriber: false,
      }),
    ).rejects.toMatchObject({ code: "FREE_TEST_NOT_ELIGIBLE", statusCode: 403 });

    await expect(
      service.create({ request: baseRequest({ useFreeTest: true }) }),
    ).rejects.toMatchObject({ code: "FREE_TEST_NOT_ELIGIBLE", statusCode: 403 });

    const visitorQuote = await service.create({ request: baseRequest() });
    expect(visitorQuote.kind).toBe("quote");
    expect(visitorQuote.organizationId).toBeNull();
  });

  it("teste grátis não aceita quantidade acima do limite do piloto", async () => {
    const service = new LeadRequestService();
    await service.initialize();

    await expect(
      service.create({
        request: baseRequest({ useFreeTest: true, quantity: 100 }),
        organizationId: "org_2",
        userId: "user_2",
        isPaidSubscriber: true,
      }),
    ).rejects.toMatchObject({ code: "FREE_TEST_QUANTITY", statusCode: 400 });
  });
});
