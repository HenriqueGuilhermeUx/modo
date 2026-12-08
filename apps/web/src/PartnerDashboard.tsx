import {
  partnerSegmentLabels,
  partnerSpecialtyLabels,
  type MonthlyClientReport,
  type PartnerBrand,
  type PartnerInvite,
  type PartnerInviteList,
  type PartnerOverflowItem,
  type PartnerPayout,
  type PartnerProfile,
  type PartnerSegment,
  type PartnerSpecialty,
} from "@modo/contracts/marketplace";
import { type FormEvent, useEffect, useState } from "react";
import {
  createPartnerInvite,
  getPartnerMe,
  isMarketplaceNotReady,
  listPartnerBrands,
  listPartnerInvites,
  listPartnerMonthlyReports,
  listPartnerOverflow,
  listPartnerPayouts,
  marketplaceErrorMessage,
  resendPartnerInvite,
  updatePartnerAvailability,
  updatePartnerProfile,
} from "./partner-marketplace-api";

type Tab = "marcas" | "transbordo" | "convites" | "relatorios" | "repasse" | "perfil";

const TAB_LABELS: Record<Tab, string> = {
  marcas: "Minhas marcas",
  transbordo: "Caixa de transbordo",
  convites: "Convites",
  relatorios: "Relatório mensal",
  repasse: "Repasse",
  perfil: "Perfil e disponibilidade",
};

const LINK_STATUS_LABELS: Record<string, string> = {
  active: "Ativo",
  revoked: "Revogado",
  suspended: "Suspenso",
};

const OVERFLOW_STATUS_LABELS: Record<string, string> = {
  requested: "Recebido",
  triage: "Triagem",
  proposal: "Proposta",
  in_progress: "Em andamento",
  completed: "Concluído",
  declined: "Não disponível",
};

const INVITE_STATUS_LABELS: Record<string, string> = {
  sent: "Enviado",
  opened: "Aberto",
  accepted: "Aceito",
  declined: "Recusado",
  expired: "Expirado",
};

const ALL_SPECIALTIES = Object.keys(partnerSpecialtyLabels) as PartnerSpecialty[];
const ALL_SEGMENTS = Object.keys(partnerSegmentLabels) as PartnerSegment[];

function formatMoney(cents: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleDateString("pt-BR");
}

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export default function PartnerDashboard() {
  const [tab, setTab] = useState<Tab>("marcas");
  const [profile, setProfile] = useState<PartnerProfile | null>(null);
  const [brands, setBrands] = useState<PartnerBrand[]>([]);
  const [overflow, setOverflow] = useState<PartnerOverflowItem[]>([]);
  const [invites, setInvites] = useState<PartnerInviteList | null>(null);
  const [payouts, setPayouts] = useState<PartnerPayout[]>([]);
  const [reports, setReports] = useState<MonthlyClientReport[]>([]);
  const [reportPeriod, setReportPeriod] = useState(currentMonth());
  const [loading, setLoading] = useState(true);
  const [notReady, setNotReady] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState("");

  // Convite
  const [inviteeName, setInviteeName] = useState("");
  const [inviteeEmail, setInviteeEmail] = useState("");
  const [inviteeWhatsapp, setInviteeWhatsapp] = useState("");
  const [inviteBrandId, setInviteBrandId] = useState("");
  const [createdInviteUrl, setCreatedInviteUrl] = useState("");

  // Perfil
  const [displayName, setDisplayName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [instagramUrl, setInstagramUrl] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [specialties, setSpecialties] = useState<PartnerSpecialty[]>([]);
  const [segments, setSegments] = useState<PartnerSegment[]>([]);
  const [maxBrands, setMaxBrands] = useState(5);
  const [acceptingNew, setAcceptingNew] = useState(true);

  async function loadReports(period: string) {
    try {
      setReports(await listPartnerMonthlyReports(period));
    } catch (caught) {
      if (isMarketplaceNotReady(caught)) setNotReady(true);
    }
  }

  async function load() {
    setLoading(true);
    setError("");
    const settled = await Promise.allSettled([
      getPartnerMe(),
      listPartnerBrands(),
      listPartnerOverflow(),
      listPartnerInvites(),
      listPartnerPayouts(),
    ]);
    const [profileResult, brandsResult, overflowResult, invitesResult, payoutsResult] = settled;
    if (profileResult.status === "fulfilled") {
      const next = profileResult.value;
      setProfile(next);
      setDisplayName(next.displayName);
      setCompanyName(next.companyName);
      setInstagramUrl(next.instagramUrl);
      setWebsiteUrl(next.websiteUrl);
      setSpecialties(next.specialties);
      setSegments(next.segments);
      setMaxBrands(next.maxBrands);
      setAcceptingNew(next.acceptingNew);
    }
    if (brandsResult.status === "fulfilled") setBrands(brandsResult.value);
    if (overflowResult.status === "fulfilled") setOverflow(overflowResult.value);
    if (invitesResult.status === "fulfilled") setInvites(invitesResult.value);
    if (payoutsResult.status === "fulfilled") setPayouts(payoutsResult.value);
    const failed = settled.filter((item) => item.status === "rejected");
    if (failed.length > 0) {
      const first = (failed[0] as PromiseRejectedResult).reason;
      if (isMarketplaceNotReady(first)) {
        setNotReady(true);
      } else {
        setError(marketplaceErrorMessage(first));
      }
    }
    setLoading(false);
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (tab === "relatorios") void loadReports(reportPeriod);
  }, [tab, reportPeriod]);

  async function handleInvite(event: FormEvent) {
    event.preventDefault();
    setBusy("invite");
    setError("");
    setSuccess("");
    setCreatedInviteUrl("");
    try {
      const created = await createPartnerInvite({
        inviteeName,
        inviteeEmail,
        inviteeWhatsapp,
        brandId: inviteBrandId || null,
      });
      setCreatedInviteUrl(created.inviteUrl);
      setInviteeName("");
      setInviteeEmail("");
      setInviteeWhatsapp("");
      setInviteBrandId("");
      setInvites(await listPartnerInvites());
      setSuccess("Convite criado. Envie o link ao cliente — ele expira em 7 dias.");
    } catch (caught) {
      setError(marketplaceErrorMessage(caught));
    } finally {
      setBusy("");
    }
  }

  async function handleResend(invite: PartnerInvite) {
    setBusy(invite.id);
    setError("");
    try {
      await resendPartnerInvite(invite.id);
      setInvites(await listPartnerInvites());
      setSuccess(`Convite para ${invite.inviteeName} reenviado.`);
    } catch (caught) {
      setError(marketplaceErrorMessage(caught));
    } finally {
      setBusy("");
    }
  }

  async function handleProfile(event: FormEvent) {
    event.preventDefault();
    setBusy("profile");
    setError("");
    setSuccess("");
    try {
      const updated = await updatePartnerProfile({
        displayName,
        companyName,
        instagramUrl,
        websiteUrl,
        specialties,
        segments,
      });
      await updatePartnerAvailability({ acceptingNew, maxBrands });
      setProfile(updated);
      setSuccess("Perfil e disponibilidade atualizados.");
    } catch (caught) {
      setError(marketplaceErrorMessage(caught));
    } finally {
      setBusy("");
    }
  }

  function toggleSpecialty(value: PartnerSpecialty) {
    setSpecialties((current) => {
      if (current.includes(value)) return current.filter((item) => item !== value);
      if (current.length >= 5) return current;
      return [...current, value];
    });
  }

  function toggleSegment(value: PartnerSegment) {
    setSegments((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
    );
  }

  if (loading) {
    return (
      <main className="mp-shell">
        <div className="portal-spinner" />
        <p>Abrindo seu painel de parceiro...</p>
      </main>
    );
  }

  const readOnly = profile?.subscriptionActive === false;

  return (
    <div className="mp-shell">
      <header className="mp-header">
        <div>
          <small>PAINEL DO PARCEIRO</small>
          <h1>{profile ? `Olá, ${profile.displayName}.` : "Painel do parceiro"}</h1>
          <p>
            {profile
              ? `${profile.companyName} · ${brands.length} marca(s) vinculada(s)`
              : "Suas marcas, convites, transbordo e repasse em um só lugar."}
          </p>
        </div>
        <a className="button button-outline" href="/app">
          Voltar ao app
        </a>
      </header>

      {notReady && (
        <div className="mp-notice">
          <strong>O painel do parceiro está sendo ativado.</strong>
          <span>
            Marcas, convites e repasse dependem do backend do marketplace (Fase A). O relatório
            mensal já funciona: use a aba “Relatório mensal”.
          </span>
        </div>
      )}
      {readOnly && (
        <div className="mp-notice">
          <strong>Modo somente leitura.</strong>
          <span>
            Sua assinatura Agência não está ativa. Você vê as marcas vinculadas, mas não cria peças
            até regularizar.
          </span>
        </div>
      )}
      {error && <div className="portal-error">{error}</div>}
      {success && <div className="workspace-success">{success}</div>}

      <nav className="mp-tabs">
        {(Object.keys(TAB_LABELS) as Tab[]).map((key) => (
          <button
            key={key}
            type="button"
            className={tab === key ? "active" : ""}
            onClick={() => setTab(key)}
          >
            {TAB_LABELS[key]}
          </button>
        ))}
      </nav>

      {tab === "marcas" && (
        <section className="mp-grid">
          {brands.map((brand) => (
            <article className="mp-card" key={brand.id}>
              <header>
                <div>
                  <small>
                    {brand.role === "primary" ? "Parceiro principal" : "Colaborador"} ·{" "}
                    {LINK_STATUS_LABELS[brand.status] || brand.status}
                  </small>
                  <h2>{brand.brandName}</h2>
                  <span>
                    {brand.clientName || "Cliente"} · {brand.clientPlan || "Plano do cliente"}
                  </span>
                </div>
              </header>
              <div className="mp-permissions">
                {brand.canCreate && <span>Criar peças</span>}
                {brand.canApprove && <span>Aprovar em nome do cliente</span>}
                {brand.canPublish && <span>Publicar</span>}
                {brand.canViewMetrics && <span>Ver métricas</span>}
              </div>
              <p className="mp-meta">
                Vínculo desde {formatDate(brand.acceptedAt)}
                {brand.lastActivityAt
                  ? ` · última atividade ${formatDate(brand.lastActivityAt)}`
                  : ""}
              </p>
              <footer>
                <a href={`/app?brand=${brand.brandId}`}>Abrir marca ↗</a>
                <a href={`/app/marca/${brand.brandId}/relatorio`}>Relatório mensal ↗</a>
              </footer>
            </article>
          ))}
          {!brands.length && (
            <div className="mp-empty">
              <strong>Nenhuma marca vinculada ainda.</strong>
              <p>
                Convide um cliente na aba “Convites”. Quando ele aceitar, a marca aparece aqui e
                você passa a criar dentro da MODO para ele.
              </p>
            </div>
          )}
        </section>
      )}

      {tab === "transbordo" && (
        <section className="mp-list">
          {overflow.map((item) => (
            <article className="mp-row" key={item.id}>
              <div>
                <small>
                  {item.brandName} · {item.type} ·{" "}
                  {item.urgency === "priority" ? "Prioridade" : "Fluxo normal"}
                </small>
                <strong>{OVERFLOW_STATUS_LABELS[item.status] || item.status}</strong>
                <p>{item.context}</p>
              </div>
              <span>{formatDate(item.createdAt)}</span>
            </article>
          ))}
          {!overflow.length && (
            <div className="mp-empty">
              <strong>Nenhum pedido de transbordo atribuído a você.</strong>
              <p>
                Quando um cliente pedir ajuda humana e a MODO atribuir o pedido a você, ele aparece
                aqui com prazo e contexto.
              </p>
            </div>
          )}
        </section>
      )}

      {tab === "convites" && (
        <section className="mp-split">
          <form className="mp-form" onSubmit={handleInvite}>
            <h2>Convidar cliente</h2>
            <p>
              O cliente recebe um link válido por 7 dias, vê quem você é e aceita escolhendo as
              permissões que te dá.
            </p>
            <label>
              Nome do cliente
              <input
                value={inviteeName}
                onChange={(event) => setInviteeName(event.target.value)}
                required
              />
            </label>
            <label>
              E-mail do cliente
              <input
                type="email"
                value={inviteeEmail}
                onChange={(event) => setInviteeEmail(event.target.value)}
                required
              />
            </label>
            <label>
              WhatsApp <span>(opcional)</span>
              <input
                value={inviteeWhatsapp}
                onChange={(event) => setInviteeWhatsapp(event.target.value)}
              />
            </label>
            <label>
              Marca <span>(opcional — deixe em branco para uma marca nova)</span>
              <select
                value={inviteBrandId}
                onChange={(event) => setInviteBrandId(event.target.value)}
              >
                <option value="">Nova marca</option>
                {brands.map((brand) => (
                  <option value={brand.brandId} key={brand.brandId}>
                    {brand.brandName}
                  </option>
                ))}
              </select>
            </label>
            <button className="button button-primary" disabled={busy === "invite"}>
              {busy === "invite" ? "Criando convite..." : "Criar convite"}
            </button>
            {createdInviteUrl && (
              <div className="mp-invite-url">
                <strong>Link do convite</strong>
                <a href={createdInviteUrl} target="_blank" rel="noreferrer">
                  {createdInviteUrl}
                </a>
              </div>
            )}
          </form>

          <div>
            {invites && (
              <div className="mp-funnel">
                <article>
                  <strong>{invites.funnel.sent}</strong>
                  <span>enviados</span>
                </article>
                <article>
                  <strong>{invites.funnel.opened}</strong>
                  <span>abertos</span>
                </article>
                <article>
                  <strong>{invites.funnel.accepted}</strong>
                  <span>aceitos</span>
                </article>
                <article>
                  <strong>{invites.funnel.declined + invites.funnel.expired}</strong>
                  <span>recusados / expirados</span>
                </article>
              </div>
            )}
            <div className="mp-list">
              {(invites?.invites ?? []).map((invite) => (
                <article className="mp-row" key={invite.id}>
                  <div>
                    <small>
                      {INVITE_STATUS_LABELS[invite.status] || invite.status} · expira{" "}
                      {formatDate(invite.expiresAt)}
                    </small>
                    <strong>{invite.inviteeName}</strong>
                    <p>{invite.inviteeEmail}</p>
                  </div>
                  {invite.status === "sent" && (
                    <button
                      type="button"
                      className="button button-small button-outline"
                      disabled={busy === invite.id}
                      onClick={() => void handleResend(invite)}
                    >
                      Reenviar
                    </button>
                  )}
                </article>
              ))}
              {!invites?.invites.length && (
                <div className="mp-empty">
                  <strong>Nenhum convite enviado.</strong>
                  <p>
                    Os convites que você criar aparecem aqui com o funil enviado → aberto → aceito.
                  </p>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {tab === "relatorios" && (
        <section>
          <div className="mp-toolbar">
            <label>
              Mês
              <input
                type="month"
                value={reportPeriod}
                onChange={(event) => setReportPeriod(event.target.value)}
              />
            </label>
          </div>
          <div className="mp-list">
            {reports.map((report) => (
              <article className="mp-row" key={report.id}>
                <div>
                  <small>
                    {report.brandName || "Marca"} · {report.period}
                  </small>
                  <strong>
                    {report.piecesCreated} criadas · {report.piecesApproved} aprovadas ·{" "}
                    {report.piecesPublished} publicadas
                  </strong>
                  <p>
                    {report.creditsConsumed} crédito(s) consumido(s) · {report.supportRequests}{" "}
                    pedido(s) de transbordo
                  </p>
                </div>
                <a
                  className="button button-small button-outline"
                  href={`/app/marca/${report.brandId}/relatorio?period=${report.period}`}
                >
                  Ver relatório
                </a>
              </article>
            ))}
            {!reports.length && (
              <div className="mp-empty">
                <strong>Nenhum relatório neste mês.</strong>
                <p>
                  O relatório mensal é gerado por marca vinculada, mesmo sem parceiro. Se você ainda
                  não tem marcas vinculadas, nada aparece aqui.
                </p>
              </div>
            )}
          </div>
        </section>
      )}

      {tab === "repasse" && (
        <section>
          <p className="mp-note">
            Valores registrados no backend para transbordos concluídos. A fee do transbordo e a taxa
            de intermediação serão definidas após o piloto — nenhum valor é exibido como padrão
            aqui.
          </p>
          <div className="mp-list">
            {payouts.map((payout) => (
              <article className="mp-row" key={payout.id}>
                <div>
                  <small>
                    {payout.status === "paid"
                      ? "Pago"
                      : payout.status === "cancelled"
                        ? "Cancelado"
                        : "Pendente"}
                    {payout.paidAt ? ` · pago em ${formatDate(payout.paidAt)}` : ""}
                  </small>
                  <strong>{formatMoney(payout.amountCents)}</strong>
                  <p>
                    {payout.receiptRef
                      ? `Comprovante: ${payout.receiptRef}`
                      : "Sem comprovante registrado"}
                  </p>
                </div>
                <span>{formatDate(payout.createdAt)}</span>
              </article>
            ))}
            {!payouts.length && (
              <div className="mp-empty">
                <strong>Nenhum repasse registrado.</strong>
                <p>O repasse só é liberado após a conclusão confirmada do pedido de transbordo.</p>
              </div>
            )}
          </div>
        </section>
      )}

      {tab === "perfil" && (
        <form className="mp-form" onSubmit={handleProfile}>
          <h2>Perfil e disponibilidade</h2>
          <label>
            Nome de exibição
            <input
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              required
            />
          </label>
          <label>
            Empresa
            <input
              value={companyName}
              onChange={(event) => setCompanyName(event.target.value)}
              required
            />
          </label>
          <label>
            Instagram
            <input value={instagramUrl} onChange={(event) => setInstagramUrl(event.target.value)} />
          </label>
          <label>
            Site
            <input value={websiteUrl} onChange={(event) => setWebsiteUrl(event.target.value)} />
          </label>
          <fieldset>
            <legend>Especialidades — até 5, da lista fixa da MODO</legend>
            <div className="mp-chips">
              {ALL_SPECIALTIES.map((value) => (
                <button
                  type="button"
                  key={value}
                  className={specialties.includes(value) ? "active" : ""}
                  onClick={() => toggleSpecialty(value)}
                >
                  {partnerSpecialtyLabels[value]}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend>Segmentos que você atende</legend>
            <div className="mp-chips">
              {ALL_SEGMENTS.map((value) => (
                <button
                  type="button"
                  key={value}
                  className={segments.includes(value) ? "active" : ""}
                  onClick={() => toggleSegment(value)}
                >
                  {partnerSegmentLabels[value]}
                </button>
              ))}
            </div>
          </fieldset>
          <label>
            Quantas marcas você aceita atender
            <input
              type="number"
              min={1}
              max={20}
              value={maxBrands}
              onChange={(event) => setMaxBrands(Number(event.target.value))}
            />
          </label>
          <label className="mp-check">
            <input
              type="checkbox"
              checked={acceptingNew}
              onChange={(event) => setAcceptingNew(event.target.checked)}
            />
            Aceitando novos vínculos
          </label>
          <button className="button button-primary" disabled={busy === "profile"}>
            {busy === "profile" ? "Salvando..." : "Salvar perfil"}
          </button>
        </form>
      )}
    </div>
  );
}
