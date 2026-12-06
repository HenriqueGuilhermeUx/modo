import { describe, expect, it } from "vitest";
import { BrandFoundationSchema } from "@modo/contracts/strategy-network";
import { formatCreativeContext, type CreativeGenerationContext } from "./creative-context.js";

function contextWith(foundation: unknown): CreativeGenerationContext {
  return {
    contextStatus: "ok",
    failedQueries: [],
    memory: null,
    foundation: BrandFoundationSchema.parse(foundation),
    channelMap: [],
    revenueMap: null,
    performance: [],
    recentLearning: [],
  } as unknown as CreativeGenerationContext;
}

describe("formatCreativeContext", () => {
  it("leva para a criação os detalhes concretos da Base", () => {
    const text = formatCreativeContext(
      contextWith({
        audience: { context: "Investe pelo celular no intervalo do trabalho" },
        worldview: {},
        positioning: { category: "Carteira digital" },
        promise: {},
        personality: { preferredWords: ["simples"], prohibitedWords: ["garantido"] },
        proof: { testimonials: ["Abri minha conta em 5 minutos"] },
        universe: { objects: ["app no celular"], themes: ["educação financeira"] },
        humanPresence: { customers: ["autônomos"] },
      }),
    );
    expect(text).toContain("SITUAÇÃO DO PÚBLICO: Investe pelo celular");
    expect(text).toContain("CATEGORIA: Carteira digital");
    expect(text).toContain("PALAVRAS QUE A MARCA USA: simples");
    expect(text).toContain("PALAVRAS PROIBIDAS: garantido");
    expect(text).toContain("DEPOIMENTOS REAIS: Abri minha conta em 5 minutos");
    expect(text).toContain("OBJETOS E PRODUTOS VISÍVEIS: app no celular");
    expect(text).toContain("TEMAS DA MARCA: educação financeira");
    expect(text).toContain("CLIENTES TÍPICOS: autônomos");
  });
});
