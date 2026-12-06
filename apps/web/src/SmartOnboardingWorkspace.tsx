import { nicheLabels, type Dashboard, type Niche } from "@modo/contracts";
import type { BrandScanResult } from "@modo/contracts/brand-scan";
import type { CreativeChannel } from "@modo/contracts/creative-intelligence";
import type { BrandFoundation } from "@modo/contracts/strategy-network";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { createBrand, getDashboard, getSessionToken } from "./api";
import { trackActivationEvent } from "./activation-api";
import { scanBrandUrl } from "./brand-scan-api";
import { generateCreativePlan, saveCreativeProfile } from "./director-api";
import { saveBrandFoundation } from "./strategy-network-api";

// Só as redes onde a MODO publica. O resto confunde quem está começando.
const channelOptions: Array<{ id: CreativeChannel; name: string }> = [
  { id: "instagram", name: "Instagram" },
  { id: "facebook", name: "Facebook" },
  { id: "linkedin", name: "LinkedIn" },
];

// Objetivos em linguagem do dono do negócio (os ids seguem os do Diretor).
const objectiveOptions = [
  ["leads", "Atrair clientes novos"],
  ["sales", "Vender mais para quem já me conhece"],
  ["authority", "Ficar mais conhecido"],
  ["educate", "Explicar melhor o que eu faço"],
] as const;

function splitItems(value: string) {
  return value
    .split(/\n|,/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 2);
}
function normalizeOptionalUrl(value: string) {
  const trimmed = value.trim();
  return !trimmed || /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}
function objectivesFromScan(priorities: string[]) {
  const text = priorities.join(" ").toLowerCase();
  const values = new Set<string>();
  if (/lead|oportun|demanda|contato|orçamento/.test(text)) values.add("leads");
  if (/vend|convers|oferta|receita/.test(text)) values.add("sales");
  if (/autoridade|referência|posicion/.test(text)) values.add("authority");
  if (/educ|ensinar|dúvida/.test(text)) values.add("educate");
  if (/human|bastidor|pessoa|história/.test(text)) values.add("humanize");
  return values.size ? [...values] : ["authority"];
}

export default function SmartOnboardingWorkspace() {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [error, setError] = useState("");
  const [scanUrl, setScanUrl] = useState("");
  const [scanResult, setScanResult] = useState<BrandScanResult | null>(null);
  const [foundation, setFoundation] = useState<BrandFoundation | null>(null);
  const [brandId, setBrandId] = useState("");
  const [brandName, setBrandName] = useState("");
  const [brandWebsite, setBrandWebsite] = useState("");
  const [brandInstagram, setBrandInstagram] = useState("");
  const [brandNiche, setBrandNiche] = useState<Niche>("servicos_profissionais");
  const [objectives, setObjectives] = useState<string[]>(["leads"]);
  const [channels, setChannels] = useState<CreativeChannel[]>(["instagram", "facebook"]);
  const [people] = useState("");
  const [comfortableOnCamera, setComfortableOnCamera] = useState(false);
  const [weeklyMinutes] = useState(30);
  const [locations] = useState("");
  const [offers, setOffers] = useState("");
  const [proof, setProof] = useState("");
  const [questions, setQuestions] = useState("");
  const [notes, setNotes] = useState("");

  useEffect(() => {
    if (!getSessionToken()) {
      window.location.href = "/app";
      return;
    }
    void trackActivationEvent("onboarding_started").catch(() => undefined);
    getDashboard()
      .then((current) => {
        setDashboard(current);
        const brand = current.brands[0];
        if (brand) {
          setBrandId(brand.id);
          setBrandName(brand.name);
          setBrandWebsite(brand.websiteUrl);
          setBrandInstagram(brand.instagramHandle);
          setBrandNiche(brand.niche);
          setStep(2);
        }
      })
      .catch((caught) =>
        setError(
          caught instanceof Error ? caught.message : "Não foi possível iniciar o onboarding.",
        ),
      )
      .finally(() => setLoading(false));
  }, []);

  const progressStep = Math.min(step + 1, 3);
  const progress = Math.round((progressStep / 3) * 100);
  const selectedBrand = useMemo(
    () => dashboard?.brands.find((brand) => brand.id === brandId),
    [dashboard, brandId],
  );

  function chooseObjective(id: string) {
    setObjectives([id]);
  }
  function toggleChannel(id: CreativeChannel) {
    setChannels((current) =>
      current.includes(id)
        ? current.length === 1
          ? current
          : current.filter((item) => item !== id)
        : current.length >= 6
          ? current
          : [...current, id],
    );
  }

  async function handleScan(event: FormEvent) {
    event.preventDefault();
    if (!scanUrl.trim()) return;
    setScanning(true);
    setError("");
    try {
      const result = await scanBrandUrl(scanUrl);
      setScanResult(result);
      setFoundation(result.foundation);
      setBrandName(result.brand.name);
      setBrandWebsite(result.brand.websiteUrl);
      setBrandInstagram(result.brand.instagramHandle);
      setBrandNiche(result.brand.niche);
      setOffers(result.suggestedProfile.productsOrServicesToShow.join("\n"));
      setProof(result.suggestedProfile.proofAvailable.join("\n"));
      setQuestions(result.suggestedProfile.recurringQuestions.join("\n"));
      setNotes(
        result.suggestedProfile.prohibitedTopics.length
          ? `Validar antes de usar:\n${result.suggestedProfile.prohibitedTopics.join("\n")}`
          : "",
      );
      const suggestedChannels = result.suggestedProfile.preferredChannels
        .filter((id) => channelOptions.some((option) => option.id === id))
        .slice(0, 6);
      if (suggestedChannels.length) setChannels(suggestedChannels);
      setObjectives(
        objectivesFromScan(result.suggestedProfile.suggestedPriorities)
          .filter((id) => objectiveOptions.some(([key]) => key === id))
          .slice(0, 1)
          .concat("leads")
          .slice(0, 1),
      );
      setStep(1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível analisar este link.");
    } finally {
      setScanning(false);
    }
  }

  async function saveBrand() {
    setSaving(true);
    setError("");
    try {
      const brand = await createBrand({
        name: brandName,
        websiteUrl: normalizeOptionalUrl(brandWebsite),
        instagramHandle: brandInstagram,
        niche: brandNiche,
      });
      if (foundation) await saveBrandFoundation({ brandId: brand.id, foundation, status: "draft" });
      // Salva já os produtos/serviços confirmados: quem para depois da Base não perde
      // o dado mais concreto da marca (a criação usa isso para não ficar genérica).
      const offerItems = splitItems(offers);
      if (offerItems.length || scanResult) {
        await saveCreativeProfile({
          brandId: brand.id,
          productsOrServicesToShow: offerItems,
          currentPriorities: (scanResult?.suggestedProfile.suggestedPriorities || []).slice(0, 15),
          prohibitedTopics: scanResult?.suggestedProfile.prohibitedTopics || [],
        }).catch(() => undefined);
      }
      const current = await getDashboard();
      setDashboard(current);
      setBrandId(brand.id);
      setStep(2);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível salvar a marca.");
    } finally {
      setSaving(false);
    }
  }
  async function handleManualBrand(event: FormEvent) {
    event.preventDefault();
    await saveBrand();
  }

  async function finishOnboarding() {
    if (!brandId) return;
    setSaving(true);
    setError("");
    try {
      const peopleAvailable = splitItems(people);
      if (foundation) {
        await saveBrandFoundation({
          brandId,
          foundation: {
            ...foundation,
            humanPresence: {
              ...foundation.humanPresence,
              spokespersons: peopleAvailable.length
                ? peopleAvailable
                : foundation.humanPresence.spokespersons,
              cameraAvailability: comfortableOnCamera
                ? peopleAvailable.length
                  ? "high"
                  : "medium"
                : "none",
              notes: notes || foundation.humanPresence.notes,
            },
          },
          status: "draft",
        });
      }
      const objectiveTitles = objectives.flatMap((id) => {
        const found = objectiveOptions.find(([key]) => key === id);
        return found ? [found[1]] : [];
      });
      await saveCreativeProfile({
        brandId,
        peopleAvailable,
        comfortableOnCamera,
        weeklyMinutesAvailable: weeklyMinutes,
        locations: splitItems(locations),
        productsOrServicesToShow: splitItems(offers),
        proofAvailable: splitItems(proof),
        recurringQuestions: splitItems(questions),
        currentPriorities: [
          ...objectiveTitles,
          ...(scanResult?.suggestedProfile.suggestedPriorities || []),
        ].slice(0, 15),
        prohibitedTopics: scanResult?.suggestedProfile.prohibitedTopics || [],
        preferredChannels: channels,
        notes,
      });
      await generateCreativePlan(brandId);
      await trackActivationEvent("onboarding_completed", {
        brandId,
        source: scanResult?.sourceType || "manual",
        objectives: objectives.length,
        channels: channels.length,
        weeklyMinutes,
      }).catch(() => undefined);
      if (dashboard)
        window.localStorage.setItem(
          `modo.onboardingCompleted:${dashboard.organization.id}`,
          "true",
        );
      // Quem acabou de montar a semana cai direto nela.
      window.location.href = "/app/week";
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Não foi possível concluir o onboarding.",
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading || !dashboard)
    return (
      <main className="portal-loading">
        <img src="/logo.svg" alt="MODO" />
        <div className="portal-spinner" />
        <p>Preparando seus primeiros passos...</p>
        {error && <div className="portal-error">{error}</div>}
      </main>
    );

  return (
    <div className="onboarding-shell">
      <header className="onboarding-topbar">
        <a href="/">
          <img src="/logo.svg" alt="MODO" />
        </a>
        <div>
          <span>Primeiros passos</span>
          <a href="/app">Sair do onboarding</a>
        </div>
      </header>
      <main className="onboarding-main">
        <aside className="onboarding-aside">
          <div className="section-kicker">PRIMEIROS PASSOS</div>
          <h1>Em 3 passos, sua primeira semana de posts.</h1>
          <p>Leva uns 5 minutos. Você pode mudar tudo depois.</p>
          <div className="onboarding-progress">
            <span style={{ width: `${progress}%` }} />
          </div>
          <small>Passo {progressStep} de 3</small>
          <div className="onboarding-promise">
            <span className={step === 0 ? "current" : ""}>1. Mostre sua empresa</span>
            <span className={step === 1 ? "current" : ""}>2. Confira o que entendemos</span>
            <span className={step === 2 ? "current" : ""}>3. Duas perguntas rápidas</span>
          </div>
        </aside>
        <section className="onboarding-card">
          {error && <div className="portal-error">{error}</div>}

          {step === 0 && !manualMode && (
            <form onSubmit={handleScan} className="onboarding-scan">
              <div className="onboarding-heading">
                <small>PASSO 1</small>
                <h2>Qual é o site ou o Instagram da sua empresa?</h2>
                <p>A MODO lê e resume para você. Nada é salvo sem você conferir.</p>
              </div>
              <div className="scan-input-row">
                <input
                  value={scanUrl}
                  onChange={(event) => setScanUrl(event.target.value)}
                  placeholder="Ex.: suaempresa.com.br ou @suaempresa"
                  autoFocus
                />
                <button className="button button-primary" disabled={scanning || !scanUrl.trim()}>
                  {scanning ? "Lendo..." : "Continuar"}
                </button>
              </div>
              {scanning && (
                <div className="scan-progress-card">
                  <div className="portal-spinner" />
                  <div>
                    <strong>Lendo sua empresa...</strong>
                    <span>Leva uns 30 segundos. Não feche esta página.</span>
                  </div>
                </div>
              )}
              <button
                type="button"
                className="onboarding-manual-link"
                onClick={() => {
                  setManualMode(true);
                  setError("");
                }}
              >
                Não tenho site nem Instagram — vou preencher
              </button>
            </form>
          )}

          {step === 0 && manualMode && (
            <form onSubmit={handleManualBrand} className="onboarding-form">
              <div className="onboarding-heading">
                <small>PASSO 1</small>
                <h2>Conte o básico da sua empresa.</h2>
              </div>
              <label>
                Nome da empresa
                <input value={brandName} onChange={(e) => setBrandName(e.target.value)} required />
              </label>
              <label>
                O que você vende?
                <textarea
                  value={offers}
                  onChange={(e) => setOffers(e.target.value)}
                  placeholder="Ex.: limpeza de pele, botox, peeling"
                />
              </label>
              <label>
                Tipo de negócio
                <select value={brandNiche} onChange={(e) => setBrandNiche(e.target.value as Niche)}>
                  {(Object.keys(nicheLabels) as Niche[]).map((niche) => (
                    <option key={niche} value={niche}>
                      {nicheLabels[niche]}
                    </option>
                  ))}
                </select>
              </label>
              <div className="onboarding-actions">
                <button
                  type="button"
                  className="button button-outline"
                  onClick={() => setManualMode(false)}
                >
                  Voltar
                </button>
                <button className="button button-primary" disabled={saving}>
                  {saving ? "Salvando..." : "Continuar"}
                </button>
              </div>
            </form>
          )}

          {step === 1 && scanResult && foundation && (
            <div className="scan-confirmation">
              <div className="onboarding-heading">
                <small>PASSO 2</small>
                <h2>Foi isso que entendemos da {brandName || "sua empresa"}.</h2>
                <p>Está certo? Se algo estiver errado, é só apagar e escrever do seu jeito.</p>
              </div>
              <div className="onboarding-form scan-edit-grid">
                <label>
                  Nome da empresa
                  <input value={brandName} onChange={(e) => setBrandName(e.target.value)} />
                </label>
                <label>
                  O que você vende?
                  <textarea value={offers} onChange={(e) => setOffers(e.target.value)} />
                </label>
                <label>
                  Para quem você vende?
                  <textarea
                    value={foundation.audience.priority}
                    onChange={(e) =>
                      setFoundation({
                        ...foundation,
                        audience: { ...foundation.audience, priority: e.target.value },
                      })
                    }
                  />
                </label>
                <label>
                  Por que os clientes escolhem você?
                  <textarea
                    value={foundation.positioning.differentiator}
                    onChange={(e) =>
                      setFoundation({
                        ...foundation,
                        positioning: { ...foundation.positioning, differentiator: e.target.value },
                      })
                    }
                  />
                </label>
                <label>
                  Jeito de falar com o cliente
                  <input
                    value={foundation.personality.tone}
                    placeholder="Ex.: próximo e acolhedor"
                    onChange={(e) =>
                      setFoundation({
                        ...foundation,
                        personality: { ...foundation.personality, tone: e.target.value },
                      })
                    }
                  />
                </label>
                <label>
                  Tipo de negócio
                  <select
                    value={brandNiche}
                    onChange={(e) => setBrandNiche(e.target.value as Niche)}
                  >
                    {(Object.keys(nicheLabels) as Niche[]).map((niche) => (
                      <option key={niche} value={niche}>
                        {nicheLabels[niche]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="onboarding-actions">
                <button
                  className="button button-outline"
                  onClick={() => {
                    setStep(0);
                    setScanResult(null);
                    setFoundation(null);
                  }}
                >
                  Usar outro endereço
                </button>
                <button
                  className="button button-primary"
                  disabled={saving || !brandName.trim()}
                  onClick={() => void saveBrand()}
                >
                  {saving ? "Salvando..." : "Está certo, continuar"}
                </button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div>
              <div className="onboarding-heading">
                <small>PASSO 3</small>
                <h2>Duas perguntas e pronto.</h2>
              </div>
              <strong className="onboarding-mini-title">
                1. O que você mais quer agora? (escolha uma)
              </strong>
              <div className="onboarding-choice-grid compact">
                {objectiveOptions.map(([id, title]) => (
                  <button
                    type="button"
                    className={objectives.includes(id) ? "selected" : ""}
                    key={id}
                    onClick={() => chooseObjective(id)}
                  >
                    <strong>{title}</strong>
                  </button>
                ))}
              </div>
              <strong className="onboarding-mini-title">2. Onde você quer postar?</strong>
              <div className="onboarding-channel-grid compact">
                {channelOptions.map((item) => (
                  <button
                    type="button"
                    className={channels.includes(item.id) ? "selected" : ""}
                    key={item.id}
                    onClick={() => toggleChannel(item.id)}
                  >
                    <strong>{item.name}</strong>
                  </button>
                ))}
              </div>
              <div className="onboarding-form onboarding-reality">
                <label className="camera-choice">
                  <span>Você topa aparecer em vídeo de vez em quando?</span>
                  <div>
                    <button
                      type="button"
                      className={comfortableOnCamera ? "selected" : ""}
                      onClick={() => setComfortableOnCamera(true)}
                    >
                      Sim
                    </button>
                    <button
                      type="button"
                      className={!comfortableOnCamera ? "selected" : ""}
                      onClick={() => setComfortableOnCamera(false)}
                    >
                      Prefiro não
                    </button>
                  </div>
                </label>
              </div>
              <div className="onboarding-summary">
                <strong>
                  A MODO vai montar a primeira semana de posts da{" "}
                  {selectedBrand?.name || brandName || "sua empresa"}.
                </strong>
                <p>Você revisa tudo antes de qualquer coisa ser publicada.</p>
              </div>
              <div className="onboarding-actions">
                <span />
                <button
                  className="button button-primary"
                  disabled={saving || !objectives.length || !channels.length}
                  onClick={() => void finishOnboarding()}
                >
                  {saving ? "Montando sua semana..." : "Montar minha primeira semana"}
                </button>
              </div>
            </div>
          )}
        </section>
      </main>
      <footer className="onboarding-legal">MODO · Alternative Ventures</footer>
    </div>
  );
}
