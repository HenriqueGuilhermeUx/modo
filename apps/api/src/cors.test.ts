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
