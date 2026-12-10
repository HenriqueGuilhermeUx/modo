import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerMyDataMedMarketingRoutes } from "./mydatamed-marketing-routes.js";

const headers = {
  "x-mydatamed-key": "test-bridge-key",
  "x-mydatamed-workspace-id": "workspace-a",
  "content-type": "application/json",
};
const BASE = "/api/v1/internal/mydatamed/marketing/v1";

describe("MyDataMed marketing bridge", () => {
  it("rejects unauthenticated, unconfigured and workspace-less access", async () => {
    const app = Fastify();
    await registerMyDataMedMarketingRoutes(app, { serviceKey: "test-bridge-key" });

    const wrongKey = await app.inject({
      method: "GET",
      url: `${BASE}/health`,
      headers: { ...headers, "x-mydatamed-key": "wrong-key" },
    });
    expect(wrongKey.statusCode).toBe(401);
    expect(wrongKey.json().error).toBe("unauthorized");

    const noWorkspace = await app.inject({
      method: "GET",
      url: `${BASE}/health`,
      headers: { ...headers, "x-mydatamed-workspace-id": "" },
    });
    expect(noWorkspace.statusCode).toBe(400);
    expect(noWorkspace.json().error).toBe("workspace_required");
    await app.close();

    const unconfigured = Fastify();
    await registerMyDataMedMarketingRoutes(unconfigured, { serviceKey: "" });
    const notConfigured = await unconfigured.inject({
      method: "GET",
      url: `${BASE}/health`,
      headers,
    });
    expect(notConfigured.statusCode).toBe(503);
    expect(notConfigured.json().error).toBe("bridge_not_configured");
    await unconfigured.close();
  });

  it("creates workspace-scoped content drafts without consuming MODO credits or publishing", async () => {
    const app = Fastify();
    await registerMyDataMedMarketingRoutes(app, { serviceKey: "test-bridge-key" });

    const health = await app.inject({ method: "GET", url: `${BASE}/health`, headers });
    expect(health.statusCode).toBe(200);
    const healthBody = health.json();
    expect(healthBody.status).toBe("ok");
    expect(healthBody.contract).toBe("mydatamed-marketing-v1");
    expect(healthBody.workspaceId).toBe("workspace-a");
    expect(healthBody.capabilities).toEqual(["content.drafts.read", "content.drafts.create"]);
    expect(healthBody.workflow).toEqual(["draft", "review", "ready"]);
    expect(healthBody.content.draftCreation).toBe(true);
    expect(healthBody.content.billingMode).toBe("mydatamed_entitlement");
    expect(healthBody.content.modoCreditsCharged).toBe(0);
    expect(healthBody.content.publishing).toBe(false);
    expect(healthBody.content.externalPublication).toBe(false);
    expect(healthBody.externalCampaignActivation).toBe(false);
    expect(healthBody.externalProspectingOutreach).toBe(false);
    expect(healthBody.readyRequirements).toContain("explicit_client_approval");

    const created = await app.inject({
      method: "POST",
      url: `${BASE}/content/drafts`,
      headers,
      payload: {
        brandName: "Clínica Teste",
        niche: "saude_estetica",
        contentType: "carousel",
        objective: "demanda",
        brief: "Explicar como a clínica organiza a agenda e o acompanhamento dos pacientes.",
        channel: "Instagram",
      },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json();
    expect(body.request.creditsCharged).toBe(0);
    expect(body.governance.billingMode).toBe("mydatamed_entitlement");
    expect(body.governance.publishing).toBe(false);
    expect(body.governance.externalPublication).toBe(false);

    let current: any = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      const read = await app.inject({
        method: "GET",
        url: `${BASE}/content/drafts/${body.request.id}`,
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
      url: `${BASE}/content/drafts/${body.request.id}/approve`,
      headers,
      payload: {},
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().request.status).toBe("approved");
    expect(approved.json().governance.explicitApproval).toBe(true);
    expect(approved.json().governance.publishing).toBe(false);
    expect(approved.json().governance.externalPublication).toBe(false);

    const listA = await app.inject({ method: "GET", url: `${BASE}/content/drafts`, headers });
    expect(listA.statusCode).toBe(200);
    expect(listA.json().requests).toHaveLength(1);

    const otherHeaders = { ...headers, "x-mydatamed-workspace-id": "workspace-b" };
    const listB = await app.inject({
      method: "GET",
      url: `${BASE}/content/drafts`,
      headers: otherHeaders,
    });
    expect(listB.statusCode).toBe(200);
    expect(listB.json().requests).toEqual([]);

    const crossRead = await app.inject({
      method: "GET",
      url: `${BASE}/content/drafts/${body.request.id}`,
      headers: otherHeaders,
    });
    expect(crossRead.statusCode).toBe(404);
    await app.close();
  });
});
