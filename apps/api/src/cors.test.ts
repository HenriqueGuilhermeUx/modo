import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createApp } from "./app.js";
import { DemoDiagnosticProvider } from "./providers/demo-diagnostic-provider.js";

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe("CORS", () => {
  it.each(["PUT", "PATCH", "DELETE"])(
    "libera %s no preflight de uma origem permitida",
    async (method) => {
      app = await createApp({
        provider: new DemoDiagnosticProvider(0),
        diagnosticProviderName: "demo",
        logger: false,
        allowedOrigins: ["https://trymodo.com.br"],
      });
      const response = await app.inject({
        method: "OPTIONS",
        url: "/api/v1/brands/00000000-0000-4000-8000-000000000070/foundation",
        headers: {
          origin: "https://trymodo.com.br",
          "access-control-request-method": method,
        },
      });
      expect(response.statusCode).toBe(204);
      expect(String(response.headers["access-control-allow-methods"])).toContain(method);
    },
  );
});

describe("corpo JSON vazio", () => {
  it("aceita POST com content-type JSON e corpo vazio", async () => {
    app = await createApp({
      provider: new DemoDiagnosticProvider(0),
      diagnosticProviderName: "demo",
      logger: false,
      allowedOrigins: ["https://trymodo.com.br"],
    });
    app.post("/__test/empty-json", async (request) => ({ body: request.body }));
    const response = await app.inject({
      method: "POST",
      url: "/__test/empty-json",
      headers: { "content-type": "application/json" },
      payload: "",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ body: {} });
  });

  it("continua recusando JSON inválido", async () => {
    app = await createApp({
      provider: new DemoDiagnosticProvider(0),
      diagnosticProviderName: "demo",
      logger: false,
      allowedOrigins: ["https://trymodo.com.br"],
    });
    app.post("/__test/bad-json", async () => ({ ok: true }));
    const response = await app.inject({
      method: "POST",
      url: "/__test/bad-json",
      headers: { "content-type": "application/json" },
      payload: "{nope",
    });
    expect(response.statusCode).toBe(400);
  });
});
