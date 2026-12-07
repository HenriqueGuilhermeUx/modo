import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { DemoDiagnosticProvider } from "../providers/demo-diagnostic-provider.js";

const ADMIN_EMAIL = "admin@teste.modo";
const ADMIN_PASSWORD = "admin-senha-123";

const application = {
  name: "Ana Partner",
  email: "ana@agency.test",
  whatsapp: "+5511999999999",
  companyName: "Agency Teste",
  city: "São Paulo/SP",
  websiteUrl: "https://agency.example.com",
  instagramUrl: "https://instagram.com/agencyteste",
  businessType: "agency",
  activeClients: 8,
  monthlyServiceRevenueCents: 2500000,
  currentServices: ["Social media", "Criação de conteúdo"],
  whyPartner:
    "Queremos aumentar a capacidade da operação sem perder o relacionamento e a qualidade entregue aos clientes.",
  targetClientsWithModo: 12,
  consent: true,
};

async function inject(
  app: FastifyInstance,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  options: { token?: string; payload?: unknown } = {},
) {
  return app.inject({
    method,
    url,
    headers: options.token ? { authorization: `Bearer ${options.token}` } : {},
    payload: options.payload,
  });
}

describe("rotas do marketplace de parceiros — Fase A", () => {
  let app: FastifyInstance;
  let adminToken: string;
  let partnerToken: string;
  let clientToken: string;
  let clientBrandId: string;
  let applicationId: string;
  let inviteToken: string;

  beforeEach(async () => {
    process.env.PLATFORM_ADMIN_EMAIL = ADMIN_EMAIL;
    process.env.PLATFORM_ADMIN_PASSWORD = ADMIN_PASSWORD;
    app = await createApp({
      provider: new DemoDiagnosticProvider(0),
      diagnosticProviderName: "demo",
      logger: false,
      allowedOrigins: ["http://localhost:5173"],
      publicApiUrl: "https://api.example.com",
      publicWebUrl: "https://modo.example.com",
    });
    await app.ready();

    const login = await inject(app, "POST", "/api/v1/admin/login", {
      payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    adminToken = JSON.parse(login.body).token as string;

    const created = await inject(app, "POST", "/api/v1/public/partner-applications", {
      payload: application,
    });
    expect(created.statusCode).toBe(201);
    applicationId = JSON.parse(created.body).id as string;

    const approved = await inject(
      app,
      "POST",
      `/api/v1/admin/partners/${applicationId}/approve-application`,
      { token: adminToken },
    );
    expect(approved.statusCode).toBe(201);
    const approval = JSON.parse(approved.body) as {
      partner: { id: string };
      passwordSetupToken: string;
    };
    expect(approval.partner.id).toBeTruthy();
    expect(approval.passwordSetupToken).toBeTruthy();

    const setPassword = await inject(app, "POST", "/api/v1/public/partners/set-password", {
      payload: { token: approval.passwordSetupToken, password: "NovaSenha123" },
    });
    expect(setPassword.statusCode).toBe(200);

    const partnerLogin = await inject(app, "POST", "/api/v1/auth/login", {
      payload: { email: application.email, password: "NovaSenha123" },
    });
    expect(partnerLogin.statusCode).toBe(200);
    partnerToken = JSON.parse(partnerLogin.body).token as string;
    expect(JSON.parse(partnerLogin.body).organization.role).toBe("partner");

    const clientRegister = await inject(app, "POST", "/api/v1/auth/register", {
      payload: {
        name: "Cliente",
        email: "cliente@exemplo.com",
        password: "Senha123",
        organizationName: "Cliente Org",
      },
    });
    expect(clientRegister.statusCode).toBe(201);
    clientToken = JSON.parse(clientRegister.body).token as string;

    const brand = await inject(app, "POST", "/api/v1/brands", {
      token: clientToken,
      payload: { name: "Marca Cliente", websiteUrl: "https://cliente.example.com", niche: "outro" },
    });
    expect(brand.statusCode).toBe(201);
    clientBrandId = JSON.parse(brand.body).id as string;
  });

  afterEach(async () => {
    await app.close();
    delete process.env.PLATFORM_ADMIN_EMAIL;
    delete process.env.PLATFORM_ADMIN_PASSWORD;
  });

  it("parceiro aprovado entra, completa o perfil e convida o cliente", async () => {
    const me = await inject(app, "GET", "/api/v1/partners/me", { token: partnerToken });
    expect(me.statusCode).toBe(200);
    expect(JSON.parse(me.body).partner.companyName).toBe("Agency Teste");

    // Taxonomia fixa: 6 especialidades passam do máximo de 5.
    const tooMany = await inject(app, "POST", "/api/v1/partners/me/profile", {
      token: partnerToken,
      payload: {
        specialties: ["social_media", "copy", "design", "video", "ads", "strategy"],
      },
    });
    expect(tooMany.statusCode).toBe(400);

    const profile = await inject(app, "POST", "/api/v1/partners/me/profile", {
      token: partnerToken,
      payload: {
        specialties: ["social_media", "copy", "design"],
        segments: ["saude_estetica"],
        payoutKey: "chave-pix-123",
        payoutKeyType: "pix",
      },
    });
    expect(profile.statusCode).toBe(200);
    const profileBody = JSON.parse(profile.body);
    expect(profileBody.specialties).toEqual(["social_media", "copy", "design"]);
    expect(profileBody.hasPayoutKey).toBe(true);
    expect("payoutKey" in profileBody).toBe(false);

    const invite = await inject(app, "POST", "/api/v1/partners/me/invites", {
      token: partnerToken,
      payload: {
        inviteeName: "Cliente",
        inviteeEmail: "cliente@exemplo.com",
        inviteeWhatsapp: "+5511988887777",
      },
    });
    expect(invite.statusCode).toBe(201);
    const inviteBody = JSON.parse(invite.body);
    expect(inviteBody.status).toBe("sent");
    inviteToken = inviteBody.token as string;
    expect(inviteBody.inviteUrl).toBe(`https://modo.example.com/convite/${inviteToken}`);
  });

  it("cliente aceita o convite e o parceiro passa a ver só aquela marca", async () => {
    const invite = await inject(app, "POST", "/api/v1/partners/me/invites", {
      token: partnerToken,
      payload: { inviteeName: "Cliente", inviteeEmail: "cliente@exemplo.com" },
    });
    expect(invite.statusCode).toBe(201);
    inviteToken = JSON.parse(invite.body).token as string;

    const preview = await inject(app, "GET", `/api/v1/public/invites/${inviteToken}`);
    expect(preview.statusCode).toBe(200);
    expect(JSON.parse(preview.body).status).toBe("opened");
    expect(JSON.parse(preview.body).partner.companyName).toBe("Agency Teste");

    const accepted = await inject(app, "POST", `/api/v1/public/invites/${inviteToken}/accept`, {
      token: clientToken,
      payload: { brandId: clientBrandId },
    });
    expect(accepted.statusCode).toBe(201);
    const link = JSON.parse(accepted.body).link;
    expect(link.status).toBe("active");
    expect(link.role).toBe("primary");
    expect(link.canApprove).toBe(false);

    const brands = await inject(app, "GET", "/api/v1/partners/me/brands", {
      token: partnerToken,
    });
    expect(brands.statusCode).toBe(200);
    const listed = JSON.parse(brands.body).brands as Array<{ brandId: string }>;
    expect(listed).toHaveLength(1);
    expect(listed[0].brandId).toBe(clientBrandId);

    const invites = await inject(app, "GET", "/api/v1/partners/me/invites", {
      token: partnerToken,
    });
    expect(JSON.parse(invites.body).funnel.accepted).toBe(1);

    // Um cliente sem vínculo não aparece para o parceiro e não aceita
    // convite de outro e-mail.
    const otherRegister = await inject(app, "POST", "/api/v1/auth/register", {
      payload: {
        name: "Outro",
        email: "outro@exemplo.com",
        password: "Senha123",
        organizationName: "Outro Org",
      },
    });
    const otherToken = JSON.parse(otherRegister.body).token as string;
    const otherBrand = await inject(app, "POST", "/api/v1/brands", {
      token: otherToken,
      payload: { name: "Marca Outro", niche: "outro" },
    });
    const otherBrandId = JSON.parse(otherBrand.body).id as string;
    const brandsAfter = await inject(app, "GET", "/api/v1/partners/me/brands", {
      token: partnerToken,
    });
    const listedAfter = JSON.parse(brandsAfter.body).brands as Array<{ brandId: string }>;
    expect(listedAfter.map((item) => item.brandId)).not.toContain(otherBrandId);
  });

  it("revogação pelo cliente corta o acesso do parceiro na hora", async () => {
    const invite = await inject(app, "POST", "/api/v1/partners/me/invites", {
      token: partnerToken,
      payload: { inviteeName: "Cliente", inviteeEmail: "cliente@exemplo.com" },
    });
    inviteToken = JSON.parse(invite.body).token as string;
    const accepted = await inject(app, "POST", `/api/v1/public/invites/${inviteToken}/accept`, {
      token: clientToken,
      payload: { brandId: clientBrandId },
    });
    expect(accepted.statusCode).toBe(201);

    const revoked = await inject(
      app,
      "DELETE",
      `/api/v1/partners/me/brands/${clientBrandId}/link`,
      { token: clientToken },
    );
    expect(revoked.statusCode).toBe(200);
    expect(JSON.parse(revoked.body).links[0].status).toBe("revoked");

    const brands = await inject(app, "GET", "/api/v1/partners/me/brands", {
      token: partnerToken,
    });
    expect(JSON.parse(brands.body).brands).toHaveLength(0);
  });

  it("admin lista parceiros e o parceiro não entra nas rotas de admin", async () => {
    const listed = await inject(app, "GET", "/api/v1/admin/partners", { token: adminToken });
    expect(listed.statusCode).toBe(200);
    const partners = JSON.parse(listed.body).partners as Array<{ id: string }>;
    expect(partners).toHaveLength(1);

    const forbidden = await inject(app, "GET", "/api/v1/admin/partners", {
      token: partnerToken,
    });
    expect(forbidden.statusCode).toBe(401);

    const noSession = await inject(app, "GET", "/api/v1/partners/me");
    expect(noSession.statusCode).toBe(401);
  });

  it("rotas de parceiro e de operações humanas vivem no createApp", async () => {
    expect(app.hasRoute({ method: "POST", url: "/api/v1/public/partner-applications" })).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/api/v1/admin/human-operations/overview" })).toBe(
      true,
    );
    expect(app.hasRoute({ method: "GET", url: "/api/v1/partners/me" })).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/api/v1/public/invites/:token" })).toBe(true);
    expect(
      app.hasRoute({
        method: "POST",
        url: "/api/v1/admin/partners/:id/approve-application",
      }),
    ).toBe(true);
  });
});
