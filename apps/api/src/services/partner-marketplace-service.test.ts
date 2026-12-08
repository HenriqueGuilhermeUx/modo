import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AuthService } from "./auth-service.js";
import { PartnerService } from "./partner-service.js";
import {
  PARTNER_INVITE_DAILY_LIMIT,
  PartnerMarketplaceError,
  PartnerMarketplaceService,
  decryptPartnerPayoutKey,
  encryptPartnerPayoutKey,
} from "./partner-marketplace-service.js";

const application = {
  name: "Ana Partner",
  email: "ana@agency.test",
  whatsapp: "+5511999999999",
  companyName: "Agency Teste",
  city: "São Paulo/SP",
  websiteUrl: "https://agency.example.com",
  instagramUrl: "https://instagram.com/agencyteste",
  businessType: "agency" as const,
  activeClients: 8,
  monthlyServiceRevenueCents: 2500000,
  currentServices: ["Social media", "Criação de conteúdo"],
  whyPartner:
    "Queremos aumentar a capacidade da operação sem perder o relacionamento e a qualidade entregue aos clientes.",
  targetClientsWithModo: 12,
  consent: true as const,
};

// Valores fictícios gerados em tempo de teste — nunca literais, para que
// nenhum scanner de segredos os confunda com credenciais reais.
const TEST_PASSWORD = randomUUID();
const TEST_NEW_PASSWORD = randomUUID();
const TEST_OTHER_PASSWORD = randomUUID();
const TEST_WRONG_PASSWORD = randomUUID();
const TEST_ENCRYPTION_SECRET = randomBytes(32).toString("hex");

function setup(clock?: () => number) {
  const auth = new AuthService();
  const partnerService = new PartnerService();
  const marketplace = new PartnerMarketplaceService({
    auth,
    partnerService,
    payoutEncryptionSecret: TEST_ENCRYPTION_SECRET,
    publicWebUrl: "https://modo.example.com",
    ...(clock ? { clock } : {}),
  });
  return { auth, partnerService, marketplace };
}

async function approvePartner(services: ReturnType<typeof setup>) {
  const created = await services.partnerService.createApplication(application);
  const result = await services.marketplace.approveApplication(created.id);
  return { created, ...result };
}

async function makeClient(auth: AuthService, email: string, name: string) {
  const session = await auth.register({
    name,
    email,
    password: TEST_PASSWORD,
    organizationName: `${name} Org`,
  });
  const brand = await auth.createBrand(session.organization.id, {
    name: `Marca de ${name}`,
    instagramHandle: "",
    niche: "outro",
  });
  const context = await auth.authenticate(session.token);
  return { session, brand, context };
}

async function expectMarketplaceError(promise: Promise<unknown>, code: string, statusCode: number) {
  try {
    await promise;
    throw new Error("Era esperado um erro do marketplace.");
  } catch (error) {
    expect(error).toBeInstanceOf(PartnerMarketplaceError);
    expect((error as PartnerMarketplaceError).code).toBe(code);
    expect((error as PartnerMarketplaceError).statusCode).toBe(statusCode);
  }
}

describe("PartnerMarketplaceService — Fase A", () => {
  it("aprovação cria conta partner, convite de senha de 72h e uso único", async () => {
    const services = setup();
    const { created, partner, passwordSetupToken, passwordSetupUrl, passwordExpiresAt } =
      await approvePartner(services);

    expect(partner.userId).toBeTruthy();
    expect(partner.organizationId).toBeTruthy();
    expect(partner.applicationId).toBe(created.id);
    expect(partner.status).toBe("active");
    expect(partner.maxBrands).toBe(5);
    expect(partner.acceptingNew).toBe(true);
    expect(passwordSetupToken.length).toBeGreaterThan(20);
    expect(passwordSetupUrl).toContain(passwordSetupToken);
    const hours = (new Date(passwordExpiresAt).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(71);
    expect(hours).toBeLessThan(73);

    const stored = await services.partnerService.getApplication(created.id);
    expect(stored?.status).toBe("approved");

    // Sem a senha definida, ninguém entra com a conta criada.
    await expect(
      services.auth.login({ email: application.email, password: TEST_WRONG_PASSWORD }),
    ).rejects.toThrow();

    const defined = await services.marketplace.setPartnerPassword(
      passwordSetupToken,
      TEST_NEW_PASSWORD,
    );
    expect(defined.id).toBe(partner.id);

    // Uso único: o mesmo token não define a senha duas vezes.
    await expectMarketplaceError(
      services.marketplace.setPartnerPassword(passwordSetupToken, TEST_OTHER_PASSWORD),
      "PARTNER_PASSWORD_TOKEN_INVALID",
      400,
    );

    const session = await services.auth.login({
      email: application.email,
      password: TEST_NEW_PASSWORD,
    });
    expect(session.organization.role).toBe("partner");
    expect(session.organization.id).toBe(partner.organizationId);

    // Aprovar de novo não cria segunda conta.
    await expectMarketplaceError(
      services.marketplace.approveApplication(created.id),
      "PARTNER_ALREADY_EXISTS",
      409,
    );
  });

  it("aceite do convite cria vínculo com canApprove false por padrão", async () => {
    const services = setup();
    const { partner, passwordSetupToken } = await approvePartner(services);
    await services.marketplace.setPartnerPassword(passwordSetupToken, TEST_NEW_PASSWORD);
    const client = await makeClient(services.auth, "cliente@exemplo.com", "Cliente");

    const invite = await services.marketplace.createInvite(partner.id, {
      inviteeName: "Cliente",
      inviteeEmail: "cliente@exemplo.com",
      inviteeWhatsapp: "+5511988887777",
    });
    expect(invite.status).toBe("sent");
    expect(invite.token.length).toBeGreaterThan(20);
    expect(invite.inviteUrl).toBe(`https://modo.example.com/convite/${invite.token}`);
    const days = (new Date(invite.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);

    // A prévia marca o convite como aberto (rastreamento sent → opened).
    const preview = await services.marketplace.previewInvite(invite.token);
    expect(preview.status).toBe("opened");
    expect(preview.partner.companyName).toBe("Agency Teste");
    expect(preview.inviteeEmail).toBe("cliente@exemplo.com");

    const { link, brandId } = await services.marketplace.acceptInvite(
      invite.token,
      client.context,
      {},
    );
    expect(brandId).toBe(client.brand.id);
    expect(link.status).toBe("active");
    expect(link.role).toBe("primary");
    expect(link.canCreate).toBe(true);
    expect(link.canApprove).toBe(false);
    expect(link.canPublish).toBe(true);
    expect(link.canViewMetrics).toBe(true);

    const brands = await services.marketplace.listLinkedBrands(partner.id);
    expect(brands).toHaveLength(1);
    expect(brands[0].brandId).toBe(client.brand.id);
    expect(await services.marketplace.canPartnerAccessBrand(partner.id, client.brand.id)).toBe(
      true,
    );

    // Uso único: o mesmo convite não é aceito duas vezes.
    await expectMarketplaceError(
      services.marketplace.acceptInvite(invite.token, client.context, {}),
      "PARTNER_INVITE_ALREADY_USED",
      409,
    );
  });

  it("convite expirado não pode ser aceito (410) e aparece como expirado", async () => {
    let now = Date.now();
    const services = setup(() => now);
    const { partner } = await approvePartner(services);
    const client = await makeClient(services.auth, "cliente@exemplo.com", "Cliente");
    const invite = await services.marketplace.createInvite(partner.id, {
      inviteeName: "Cliente",
      inviteeEmail: "cliente@exemplo.com",
    });

    now += 8 * 24 * 60 * 60 * 1000;
    const preview = await services.marketplace.previewInvite(invite.token);
    expect(preview.status).toBe("expired");
    await expectMarketplaceError(
      services.marketplace.acceptInvite(invite.token, client.context, {}),
      "PARTNER_INVITE_EXPIRED",
      410,
    );
  });

  it("parceiro sem vínculo não vê a marca", async () => {
    const services = setup();
    const { partner } = await approvePartner(services);
    const clientA = await makeClient(services.auth, "a@exemplo.com", "Cliente A");
    const clientB = await makeClient(services.auth, "b@exemplo.com", "Cliente B");

    const invite = await services.marketplace.createInvite(partner.id, {
      inviteeName: "Cliente A",
      inviteeEmail: "a@exemplo.com",
    });
    await services.marketplace.acceptInvite(invite.token, clientA.context, {});

    expect(await services.marketplace.listLinkedBrands(partner.id)).toHaveLength(1);
    expect(await services.marketplace.getLinkedBrand(partner.id, clientB.brand.id)).toBeNull();
    expect(await services.marketplace.canPartnerAccessBrand(partner.id, clientB.brand.id)).toBe(
      false,
    );
    await expectMarketplaceError(
      services.marketplace.requirePartnerBrandAccess(partner.id, clientB.brand.id),
      "PARTNER_BRAND_ACCESS_DENIED",
      403,
    );
  });

  it("revogação corta o acesso na hora; reaceite reativa o vínculo", async () => {
    const services = setup();
    const { partner } = await approvePartner(services);
    const client = await makeClient(services.auth, "cliente@exemplo.com", "Cliente");
    const invite = await services.marketplace.createInvite(partner.id, {
      inviteeName: "Cliente",
      inviteeEmail: "cliente@exemplo.com",
    });
    await services.marketplace.acceptInvite(invite.token, client.context, {});
    expect(await services.marketplace.canPartnerAccessBrand(partner.id, client.brand.id)).toBe(
      true,
    );

    const revoked = await services.marketplace.revokeOwnLink(partner.id, client.brand.id);
    expect(revoked.status).toBe("revoked");
    expect(revoked.revokedAt).toBeTruthy();
    expect(await services.marketplace.canPartnerAccessBrand(partner.id, client.brand.id)).toBe(
      false,
    );
    expect(await services.marketplace.listLinkedBrands(partner.id)).toHaveLength(0);

    // Um novo aceite do cliente reativa o mesmo vínculo.
    const invite2 = await services.marketplace.createInvite(partner.id, {
      inviteeName: "Cliente",
      inviteeEmail: "cliente@exemplo.com",
    });
    const { link } = await services.marketplace.acceptInvite(invite2.token, client.context, {
      permissions: { canApprove: true },
    });
    expect(link.status).toBe("active");
    expect(link.canApprove).toBe(true);
    expect(await services.marketplace.canPartnerAccessBrand(partner.id, client.brand.id)).toBe(
      true,
    );

    // O cliente também pode revogar (corta todos os vínculos da marca).
    const revokedByClient = await services.marketplace.revokeBrandLinks(
      client.context.organization.id,
      client.brand.id,
    );
    expect(revokedByClient).toHaveLength(1);
    expect(await services.marketplace.canPartnerAccessBrand(partner.id, client.brand.id)).toBe(
      false,
    );
  });

  it("limite de 10 convites por dia por parceiro", async () => {
    const services = setup();
    const { partner } = await approvePartner(services);
    for (let index = 0; index < PARTNER_INVITE_DAILY_LIMIT; index += 1) {
      await services.marketplace.createInvite(partner.id, {
        inviteeName: `Cliente ${index}`,
        inviteeEmail: `cliente${index}@exemplo.com`,
      });
    }
    await expectMarketplaceError(
      services.marketplace.createInvite(partner.id, {
        inviteeName: "Cliente 11",
        inviteeEmail: "cliente11@exemplo.com",
      }),
      "PARTNER_INVITE_RATE_LIMIT",
      429,
    );
  });

  it("recusa marca declined e não cria vínculo; reenvio invalida o token antigo", async () => {
    const services = setup();
    const { partner } = await approvePartner(services);
    const client = await makeClient(services.auth, "cliente@exemplo.com", "Cliente");
    const invite = await services.marketplace.createInvite(partner.id, {
      inviteeName: "Cliente",
      inviteeEmail: "cliente@exemplo.com",
    });

    const resent = await services.marketplace.resendInvite(partner.id, invite.id);
    expect(resent.token).not.toBe(invite.token);
    await expectMarketplaceError(
      services.marketplace.previewInvite(invite.token),
      "PARTNER_INVITE_NOT_FOUND",
      404,
    );

    const declined = await services.marketplace.declineInvite(resent.token, client.context);
    expect(declined.status).toBe("declined");
    expect(await services.marketplace.listLinkedBrands(partner.id)).toHaveLength(0);
    await expectMarketplaceError(
      services.marketplace.acceptInvite(resent.token, client.context, {}),
      "PARTNER_INVITE_ALREADY_USED",
      409,
    );
  });

  it("aceite exige o e-mail convidado e só um parceiro principal por marca", async () => {
    const services = setup();
    const first = await approvePartner(services);
    const secondApplication = await services.partnerService.createApplication({
      ...application,
      name: "Beto Partner",
      email: "beto@agency.test",
      companyName: "Agency Beto",
    });
    const second = await services.marketplace.approveApplication(secondApplication.id);
    const client = await makeClient(services.auth, "cliente@exemplo.com", "Cliente");
    const other = await makeClient(services.auth, "outro@exemplo.com", "Outro");

    const invite = await services.marketplace.createInvite(first.partner.id, {
      inviteeName: "Cliente",
      inviteeEmail: "cliente@exemplo.com",
    });
    await expectMarketplaceError(
      services.marketplace.acceptInvite(invite.token, other.context, {}),
      "PARTNER_INVITE_EMAIL_MISMATCH",
      403,
    );
    await services.marketplace.acceptInvite(invite.token, client.context, {});

    const invite2 = await services.marketplace.createInvite(second.partner.id, {
      inviteeName: "Cliente",
      inviteeEmail: "cliente@exemplo.com",
      brandId: client.brand.id,
    });
    await expectMarketplaceError(
      services.marketplace.acceptInvite(invite2.token, client.context, {
        brandId: client.brand.id,
        role: "primary",
      }),
      "PRIMARY_PARTNER_EXISTS",
      409,
    );
    const { link } = await services.marketplace.acceptInvite(invite2.token, client.context, {
      brandId: client.brand.id,
      role: "collaborator",
    });
    expect(link.role).toBe("collaborator");
  });

  it("payout_key é guardado criptografado e nunca volta em claro", async () => {
    const services = setup();
    const { partner } = await approvePartner(services);
    const updated = await services.marketplace.updateProfile(partner.id, {
      specialties: ["social_media", "copy", "design", "video", "ads"],
      segments: ["saude_estetica", "escolas_cursos"],
      payoutKey: "chave-pix-123",
      payoutKeyType: "pix",
    });
    expect(updated.hasPayoutKey).toBe(true);
    expect(updated.payoutKeyType).toBe("pix");
    expect("payoutKey" in updated).toBe(false);

    const cipher = encryptPartnerPayoutKey("chave-pix-123", TEST_ENCRYPTION_SECRET);
    expect(cipher).not.toBe("chave-pix-123");
    expect(decryptPartnerPayoutKey(cipher, TEST_ENCRYPTION_SECRET)).toBe("chave-pix-123");
  });

  it("parceiro pausado pelo admin não cria convites", async () => {
    const services = setup();
    const { partner } = await approvePartner(services);
    await services.marketplace.updatePartnerAdmin(partner.id, { status: "paused" });
    await expectMarketplaceError(
      services.marketplace.createInvite(partner.id, {
        inviteeName: "Cliente",
        inviteeEmail: "cliente@exemplo.com",
      }),
      "PARTNER_NOT_ACTIVE",
      403,
    );
    const listed = await services.marketplace.listPartners();
    expect(listed).toHaveLength(1);
    expect(listed[0].status).toBe("paused");
  });
});
