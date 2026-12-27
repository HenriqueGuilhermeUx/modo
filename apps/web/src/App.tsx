import { nicheLabels, type DiagnosticJob, type Niche } from "@modo/contracts";
import { type FormEvent, useEffect, useState } from "react";
import { createDiagnostic, getDiagnostic } from "./api";

const DIAGNOSTIC_CACHE_KEY = "modo.lastDiagnostic";

const nicheIcons: Record<Niche, string> = {
  saude_estetica: "✦",
  servicos_profissionais: "◫",
  imoveis: "⌂",
  varejo: "◇",
  educacao: "△",
  creator: "◎",
  outro: "+",
};

const stageCopy: Record<DiagnosticJob["stage"], string> = {
  queued: "Organizando sua análise...",
  validating: "Validando o contexto da marca...",
  extracting: "Lendo produtos, serviços e posicionamento...",
  structuring: "Encontrando o ponto com maior potencial...",
  generating: "Preparando uma direção e uma campanha...",
  completed: "Diagnóstico pronto.",
  failed: "Não foi possível concluir.",
};

type PricingPlan = {
  slug: "start" | "presenca" | "agency_professional";
  name: string;
  price: string;
  audience: string;
  description: string;
  limits: string[];
  cta: string;
  featured?: boolean;
  /** Quando presente, o botão leva a esta página em vez de iniciar o checkout direto. */
  href?: string;
};

const pricingPlans: PricingPlan[] = [
  {
    slug: "start",
    name: "MODO Essencial",
    price: "97",
    audience: "Para o profissional liberal que está começando.",
    description: "Seu plano da semana pronto, com 3 posts por semana para manter a constância.",
    limits: [
      "1 marca",
      "≈ 1 semana completa por semana",
      "12 peças por mês",
      "1 Reel por mês",
      "Conteúdo para 2 redes",
    ],
    cta: "Começar com o Essencial",
  },
  {
    slug: "presenca",
    name: "MODO Presença",
    price: "197",
    audience: "Para o pequeno negócio que quer constância.",
    description:
      "Toda segunda, a semana pronta: posts e Reels com a sua cara. Você aprova no celular.",
    limits: [
      "1 marca",
      "≈ 1 semana completa toda semana",
      "24 peças por mês",
      "4 Reels por mês",
      "Conteúdo para 4 redes",
      "Relatório mensal do que funcionou",
    ],
    cta: "Ativar MODO Presença",
    featured: true,
  },
  {
    slug: "agency_professional",
    name: "MODO Agência",
    price: "397",
    audience: "Para publicitários e criadores freelancers que atendem vários clientes.",
    description: "Apoio, gestão e criação para cada cliente que você atende, com aprovação por link e vários usuários.",
    limits: [
      "5 marcas incluídas",
      "≈ 1 semana completa por cliente",
      "Tudo do Presença por marca",
      "Aprovação do cliente por link",
      "Vários usuários",
      "Até 20 carrosséis por mês na conta",
      "Marca extra: R$ 59/mês",
    ],
    cta: "Conhecer o plano Agência",
    href: "/agency#planos",
  },
];


const Logo = () => <img className="logo" src="/logo.svg" alt="MODO" />;

export default function App() {
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [instagramHandle, setInstagramHandle] = useState("");
  const [niche, setNiche] = useState<Niche>("servicos_profissionais");
  const [job, setJob] = useState<DiagnosticJob | null>(null);
  const [error, setError] = useState("");
  const result = job?.result;

  useEffect(() => {
    try {
      const cached = window.sessionStorage.getItem(DIAGNOSTIC_CACHE_KEY);
      if (!cached) return;
      const restored = JSON.parse(cached) as DiagnosticJob;
      if (restored.status === "completed" && restored.result) setJob(restored);
    } catch {
      window.sessionStorage.removeItem(DIAGNOSTIC_CACHE_KEY);
    }
  }, []);

  function revealResult() {
    window.setTimeout(
      () =>
        document
          .getElementById("modo-impact-result-root")
          ?.scrollIntoView({ behavior: "smooth", block: "start" }),
      220,
    );
  }

  async function handleDiagnostic(event: FormEvent) {
    event.preventDefault();
    setError("");
    window.sessionStorage.removeItem(DIAGNOSTIC_CACHE_KEY);
    setJob({
      id: "temporary",
      status: "processing",
      progress: 3,
      stage: "queued",
      createdAt: new Date().toISOString(),
    });
    try {
      const normalizedUrl = /^https?:\/\//i.test(websiteUrl) ? websiteUrl : `https://${websiteUrl}`;
      const created = await createDiagnostic({ websiteUrl: normalizedUrl, niche, instagramHandle });
      for (let attempt = 0; attempt < 70; attempt += 1) {
        const current = await getDiagnostic(created.id);
        setJob(current);
        if (current.status === "completed") {
          if (!current.result)
            throw new Error("A análise terminou sem um resultado utilizável. Tente novamente.");
          window.sessionStorage.setItem(DIAGNOSTIC_CACHE_KEY, JSON.stringify(current));
          revealResult();
          return;
        }
        if (current.status === "failed")
          throw new Error(current.error || "Não foi possível concluir o diagnóstico.");
        await new Promise((resolve) => setTimeout(resolve, 900));
      }
      throw new Error(
        "A análise está levando mais tempo que o esperado. Tente novamente em instantes.",
      );
    } catch (caught) {
      setJob(null);
      setError(caught instanceof Error ? caught.message : "Não foi possível gerar o diagnóstico.");
    }
  }

  function activatePlan(planSlug: PricingPlan["slug"] = "presenca") {
    window.sessionStorage.setItem("modo.selectedPlan", planSlug);
    window.location.href = "/app";
  }

  return (
    <div className="site-shell fishing-landing">
      <header className="header container fishing-header">
        <a href="#top">
          <Logo />
        </a>
        <nav className="nav">
          <a href="#como-funciona">Como funciona</a>
          <a href="#planos">Planos</a>
          <a href="/agency">Para freelancers e criadores</a>
        </nav>
        <div className="header-actions">
          <a className="header-login" href="/app">
            Entrar
          </a>
          <a className="button button-small button-primary" href="/app">
            Testar grátis
          </a>
        </div>
      </header>

      <main id="top">
        <section className="fishing-hero container">
          <div className="fishing-hero-copy">
            <div className="eyebrow">
              <span /> Para quem vende serviço e faz o próprio marketing
            </div>
            <h1>
              Sua semana de marketing <strong>pronta em 15 minutos.</strong>
            </h1>
            <p>
              A MODO aprende como a sua marca fala, planeja a semana e cria posts, carrosséis e
              Reels com a sua cara. Você revisa, aprova e publica.
            </p>
            <div className="hero-actions">
              <a className="button button-primary" href="/app">
                Testar 7 dias grátis, sem cartão ↗
              </a>
              <a className="text-link" href="#diagnostico">
                ou analise seu Instagram grátis
              </a>
            </div>
            <div className="hero-proof">
              <span>Sem cartão</span>
              <span>Em português</span>
              <span>Nada sai sem a sua aprovação</span>
            </div>
          </div>
          <div
            className="fishing-transformation"
            aria-label="Exemplo de semana preparada pela MODO"
          >
            <div className="fishing-input-card">
              <small>VOCÊ CONTA UMA VEZ</small>
              <strong>
                “Clínica de estética. Atendo mulheres de 30 a 50 anos. Tom acolhedor.”
              </strong>
            </div>
            <div className="fishing-arrow">↓</div>
            <div className="fishing-output-card">
              <div>
                <span>SEGUNDA</span>
                <strong>Carrossel: 3 sinais de que sua pele pede hidratação</strong>
                <small>Pronto para revisar</small>
              </div>
              <div>
                <span>QUARTA</span>
                <strong>Post: o que acontece na primeira consulta</strong>
                <small>Pronto para revisar</small>
              </div>
              <div>
                <span>SEXTA</span>
                <strong>Reel de 30 s com narração e legenda</strong>
                <small>MP4 pronto</small>
              </div>
            </div>
            <p>Exemplo de semana. A sua sai do seu negócio, do seu público e do seu tom.</p>
          </div>
        </section>

        <section className="diagnostic-section fishing-diagnostic" id="diagnostico">
          {result && (
            <div className="container diagnostic-ready">
              <div>
                <span>✓</span>
                <div>
                  <strong>Seu diagnóstico está pronto.</strong>
                  <p>Encontramos o ponto mais forte da sua marca e as primeiras ideias.</p>
                </div>
              </div>
              <button
                type="button"
                className="button button-small button-primary"
                onClick={revealResult}
              >
                Ver resultado
              </button>
            </div>
          )}
          <div className="container diagnostic-grid">
            <div className="diagnostic-intro">
              <div className="section-kicker">MODO SCAN · GRÁTIS</div>
              <h2>
                Veja em 1 minuto <strong>o que a MODO faria pela sua marca.</strong>
              </h2>
              <p>
                Cole o endereço do seu site e escolha o seu segmento. A MODO lê a página e mostra
                por onde começar, antes de pedir qualquer contato.
              </p>
              <ul className="check-list">
                <li>Leitura real do seu site</li>
                <li>O ponto mais forte da sua marca</li>
                <li>O primeiro movimento recomendado</li>
                <li>Ideias de conteúdo para começar</li>
              </ul>
            </div>
            <form className="diagnostic-form" onSubmit={handleDiagnostic}>
              <label>
                Site ou página profissional
                <input
                  type="text"
                  inputMode="url"
                  placeholder="www.seunegocio.com.br"
                  value={websiteUrl}
                  onChange={(event) => setWebsiteUrl(event.target.value)}
                  required
                />
              </label>
              <label>
                Instagram <span>(opcional)</span>
                <input
                  type="text"
                  placeholder="@seuperfil"
                  value={instagramHandle}
                  onChange={(event) => setInstagramHandle(event.target.value)}
                />
              </label>
              <fieldset>
                <legend>Qual é o seu segmento?</legend>
                <div className="niche-grid">
                  {(Object.keys(nicheLabels) as Niche[]).map((key) => (
                    <button
                      className={niche === key ? "niche active" : "niche"}
                      type="button"
                      key={key}
                      onClick={() => setNiche(key)}
                    >
                      <span>{nicheIcons[key]}</span>
                      {nicheLabels[key]}
                    </button>
                  ))}
                </div>
              </fieldset>
              <button
                className="button button-primary button-full"
                disabled={job?.status === "processing"}
              >
                {job?.status === "processing"
                  ? "Lendo sua marca..."
                  : result
                    ? "Analisar novamente"
                    : "Analisar minha marca"}{" "}
                <span>↗</span>
              </button>
              <small className="form-note">Grátis e sem cadastro. Nada é publicado.</small>
              {error && (
                <div className="form-error">
                  <strong>Não conseguimos exibir a análise.</strong>
                  <span>{error}</span>
                </div>
              )}
            </form>
          </div>
        </section>

        {job?.status === "processing" && (
          <section className="processing container">
            <div className="processing-card">
              <div className="scan-animation">
                <span />
                <span />
                <span />
              </div>
              <div>
                <div className="section-kicker">ANÁLISE EM ANDAMENTO</div>
                <h2>{stageCopy[job.stage]}</h2>
                <p>
                  A MODO está procurando o que é específico da sua marca — não uma frase que
                  serviria para qualquer empresa.
                </p>
                <div className="large-progress">
                  <span style={{ width: `${job.progress}%` }} />
                </div>
                <small>{job.progress}% concluído</small>
              </div>
            </div>
          </section>
        )}

        <section className="how-section fishing-how container" id="como-funciona">
          <div className="fishing-section-heading centered">
            <div className="section-kicker">COMO FUNCIONA</div>
            <h2>
              Você conta sobre a marca uma vez. <strong>Toda semana, o resto chega pronto.</strong>
            </h2>
          </div>
          <div className="fishing-flow-grid">
            <article>
              <span>01</span>
              <h3>Conte sobre a sua marca</h3>
              <p>Negócio, público, oferta e tom, uma vez só. Leva uns 10 minutos.</p>
            </article>
            <article>
              <span>02</span>
              <h3>Receba a semana pronta</h3>
              <p>O que postar, por quê e as peças feitas: posts, carrosséis e Reels.</p>
            </article>
            <article>
              <span>03</span>
              <h3>Aprove, baixe e publique</h3>
              <p>
                Peça ajustes em uma frase, baixe as peças e poste em 1 minuto por peça. Nada sai
                sem a sua aprovação; a publicação direta está em liberação pela Meta.
              </p>
            </article>
          </div>
        </section>





        <section className="pricing-section fishing-pricing" id="planos">
          <div className="container">
            <div className="pricing-heading">
              <div className="section-kicker">PLANOS</div>
              <h2>Escolha o seu ritmo de publicação.</h2>
              <p>Todos incluem a semana pronta, a memória da sua marca e a revisão. Teste de 7 dias, sem cartão, com 3 créditos gratuitos para conhecer.</p>
            </div>
            <div className="pricing-grid fishing-pricing-grid">
              {pricingPlans.map((plan) => (
                <article
                  className={plan.featured ? "pricing-card featured" : "pricing-card"}
                  key={plan.slug}
                >
                  {plan.featured && <div className="pricing-badge">MAIS ESCOLHIDO</div>}
                  <div className="pricing-card-head">
                    <h3>{plan.name}</h3>
                    <p>{plan.audience}</p>
                  </div>
                  <div className="pricing-price">
                    <div>
                      <span>R$</span>
                      <strong>{plan.price}</strong>
                      <b>/mês</b>
                    </div>
                  </div>
                  <p className="pricing-description">{plan.description}</p>
                  <ul className="pricing-limits">
                    {plan.limits.map((limit) => (
                      <li key={limit}>{limit}</li>
                    ))}
                  </ul>
                  <button
                    className={
                      plan.featured
                        ? "button button-primary button-full"
                        : "button button-outline button-full"
                    }
                    onClick={() =>
                      plan.href ? (window.location.href = plan.href) : activatePlan(plan.slug)
                    }
                  >
                    {plan.cta} ↗
                  </button>
                </article>
              ))}
            </div>
            <p className="fishing-business-note">
              Publicação direta no Instagram e no Facebook em liberação pela Meta. Até lá, você
              baixa as peças e posta em 1 minuto. Reel extra por R$ 19, contratado com o nosso time.
            </p>
          </div>
        </section>

        <section className="fishing-faq container">
          <div className="fishing-section-heading">
            <div className="section-kicker">DÚVIDAS</div>
            <h2>Você não precisa chegar pronto.</h2>
          </div>
          <div className="fishing-faq-grid">
            <details>
              <summary>Preciso saber marketing?</summary>
              <p>Não. A MODO decide o que postar e explica por quê. Você só revisa e aprova.</p>
            </details>
            <details>
              <summary>A MODO publica sozinha?</summary>
              <p>
                Nunca sem a sua aprovação. Hoje você baixa as peças e posta em 1 minuto. A
                publicação direta no Instagram e no Facebook está em liberação pela Meta.
              </p>
            </details>
            <details>
              <summary>O teste exige cartão?</summary>
              <p>Não. São 7 dias de teste, com 3 créditos gratuitos e 1 marca, sem cartão, para ver o resultado com a sua marca.</p>
            </details>
            <details>
              <summary>Posso cancelar quando quiser?</summary>
              <p>Sim. A assinatura é mensal, sem fidelidade.</p>
            </details>
          </div>
        </section>

      </main>

      <footer className="footer container fishing-footer">
        <Logo />
        <p>A semana de marketing pronta para quem vende serviço e faz o próprio marketing.</p>
        <div>
          <a href="#diagnostico">Analisar minha marca</a>
          <a href="#como-funciona">Como funciona</a>
          <a href="#planos">Planos</a>
          <a href="/agency">Para freelancers e criadores</a>
          <a href="/termos-de-uso">Termos de Uso</a>
          <a href="/politica-de-privacidade">Política de Privacidade</a>
          <a href="mailto:corporate@alternativeventures.com.br">Contato</a>
        </div>
        <div className="footer-company">
          <strong>Uma solução da Alternative Ventures</strong>
          <span>CNPJ 61.920.356/0001-38</span>
          <span>© {new Date().getFullYear()} MODO. Todos os direitos reservados.</span>
        </div>
      </footer>
    </div>
  );
}
