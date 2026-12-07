import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  StripePaymentError,
  StripePaymentService,
} from "./stripe-payment-service.js";

const accountId = "11111111-1111-4111-8111-111111111111";
const webhookSecret = "whsec_test_secret";
const priceIdsJson = JSON.stringify({ presenca: "price_presenca", start: "price_start" });

function sign(rawBody: string, timestampSeconds: number) {
  return createHmac("sha256", webhookSecret)
    .update(`${timestampSeconds}.${rawBody}`, "utf8")
    .digest("hex");
}

function stripeFetchMock() {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith("/checkout/sessions") && init?.method === "POST") {
      const body = new URLSearchParams(String(init.body));
      return new Response(
        JSON.stringify({
          id: "cs_test_123",
          url: "https://checkout.stripe.com/pay/cs_test_123",
          status: "open",
          client_reference_id: body.get("client_reference_id"),
          subscription: null,
        }),
        { status: 200 },
      );
    }
    if (url.endsWith("/subscriptions/sub_123") && init?.method !== "DELETE") {
      return new Response(
        JSON.stringify({
          id: "sub_123",
          status: "trialing",
          metadata: { account_id: accountId, plan: "presenca" },
        }),
        { status: 200 },
      );
    }
    if (url.endsWith("/subscriptions/sub_123") && init?.method === "DELETE") {
      return new Response(JSON.stringify({ id: "sub_123", status: "canceled" }), {
        status: 200,
      });
    }
    if (url.endsWith("/checkout/sessions/cs_test_123/expire")) {
      return new Response(JSON.stringify({ id: "cs_test_123", status: "expired" }), {
        status: 200,
      });
    }
    return new Response(JSON.stringify({ error: { message: "not mocked" } }), { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function service(
  overrides: ConstructorParameters<typeof StripePaymentService>[0] = {},
) {
  return new StripePaymentService({
    secretKey: "sk_test_123",
    webhookSecret,
    priceIdsJson,
    trialDays: 7,
    ...overrides,
  });
}

describe("StripePaymentService checkout", () => {
  it("creates a Checkout Session in subscription mode with trial and no card upfront", async () => {
    const { calls } = stripeFetchMock();
    const result = await service().createCheckout(accountId, "presenca", "cliente@example.com");

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(call.init?.method).toBe("POST");
    expect(call.init?.headers).toMatchObject({
      "Stripe-Version": "2024-06-20",
      "Content-Type": "application/x-www-form-urlencoded",
    });
    const auth = String((call.init?.headers as Record<string, string>).Authorization);
    expect(auth).toBe(`Basic ${Buffer.from("sk_test_123:").toString("base64")}`);

    const body = new URLSearchParams(String(call.init?.body));
    expect(body.get("mode")).toBe("subscription");
    expect(body.get("line_items[0][price]")).toBe("price_presenca");
    expect(body.get("line_items[0][quantity]")).toBe("1");
    expect(body.get("subscription_data[trial_period_days]")).toBe("7");
    expect(body.get("subscription_data[metadata][account_id]")).toBe(accountId);
    expect(body.get("subscription_data[metadata][plan]")).toBe("presenca");
    expect(body.get("metadata[account_id]")).toBe(accountId);
    expect(body.get("customer_email")).toBe("cliente@example.com");
    expect(body.get("payment_method_collection")).toBe("if_required");
    expect(body.get("client_reference_id")).toMatch(
      new RegExp(`^modo:${accountId}:presenca:[0-9a-f-]{36}$`),
    );
    expect(body.get("success_url")).toContain("/billing?payment=stripe_success&session_id=");
    expect(body.get("cancel_url")).toContain("/billing?payment=stripe_canceled");

    expect(result).toEqual({
      provider: "stripe",
      checkoutSessionId: "cs_test_123",
      checkoutUrl: "https://checkout.stripe.com/pay/cs_test_123",
      status: "open",
      trialDays: 7,
    });
  });

  it("reuses the open session for the same plan instead of creating another", async () => {
    const { fetchMock } = stripeFetchMock();
    const stripe = service();
    const first = await stripe.createCheckout(accountId, "presenca", "cliente@example.com");
    const second = await stripe.createCheckout(accountId, "presenca", "cliente@example.com");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.checkoutSessionId).toBe(first.checkoutSessionId);
    expect(second.checkoutUrl).toBe(first.checkoutUrl);
  });

  it("blocks another plan while a Stripe session is open", async () => {
    stripeFetchMock();
    const stripe = service();
    await stripe.createCheckout(accountId, "presenca", "cliente@example.com");
    await expect(
      stripe.createCheckout(accountId, "start", "cliente@example.com"),
    ).rejects.toMatchObject<Partial<StripePaymentError>>({
      code: "SUBSCRIPTION_ALREADY_EXISTS",
      statusCode: 409,
    });
  });

  it("blocks checkout when a Woovi subscription is open (any provider)", async () => {
    stripeFetchMock();
    const stripe = service({
      openSubscriptionLookup: async () => ({
        provider: "woovi",
        plan: "presenca",
        globalId: "woovi-sub-1",
        paymentLinkUrl: "https://pay.woovi.com/presenca",
      }),
    });
    await expect(
      stripe.createCheckout(accountId, "presenca", "cliente@example.com"),
    ).rejects.toMatchObject<Partial<StripePaymentError>>({
      code: "SUBSCRIPTION_ALREADY_EXISTS",
      statusCode: 409,
    });
  });

  it("fails 503 when the plan has no price_id configured", async () => {
    stripeFetchMock();
    const stripe = service({ priceIdsJson: JSON.stringify({ start: "price_start" }) });
    await expect(
      stripe.createCheckout(accountId, "presenca", "cliente@example.com"),
    ).rejects.toMatchObject<Partial<StripePaymentError>>({
      code: "STRIPE_PRICE_NOT_CONFIGURED",
      statusCode: 503,
    });
  });

  it("is disabled without a secret key", () => {
    expect(service({ secretKey: undefined }).enabled).toBe(false);
    expect(service().enabled).toBe(true);
  });
});

describe("StripePaymentService webhook signature", () => {
  it("accepts a valid HMAC signature", () => {
    const rawBody = JSON.stringify({ id: "evt_1", type: "invoice.paid" });
    const timestamp = Math.floor(Date.now() / 1000);
    expect(() =>
      service().verifyWebhookSignature(rawBody, `t=${timestamp},v1=${sign(rawBody, timestamp)}`),
    ).not.toThrow();
  });

  it("rejects a wrong signature", () => {
    const rawBody = JSON.stringify({ id: "evt_1", type: "invoice.paid" });
    const timestamp = Math.floor(Date.now() / 1000);
    expect(() =>
      service().verifyWebhookSignature(rawBody, `t=${timestamp},v1=deadbeef`),
    ).toThrowError(StripePaymentError);
    try {
      service().verifyWebhookSignature(rawBody, `t=${timestamp},v1=deadbeef`);
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ code: "INVALID_STRIPE_SIGNATURE", statusCode: 401 });
    }
  });

  it("rejects an expired signature (over 300s)", () => {
    const rawBody = JSON.stringify({ id: "evt_1", type: "invoice.paid" });
    const timestamp = Math.floor(Date.now() / 1000) - 301;
    try {
      service().verifyWebhookSignature(rawBody, `t=${timestamp},v1=${sign(rawBody, timestamp)}`);
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ code: "INVALID_STRIPE_SIGNATURE", statusCode: 401 });
    }
  });

  it("fails 503 without a webhook secret", () => {
    const rawBody = "{}";
    try {
      service({ webhookSecret: undefined }).verifyWebhookSignature(rawBody, "t=1,v1=x");
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ code: "STRIPE_WEBHOOK_NOT_CONFIGURED", statusCode: 503 });
    }
  });
});

describe("StripePaymentService webhook events", () => {
  function sessionCompletedEvent() {
    return {
      id: "evt_session",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_123",
          client_reference_id: `modo:${accountId}:presenca:22222222-2222-4222-8222-222222222222`,
          subscription: "sub_123",
          customer_email: "cliente@example.com",
        },
      },
    };
  }

  it("processes checkout.session.completed as paid (trial opens the cycle)", async () => {
    stripeFetchMock();
    const stripe = service();
    await stripe.createCheckout(accountId, "presenca", "cliente@example.com");
    const lifecycle = await stripe.processWebhookEvent(sessionCompletedEvent());
    expect(lifecycle).toMatchObject({
      accountId,
      plan: "presenca",
      providerId: "sub_123",
      event: "checkout.session.completed",
      eventKey: "stripe:evt_session",
      action: "paid",
    });
  });

  it("dedupes a repeated webhook event", async () => {
    stripeFetchMock();
    const stripe = service();
    await stripe.createCheckout(accountId, "presenca", "cliente@example.com");
    await stripe.processWebhookEvent(sessionCompletedEvent());
    expect(await stripe.processWebhookEvent(sessionCompletedEvent())).toBeNull();
  });

  it("processes invoice.paid and customer.subscription.deleted after the session", async () => {
    stripeFetchMock();
    const stripe = service();
    await stripe.createCheckout(accountId, "presenca", "cliente@example.com");
    await stripe.processWebhookEvent(sessionCompletedEvent());

    const paid = await stripe.processWebhookEvent({
      id: "evt_invoice",
      type: "invoice.paid",
      data: { object: { id: "in_123", subscription: "sub_123" } },
    });
    expect(paid).toMatchObject({ providerId: "sub_123", action: "paid" });

    const canceled = await stripe.processWebhookEvent({
      id: "evt_deleted",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_123", status: "canceled" } },
    });
    expect(canceled).toMatchObject({ providerId: "sub_123", action: "cancel" });
  });

  it("maps past_due subscription updates to suspend", async () => {
    stripeFetchMock();
    const stripe = service();
    await stripe.createCheckout(accountId, "presenca", "cliente@example.com");
    await stripe.processWebhookEvent(sessionCompletedEvent());
    const lifecycle = await stripe.processWebhookEvent({
      id: "evt_updated",
      type: "customer.subscription.updated",
      data: { object: { id: "sub_123", status: "past_due" } },
    });
    expect(lifecycle).toMatchObject({ action: "suspend" });
  });

  it("ignores unknown event types", async () => {
    stripeFetchMock();
    const stripe = service();
    expect(
      await stripe.processWebhookEvent({
        id: "evt_other",
        type: "payment_intent.succeeded",
        data: { object: { id: "pi_123" } },
      }),
    ).toBeNull();
  });
});

describe("StripePaymentService cancel", () => {
  it("expires an open checkout session that has no subscription yet", async () => {
    const { calls } = stripeFetchMock();
    const stripe = service();
    await stripe.createCheckout(accountId, "presenca", "cliente@example.com");
    const result = await stripe.cancelLatest(accountId);
    expect(result).toEqual({ providerId: "cs_test_123", canceled: true, provider: "stripe" });
    expect(calls.some((call) => call.url.endsWith("/checkout/sessions/cs_test_123/expire"))).toBe(
      true,
    );
    // Depois de cancelar, um novo checkout pode ser criado.
    await stripe.createCheckout(accountId, "presenca", "cliente@example.com");
  });

  it("DELETEs the subscription once the checkout completed", async () => {
    const { calls } = stripeFetchMock();
    const stripe = service();
    await stripe.createCheckout(accountId, "presenca", "cliente@example.com");
    await stripe.processWebhookEvent({
      id: "evt_session",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_123",
          client_reference_id: `modo:${accountId}:presenca:22222222-2222-4222-8222-222222222222`,
          subscription: "sub_123",
          customer_email: "cliente@example.com",
        },
      },
    });
    const result = await stripe.cancelLatest(accountId);
    expect(result).toEqual({ providerId: "sub_123", canceled: true, provider: "stripe" });
    expect(
      calls.some(
        (call) => call.url.endsWith("/subscriptions/sub_123") && call.init?.method === "DELETE",
      ),
    ).toBe(true);
  });

  it("fails 404 without an open Stripe subscription", async () => {
    stripeFetchMock();
    await expect(service().cancelLatest(accountId)).rejects.toMatchObject<
      Partial<StripePaymentError>
    >({ code: "SUBSCRIPTION_NOT_FOUND", statusCode: 404 });
  });
});
