import { z } from "zod";

/**
 * Profissões com regras próprias de publicidade. Quando a marca declara uma delas,
 * a MODO orienta a geração e o Quality Gate bloqueia textos que os conselhos vedam.
 *
 * As regras são propositalmente conservadoras: bloqueiam só padrões claros
 * (promessa de resultado, garantia, captação e preço/promoção na advocacia) e
 * deixam o resto como aviso para revisão humana. Não substituem a leitura das
 * normas pelo profissional.
 */
export const RegulatedProfessionSchema = z.enum([
  "none",
  "advocacia",
  "medicina",
  "odontologia",
  "nutricao",
  "psicologia",
  "fisioterapia",
]);
export type RegulatedProfession = z.infer<typeof RegulatedProfessionSchema>;

export const regulatedProfessionLabels: Record<RegulatedProfession, string> = {
  none: "Não se aplica",
  advocacia: "Advocacia (OAB)",
  medicina: "Medicina (CFM)",
  odontologia: "Odontologia (CFO)",
  nutricao: "Nutrição (CFN)",
  psicologia: "Psicologia (CFP)",
  fisioterapia: "Fisioterapia (COFFITO)",
};

const sources: Record<Exclude<RegulatedProfession, "none">, string> = {
  advocacia: "Provimento OAB 205/2021 e Código de Ética da OAB",
  medicina: "Resolução CFM 2.336/2023",
  odontologia: "Código de Ética Odontológica (CFO)",
  nutricao: "Código de Ética do Nutricionista (CFN)",
  psicologia: "Código de Ética Profissional do Psicólogo (CFP)",
  fisioterapia: "Código de Ética da Fisioterapia (COFFITO)",
};

type Rule = { id: string; pattern: RegExp; message: string };

/** Vale para todas as profissões regulamentadas. */
const resultPromiseRules: Rule[] = [
  {
    id: "promessa_resultado",
    pattern:
      /\b(garantia de (resultado|sucesso|cura|exito|vitoria)|garantimos (o |a |seu |sua )?(resultado|sucesso|cura|vitoria|exito)|resultados? (certo|garantido|assegurado)s?|sucesso (garantido|certo)|exito garantido|sem nenhum risco|risco zero|cura (garantida|definitiva)|resolv\w* (de vez|definitivamente))\b|\b100 ?% (de )?(garantido|eficaz|eficiencia|eficacia|sucesso|resultado)/,
    message: "promessa ou garantia de resultado",
  },
];

const professionRules: Record<Exclude<RegulatedProfession, "none">, { block: Rule[]; warn: Rule[] }> = {
  advocacia: {
    block: [
      {
        id: "preco_promocao",
        pattern:
          /\b(desconto\w*|promoc\w*|consulta (gratis|gratuita)|gratuit\w*|parcel\w* (em|sem)|black friday|preco (baixo|especial|imperdivel)|a partir de r\$|r\$ ?\d)/,
        message: "oferta de preço, desconto, promoção ou gratuidade",
      },
      {
        id: "captacao",
        pattern:
          /\b(ganhe (sua|seu|a) (causa|processo|acao)|ganhamos (sua|seu)|vamos ganhar|recupere (seu|sua) dinheiro ja|entre na justica agora|processe (ja|agora)|indenizacao garantida)\b/,
        message: "captação de clientela ou incentivo ao litígio",
      },
    ],
    warn: [
      {
        id: "superlativo",
        pattern: /\b(o melhor advogad\w*|os melhores advogad\w*|melhor escritorio|n[ºo°]? ?1 em)\b/,
        message: "autopromoção comparativa",
      },
      {
        id: "casos_resultados",
        pattern: /\b(causas ganhas|casos ganhos|processos ganhos|taxa de vitoria|vitorias)\b/,
        message: "divulgação de resultados de casos",
      },
    ],
  },
  medicina: {
    block: [],
    warn: [
      { id: "antes_depois", pattern: /\bantes e depois\b/, message: "imagens de antes e depois exigem as condições da norma" },
      { id: "preco_promocao", pattern: /\b(desconto\w*|promoc\w*|black friday|consulta gratis)\b/, message: "promoção ou desconto de procedimento" },
      { id: "superlativo", pattern: /\b(o melhor medic\w*|melhor clinica|unico no brasil|n[ºo°]? ?1 em)\b/, message: "autopromoção sensacionalista" },
    ],
  },
  odontologia: {
    block: [],
    warn: [
      { id: "antes_depois", pattern: /\bantes e depois\b/, message: "imagens de antes e depois" },
      { id: "preco_promocao", pattern: /\b(desconto\w*|promoc\w*|black friday|avaliacao gratis)\b/, message: "promoção ou desconto de tratamento" },
    ],
  },
  nutricao: {
    block: [],
    warn: [
      { id: "antes_depois", pattern: /\bantes e depois\b/, message: "imagens de antes e depois de pacientes" },
      { id: "perda_peso", pattern: /\b(perca|emagreca) \d+ ?(kg|quilos)\b/, message: "promessa de perda de peso em números" },
    ],
  },
  psicologia: {
    block: [],
    warn: [
      { id: "preco_promocao", pattern: /\b(desconto\w*|promoc\w*|black friday|sessao gratis)\b/, message: "promoção ou desconto de atendimento" },
      { id: "depoimento", pattern: /\b(depoimento\w* de paciente|meus pacientes dizem)\b/, message: "depoimento de paciente" },
    ],
  },
  fisioterapia: {
    block: [],
    warn: [
      { id: "antes_depois", pattern: /\bantes e depois\b/, message: "imagens de antes e depois" },
      { id: "preco_promocao", pattern: /\b(desconto\w*|promoc\w*|black friday)\b/, message: "promoção ou desconto de tratamento" },
    ],
  },
};

export function normalizeEthicsText(value: string) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export type ProfessionalEthicsFinding = {
  ruleId: string;
  severity: "block" | "warning";
  message: string;
};

export type ProfessionalEthicsResult = {
  profession: RegulatedProfession;
  source: string | null;
  findings: ProfessionalEthicsFinding[];
};

export function evaluateProfessionalEthics(
  profession: RegulatedProfession | undefined | null,
  text: string,
): ProfessionalEthicsResult {
  const current: RegulatedProfession = profession || "none";
  if (current === "none") return { profession: current, source: null, findings: [] };
  const corpus = normalizeEthicsText(text);
  const rules = professionRules[current];
  const findings: ProfessionalEthicsFinding[] = [];
  for (const rule of [...resultPromiseRules, ...rules.block]) {
    if (rule.pattern.test(corpus)) findings.push({ ruleId: rule.id, severity: "block", message: rule.message });
  }
  for (const rule of rules.warn) {
    if (rule.pattern.test(corpus)) findings.push({ ruleId: rule.id, severity: "warning", message: rule.message });
  }
  return { profession: current, source: sources[current], findings };
}

/** Orientação curta para o prompt de geração. */
export function professionalEthicsGuidance(profession: RegulatedProfession | undefined | null): string | null {
  const current: RegulatedProfession = profession || "none";
  if (current === "none") return null;
  const common =
    "conteúdo informativo e educativo; nunca prometer ou garantir resultado; sem sensacionalismo nem autopromoção comparativa";
  const extra: Record<Exclude<RegulatedProfession, "none">, string> = {
    advocacia:
      "sem preço, desconto, promoção ou gratuidade; sem captação de clientela nem incentivo a processar; sem divulgar casos ganhos",
    medicina: "sem promoções de procedimentos; antes e depois só com as condições da norma e consentimento",
    odontologia: "sem promoções de tratamento; evitar antes e depois",
    nutricao: "sem prometer perda de peso em números; sem antes e depois de pacientes",
    psicologia: "sem promoções de sessões; sem depoimentos de pacientes; preservar sigilo",
    fisioterapia: "sem promoções de tratamento; evitar antes e depois",
  };
  return `PUBLICIDADE REGULAMENTADA — ${regulatedProfessionLabels[current]} (${sources[current]}): ${common}; ${extra[current]}.`;
}
