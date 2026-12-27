import { type FormEvent, useEffect, useState } from "react";
import {
  createLeadRequest,
  getLeadRequestEligibility,
  getSessionToken,
  type LeadRequestEligibility,
} from "./api";

/**
 * "Leads sob consulta" — pedido operado manualmente pela equipe MODO.
 * Sem promessa de busca automática: o cliente descreve o que procura,
 * recebe cotação (Pix avulso) e a lista qualificada em até 1 dia útil.
 * Assinante com plano pago ativo ganha 1 geração de teste gratuita (20 leads).
 */
export default function LeadRequestSection({ variant = "landing" }: { variant?: "landing" | "app" }) {
  const [eligibility, setEligibility] = useState<LeadRequestEligibility | null>(null);
  const [segment, setSegment] = useState("");
  const [city, setCity] = useState("");
  const [decisionRole, setDecisionRole] = useState("");
  const [quantity, setQuantity] = useState(20);
  const [offer, setOffer] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactWhatsapp, setContactWhatsapp] = useState("");
  const [useFreeTest, setUseFreeTest] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState("");

  useEffect(() => {
    if (!getSessionToken()) return;
    let cancelled = false;
    getLeadRequestEligibility()
      .then((result) => {
        if (!cancelled) setEligibility(result);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const created = await createLeadRequest({
        segment,
        city,
        decisionRole,
        quantity: useFreeTest ? (eligibility?.freeTestQuantity ?? 20) : quantity,
        offer,
        contactName,
        contactEmail,
        contactWhatsapp,
        useFreeTest,
      });
      setConfirmation(created.message);
      if (created.kind === "free_test") {
        setEligibility((current) =>
          current
            ? { ...current, freeTestAvailable: false, freeTestUsed: true }
            : current,
        );
        setUseFreeTest(false);
      }
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Não foi possível enviar o pedido. Tente de novo.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className={`lead-request lead-request-${variant}`} id="leads-sob-consulta">
      <div className="lead-request-copy">
        <div className="section-kicker">LEADS SOB CONSULTA</div>
        <h2>Precisa de clientes novos? A gente encontra pra você.</h2>
        <p>
          Descreva o segmento, a cidade e o cargo de quem decide. Nossa equipe monta a lista
          qualificada, prioriza os decisores e prepara a abordagem — e entrega em{" "}
          <strong>até 1 dia útil</strong>. Você aprova e aborda quem importa: sem comprar lista
          pronta, sem spam automático e sem promessa de venda.
        </p>
        <ul>
          <li>Pedido sob consulta, com cotação por e-mail e WhatsApp e Pix avulso.</li>
          <li>
            <strong>Assinante ganha 1 geração de teste gratuita</strong> de 20 leads.
          </li>
          <li>Quem aborda é você, com a mensagem pronta para revisar.</li>
        </ul>
        {eligibility?.freeTestAvailable && (
          <p className="lead-request-badge">
            Sua geração de teste gratuita está disponível: marque a opção no formulário.
          </p>
        )}
        {eligibility?.freeTestUsed && (
          <p className="lead-request-badge">
            Sua geração de teste gratuita já foi usada — os próximos pedidos são sob consulta.
          </p>
        )}
        {eligibility && !eligibility.isPaidSubscriber && (
          <p className="lead-request-badge">
            A geração de teste gratuita é para assinantes com plano pago ativo. Você já pode pedir
            sob consulta.
          </p>
        )}
      </div>

      {confirmation ? (
        <div className="lead-request-confirmation" role="status">
          <strong>Pedido recebido ✅</strong>
          <p>{confirmation}</p>
        </div>
      ) : (
        <form className="lead-request-form" onSubmit={handleSubmit}>
          <label>
            Segmento que você procura
            <input
              required
              minLength={2}
              maxLength={120}
              placeholder="Ex.: clínicas de estética"
              value={segment}
              onChange={(event) => setSegment(event.target.value)}
            />
          </label>
          <label>
            Cidade / região
            <input
              required
              minLength={2}
              maxLength={120}
              placeholder="Ex.: Santos/SP e região"
              value={city}
              onChange={(event) => setCity(event.target.value)}
            />
          </label>
          <label>
            Cargo de quem decide
            <input
              required
              minLength={2}
              maxLength={120}
              placeholder="Ex.: sócio, proprietário, diretor"
              value={decisionRole}
              onChange={(event) => setDecisionRole(event.target.value)}
            />
          </label>
          <label>
            Quantidade de leads
            <select
              value={useFreeTest ? (eligibility?.freeTestQuantity ?? 20) : quantity}
              disabled={useFreeTest}
              onChange={(event) => setQuantity(Number(event.target.value))}
            >
              <option value={20}>20 leads</option>
              <option value={50}>50 leads</option>
              <option value={100}>100 leads</option>
            </select>
          </label>
          <label className="lead-request-wide">
            O que você vende? (sua oferta)
            <textarea
              required
              minLength={3}
              maxLength={500}
              rows={3}
              placeholder="Ex.: faço social media para clínicas e quero oferecer o primeiro mês"
              value={offer}
              onChange={(event) => setOffer(event.target.value)}
            />
          </label>
          <label>
            Seu nome
            <input
              required
              minLength={2}
              maxLength={120}
              autoComplete="name"
              value={contactName}
              onChange={(event) => setContactName(event.target.value)}
            />
          </label>
          <label>
            E-mail
            <input
              required
              type="email"
              maxLength={200}
              autoComplete="email"
              value={contactEmail}
              onChange={(event) => setContactEmail(event.target.value)}
            />
          </label>
          <label>
            WhatsApp com DDD
            <input
              required
              type="tel"
              maxLength={30}
              autoComplete="tel"
              placeholder="(13) 99999-9999"
              value={contactWhatsapp}
              onChange={(event) => setContactWhatsapp(event.target.value)}
            />
          </label>
          {eligibility?.freeTestAvailable && (
            <label className="lead-request-check lead-request-wide">
              <input
                type="checkbox"
                checked={useFreeTest}
                onChange={(event) => setUseFreeTest(event.target.checked)}
              />
              Usar minha geração de teste gratuita de {eligibility.freeTestQuantity} leads
            </label>
          )}
          {error && (
            <p className="lead-request-error lead-request-wide" role="alert">
              {error}
            </p>
          )}
          <button className="button button-primary lead-request-wide" type="submit" disabled={submitting}>
            {submitting
              ? "Enviando pedido..."
              : useFreeTest
                ? "Pedir minha geração de teste grátis"
                : "Pedir leads sob consulta"}
          </button>
          <small className="lead-request-wide">
            Entrega em até 1 dia útil após a confirmação. Pedidos sob consulta recebem cotação
            antes, com pagamento por Pix avulso. Use os leads com responsabilidade: aborde de
            forma personalizada e respeite quem pedir para não ser contatado.
          </small>
        </form>
      )}
    </section>
  );
}
