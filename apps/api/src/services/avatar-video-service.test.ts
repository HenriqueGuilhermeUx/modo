import { describe, expect, it, vi } from "vitest";
import type { AvatarVideoProvider } from "../providers/heygen-avatar-provider.js";
import { AvatarVideoService } from "./avatar-video-service.js";

const SCRIPT =
  "Três erros que fazem sua clínica perder pacientes. Primeiro, demorar para responder no WhatsApp. Segundo, não confirmar a consulta no dia anterior. Terceiro, não pedir uma avaliação depois do atendimento.";
const CAPTION =
  "Três erros comuns na rotina da clínica. Salva este vídeo para rever depois. CRO-SP 123456";

function fakeProvider(): { provider: AvatarVideoProvider; generate: ReturnType<typeof vi.fn> } {
  const generate = vi.fn(async () => ({
    videoId: "video-1",
    videoUrl: "https://cdn/video-1.mp4",
    durationSeconds: 45,
    estimatedCostUsd: 0.74,
  }));
  return { provider: { name: "heygen", generate } as AvatarVideoProvider, generate };
}

function baseInput(overrides: Record<string, string> = {}) {
  return {
    organizationId: "org-1",
    brandId: "brand-1",
    presenterId: "ana-35",
    title: "Erros na clínica",
    script: SCRIPT,
    caption: CAPTION,
    hook: "Três erros que fazem sua clínica perder pacientes",
    profession: "odontologia",
    ...overrides,
  };
}

describe("AvatarVideoService", () => {
  it("cria o roteiro, aprova em 2 passos e entrega com o selo de IA", async () => {
    const { provider } = fakeProvider();
    const service = new AvatarVideoService({
      provider,
      avatarIds: { "ana-35": "heygen-avatar-ana" },
    });
    await service.initialize();

    const created = await service.createScript(baseInput());
    expect(created.status).toBe("script_draft");
    expect(created.aiLabel).toBe(true);
    expect(created.caption).toContain("Vídeo feito com IA");

    const approved = await service.approveScript(created.id, "org-1");
    expect(approved.status).toBe("script_approved");

    const rendered = await service.render(created.id, "org-1", { plan: "start", status: "active" });
    expect(rendered.status).toBe("video_ready");
    expect(rendered.videoUrl).toBe("https://cdn/video-1.mp4");
    expect(rendered.source).toBe("plan");
    expect(rendered.renderCount).toBe(1);

    const videoApproved = await service.approveVideo(created.id, "org-1");
    expect(videoApproved.status).toBe("video_approved");

    const delivered = await service.deliver(created.id, "org-1");
    expect(delivered.status).toBe("delivered");
    expect(delivered.caption).toContain("Vídeo feito com IA");
  });

  it("bloqueia roteiro com promessa de resultado na advocacia", async () => {
    const service = new AvatarVideoService({ provider: fakeProvider().provider });
    await expect(
      service.createScript(
        baseInput({
          profession: "advocacia",
          script: "Garantimos o resultado da sua causa, sem nenhum risco. Entre na justiça agora.",
          caption: "Fale com a gente. OAB/SP 123456",
        }),
      ),
    ).rejects.toMatchObject({ code: "AVATAR_SCRIPT_BLOCKED", statusCode: 409 });
  });

  it("exige o registro profissional na legenda (CRO/OAB)", async () => {
    const service = new AvatarVideoService({ provider: fakeProvider().provider });
    await expect(
      service.createScript(baseInput({ caption: "Três erros comuns na rotina da clínica." })),
    ).rejects.toMatchObject({ code: "AVATAR_REGISTRY_REQUIRED", statusCode: 409 });
  });

  it("rejeita apresentador desconhecido", async () => {
    const service = new AvatarVideoService({ provider: fakeProvider().provider });
    await expect(
      service.createScript(baseInput({ presenterId: "inexistente" })),
    ).rejects.toMatchObject({
      code: "AVATAR_PRESENTER_NOT_FOUND",
      statusCode: 404,
    });
  });

  it("cota do plano: Essencial renderiza 1 vídeo/mês; o 2º excede a cota com preço do extra", async () => {
    const { provider } = fakeProvider();
    const service = new AvatarVideoService({
      provider,
      avatarIds: { "ana-35": "heygen-avatar-ana" },
    });
    const first = await service.createScript(baseInput());
    await service.approveScript(first.id, "org-1");
    await service.render(first.id, "org-1", { plan: "start", status: "active" });

    const second = await service.createScript(baseInput({ title: "Segundo vídeo" }));
    await service.approveScript(second.id, "org-1");
    await expect(
      service.render(second.id, "org-1", { plan: "start", status: "active" }),
    ).rejects.toMatchObject({ code: "AVATAR_QUOTA_EXCEEDED", statusCode: 402 });

    const quota = await service.quotaUsage({
      organizationId: "org-1",
      brandId: "brand-1",
      plan: "start",
    });
    expect(quota).toEqual({ quota: 1, used: 1, remaining: 0, perBrand: false });
  });

  it("cota da Agência é por marca: 1 vídeo por marca no mês", async () => {
    const { provider } = fakeProvider();
    const service = new AvatarVideoService({
      provider,
      avatarIds: { "ana-35": "heygen-avatar-ana" },
    });
    for (const brandId of ["brand-1", "brand-2"]) {
      const video = await service.createScript(baseInput({ brandId }));
      await service.approveScript(video.id, "org-1");
      const rendered = await service.render(video.id, "org-1", {
        plan: "agency_professional",
        status: "active",
      });
      expect(rendered.source).toBe("plan");
    }
    const third = await service.createScript(baseInput({ brandId: "brand-1", title: "Extra" }));
    await service.approveScript(third.id, "org-1");
    await expect(
      service.render(third.id, "org-1", { plan: "agency_professional", status: "active" }),
    ).rejects.toMatchObject({ code: "AVATAR_QUOTA_EXCEEDED" });
  });

  it("quando a cota acaba, consome crédito de pacote avulso", async () => {
    const { provider } = fakeProvider();
    const service = new AvatarVideoService({
      provider,
      avatarIds: { "ana-35": "heygen-avatar-ana" },
    });
    const grant = await service.grantPack({ organizationId: "org-1", packSlug: "avatar_pack_5" });
    expect(grant.videosRemaining).toBe(5);

    const first = await service.createScript(baseInput());
    await service.approveScript(first.id, "org-1");
    await service.render(first.id, "org-1", { plan: "start", status: "active" });

    const second = await service.createScript(baseInput({ title: "Via pack" }));
    await service.approveScript(second.id, "org-1");
    const rendered = await service.render(second.id, "org-1", { plan: "start", status: "active" });
    expect(rendered.source).toBe("pack");

    const packs = await service.listPacks("org-1");
    expect(packs[0].videosRemaining).toBe(4);
  });

  it("re-render: 1 grátis; o 2º exige pagamento (R$ 9)", async () => {
    const { provider, generate } = fakeProvider();
    const service = new AvatarVideoService({
      provider,
      avatarIds: { "ana-35": "heygen-avatar-ana" },
    });
    const video = await service.createScript(baseInput());
    await service.approveScript(video.id, "org-1");
    await service.render(video.id, "org-1", { plan: "start", status: "active" });

    const rerendered = await service.rerender(video.id, "org-1");
    expect(rerendered.status).toBe("video_ready");
    expect(rerendered.freeRerendersUsed).toBe(1);
    expect(generate).toHaveBeenCalledTimes(2);

    await expect(service.rerender(video.id, "org-1")).rejects.toMatchObject({
      code: "AVATAR_RERENDER_PAID_REQUIRED",
      statusCode: 402,
    });
  });

  it("sem chave da HeyGen, o render falha com 503 e aviso claro", async () => {
    const service = new AvatarVideoService({ avatarIds: { "ana-35": "heygen-avatar-ana" } });
    const video = await service.createScript(baseInput());
    await service.approveScript(video.id, "org-1");
    await expect(
      service.render(video.id, "org-1", { plan: "start", status: "active" }),
    ).rejects.toMatchObject({ code: "AVATAR_PROVIDER_UNAVAILABLE", statusCode: 503 });
  });

  it("apresentador sem mapeamento na HeyGen falha com 503 claro", async () => {
    const service = new AvatarVideoService({ provider: fakeProvider().provider });
    const video = await service.createScript(baseInput());
    await service.approveScript(video.id, "org-1");
    await expect(
      service.render(video.id, "org-1", { plan: "start", status: "active" }),
    ).rejects.toMatchObject({ code: "AVATAR_PRESENTER_NOT_CONFIGURED", statusCode: 503 });
  });

  it("não renderiza sem aprovação do roteiro", async () => {
    const service = new AvatarVideoService({
      provider: fakeProvider().provider,
      avatarIds: { "ana-35": "heygen-avatar-ana" },
    });
    const video = await service.createScript(baseInput());
    await expect(
      service.render(video.id, "org-1", { plan: "start", status: "active" }),
    ).rejects.toMatchObject({ code: "AVATAR_SCRIPT_NOT_APPROVED", statusCode: 409 });
  });

  it("lista os apresentadores com o status de configuração", () => {
    const service = new AvatarVideoService({
      provider: fakeProvider().provider,
      avatarIds: { "ana-35": "heygen-avatar-ana" },
    });
    const presenters = service.listPresenters();
    expect(presenters).toHaveLength(6);
    expect(presenters.find((item) => item.id === "ana-35")?.configured).toBe(true);
    expect(presenters.find((item) => item.id === "rafael-40")?.configured).toBe(false);
  });
});
