import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerMyDataMedMarketingRoutes } from "./mydatamed-marketing-routes.js";

const headers = {
  "x-mydatamed-key": "test-bridge-key",
  "x-mydatamed-professional-id": "prof-123",
  "content-type": "application/json",
};

describe("MyDataMed marketing bridge", () => {
  it("health responde 200 com governança de entitlement e sem cobrança", async () => {
    const app = Fastify();
    await registerMyDataMedMarketingRoutes(app, { serviceKey: "test-bridge-key" });
    const health = await app.inject({
      method: "GET",
      url: "/api/v1/internal/mydatamed/marketing/v1/health",
      headers,
    });
    expect(health.statusCode).toBe(200);
    const body = health.json();
    expect(body.status).toBe("ok");
    expect(body.bridge).toBe("mydatamed-marketing-v1");
    expect(body.organizationId).toBe("mydatamed-prof-123");
    expect(body.governance.billingMode).toBe("mydatamed_entitlement");
    expect(body.governance.modoCreditsCharged).toBe(0);
    expect(body.governance.publishing).toBe(false);
    expect(body.governance.externalPublication).toBe(false);
    expect(body.governance.creditUnit).toBe("1_credito_1_peca");
    expect(body.governance.brandLabel).toBe("powered by Modo");
    await app.close();
  });

  it("rejeita sem chave (401), sem profissional (400) e sem service key (503)", async () => {
    const app = Fastify();
    await registerMyDataMedMarketingRoutes(app, { serviceKey: "test-bridge-key" });
    const noKey = await app.inject({
      method: "GET",
      url: "/api/v1/internal/mydatamed/marketing/v1/health",
      headers: { "x-mydatamed-professional-id": "prof-123" },
    });
    expect(noKey.statusCode).toBe(401);
    const noProf = await app.inject({
      method: "GET",
      url: "/api/v1/internal/mydatamed/marketing/v1/health",
      headers: { "x-mydatamed-key": "test-bridge-key" },
    });
    expect(noProf.statusCode).toBe(400);
    await app.close();

    const unconfigured = Fastify();
    await registerMyDataMedMarketingRoutes(unconfigured, { serviceKey: "" });
    const down = await unconfigured.inject({
      method: "GET",
      url: "/api/v1/internal/mydatamed/marketing/v1/health",
      headers,
    });
    expect(down.statusCode).toBe(503);
    expect(down.json().error).toBe("bridge_not_configured");
    await unconfigured.close();
  });

  it("provisiona a marca só com perfil público e cria/aprova peça sem cobrar nem publicar", async () => {
    const app = Fastify();
    await registerMyDataMedMarketingRoutes(app, { serviceKey: "test-bridge-key" });
    const provision = await app.inject({
      method: "POST",
      url: "/api/v1/internal/mydatamed/marketing/v1/brands/provision",
      headers,
      payload: {
        brandName: "Clínica Teste",
        niche: "outro",
        specialty: "Clínica Geral",
        city: "Santos",
        bookingUrl: "https://exemplo.com/agendar",
        regulatedProfession: "medicina",
      },
    });
    expect(provision.statusCode).toBe(201);
    expect(provision.json().organizationId).toBe("mydatamed-prof-123");
    expect(provision.json().regulatedProfession).toBe("medicina");

    const created = await app.inject({
      method: "POST",
      url: "/api/v1/internal/mydatamed/marketing/v1/content/drafts",
      headers,
      payload: {
        brandName: "Clínica Teste",
        niche: "outro",
        contentType: "carousel",
        objective: "demanda",
        brief: "Explicar como funciona a primeira consulta, com linguagem simples.",
        channel: "Instagram",
      },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json();
    expect(body.request.creditsCharged).toBe(0);
    expect(body.governance.billingMode).toBe("mydatamed_entitlement");
    expect(body.governance.modoCreditsCharged).toBe(0);
    expect(body.governance.publishing).toBe(false);
    expect(body.governance.externalPublication).toBe(false);

    let current: any = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      const read = await app.inject({
        method: "GET",
        url: `/api/v1/internal/mydatamed/marketing/v1/content/drafts/${body.request.id}`,
        headers,
      });
      expect(read.statusCode).toBe(200);
      current = read.json().request;
      if (current.status === "ready") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(current?.status).toBe("ready");

    const approved = await app.inject({
      method: "POST",
      url: `/api/v1/internal/mydatamed/marketing/v1/content/drafts/${body.request.id}/approve`,
      headers,
      payload: {},
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().request.status).toBe("approved");
    expect(approved.json().governance.explicitApproval).toBe(true);
    expect(approved.json().governance.publishing).toBe(false);

    const otherHeaders = { ...headers, "x-mydatamed-professional-id": "prof-999" };
    const listOther = await app.inject({
      method: "GET",
      url: "/api/v1/internal/mydatamed/marketing/v1/content/drafts",
      headers: otherHeaders,
    });
    expect(listOther.statusCode).toBe(200);
    expect(listOther.json().requests).toEqual([]);
    await app.close();
  });
});
