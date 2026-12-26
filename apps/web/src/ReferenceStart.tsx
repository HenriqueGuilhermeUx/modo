import { nicheLabels, type ContentUnitType, type Dashboard } from "@modo/contracts";
import type { ContentObjective } from "@modo/contracts/content";
import { useState } from "react";
import { buildAdaptationBrief, referencesForNiche, type ReferenceStructure } from "./reference-library";

interface PreparedContent {
  contentType: ContentUnitType;
  objective: ContentObjective;
  channel: string;
  brief: string;
}

interface Props {
  dashboard: Dashboard;
  brandId: string;
  /** Já existe alguma peça criada (qualquer status)? */
  hasContent: boolean;
  /** Já existe peça aprovada/pronta para baixar e postar? */
  hasApproved: boolean;
  onPrepared: (value: PreparedContent) => void;
}

const formatLabels: Record<ContentUnitType, string> = {
  static_post: "Post estático",
  story: "Story",
  carousel: "Carrossel",
  short_video_script: "Roteiro para Reel",
  channel_adaptation: "Adaptação de canal",
};

/**
 * P1 + P2 (protótipo): começar de uma referência curada do nicho, dentro de
 * um roteiro "primeiros 10 minutos" que termina em peça pronta para baixar e
 * postar manualmente. Nada é publicado automaticamente.
 */
export default function ReferenceStart({ dashboard, brandId, hasContent, hasApproved, onPrepared }: Props) {
  const [chosenId, setChosenId] = useState("");
  const brand = dashboard.brands.find((item) => item.id === brandId) || dashboard.brands[0];
  if (!brand) return null;

  const references = referencesForNiche(brand.niche);
  const steps = [
    { label: "Marca conhecida pela Modo", minutes: "2 min", done: true },
    { label: "Escolha uma referência do seu nicho", minutes: "1 min", done: Boolean(chosenId) || hasContent },
    { label: "Adapte para a sua marca e envie para produção", minutes: "2 min", done: hasContent },
    { label: "Aprove, baixe e poste (publicação manual)", minutes: "5 min", done: hasApproved },
  ];

  function adapt(reference: ReferenceStructure) {
    setChosenId(reference.id);
    onPrepared({
      contentType: reference.contentType,
      objective: reference.objective,
      channel: reference.channel,
      brief: buildAdaptationBrief(reference, brand.name),
    });
    document.querySelector(".workspace-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <section className="reference-start">
      <div className="reference-start-heading">
        <div>
          <small>PRIMEIROS 10 MINUTOS</small>
          <h2>Comece de uma referência, não da página em branco.</h2>
          <p>
            Três estruturas que funcionam em {nicheLabels[brand.niche]}. Escolha uma e a Modo
            adapta para a voz e a oferta da {brand.name} — a estrutura é o esqueleto, o conteúdo
            é todo da sua marca.
          </p>
        </div>
        <span>Peça pronta para postar</span>
      </div>

      <ol className="reference-start-steps">
        {steps.map((step, index) => (
          <li className={step.done ? "done" : ""} key={step.label}>
            <span>{step.done ? "✓" : index + 1}</span>
            <strong>{step.label}</strong>
            <small>{step.minutes}</small>
          </li>
        ))}
      </ol>

      <div className="reference-grid">
        {references.map((reference) => (
          <article className={chosenId === reference.id ? "selected" : ""} key={reference.id}>
            <small>
              {formatLabels[reference.contentType]} · {reference.channel}
            </small>
            <h3>{reference.title}</h3>
            <p>{reference.angle}</p>
            <ul>
              {reference.beats.map((beat) => (
                <li key={beat}>{beat}</li>
              ))}
            </ul>
            <button type="button" className="button button-primary" onClick={() => adapt(reference)}>
              Adaptar para minha marca
            </button>
          </article>
        ))}
      </div>

      <small className="reference-start-note">
        Referências são estruturas curadas pela Modo — nenhum texto ou imagem de concorrente é
        copiado. A publicação continua manual: você aprova, baixa e posta.
      </small>
    </section>
  );
}
