import type { BrandPartner } from "@modo/contracts/marketplace";
import { useEffect, useState } from "react";
import type { ContentRequest } from "@modo/contracts/content";
import {
  approveContentRequest,
  getDashboard,
  listContentRequests,
  requestContentRevision,
} from "./api";
import {
  getBrandPartner,
  marketplaceErrorMessage,
  revokeBrandLink,
  updateBrandLink,
} from "./partner-marketplace-api";

const STATUS_LABELS: Record<string, string> = {
  queued: "Na fila",
  processing: "Criando",
  ready: "Pronta para aprovar",
  approved: "Aprovada",
  revision_requested: "Ajuste pedido",
  failed: "Falhou",
  cancelled: "Cancelada",
};

/**
 * Portal do cliente — parceiro vinculado (§3.6).
 *
 * Rota: /app/marca/:id/parceiro
 * - vê o parceiro vinculado e as permissões que deu a ele;
 * - vê as peças da marca e aprova/recusa com um toque;
 * - revoga o vínculo a qualquer momento (o parceiro perde o acesso na hora
 *   e o histórico de peças permanece na marca).
 *
 * Autoria por peça: os pedidos de conteúdo ainda não registram autor, então
 * o portal mostra as peças com status e data; a atribuição (MODO / parceiro /
 * cliente) depende do campo de autor da Fase A do backend.
 */
export default function BrandPartnerPortal() {
  const segments = window.location.pathname.split("/").filter(Boolean);
  const brandId = segments[2] || "";
  const [brandName, setBrandName] = useState("");
  const [partner, setPartner] = useState<BrandPartner | null>(null);
  const [partnerMissing, setPartnerMissing] = useState(false);
  const [pieces, setPieces] = useState<ContentRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busyId, setBusyId] = useState("");
  const [canApprove, setCanApprove] = useState(false);

  async function load() {
    const dashboard = await getDashboard();
    const brand = dashboard.brands.find((item) => item.id === brandId);
    setBrandName(brand?.name || "");
    const all = await listContentRequests();
    setPieces(all.filter((item) => item.brandId === brandId));
    try {
      const linked = await getBrandPartner(brandId);
      setPartner(linked);
      setCanApprove(linked.canApprove);
    } catch {
      setPartnerMissing(true);
    }
  }

  useEffect(() => {
    load()
      .catch((caught) => setError(marketplaceErrorMessage(caught)))
      .finally(() => setLoading(false));
  }, [brandId]);

  async function handleApprove(piece: ContentRequest) {
    setBusyId(piece.id);
    setError("");
    try {
      await approveContentRequest(piece.id);
      await load();
      setSuccess("Peça aprovada.");
    } catch (caught) {
      setError(marketplaceErrorMessage(caught));
    } finally {
      setBusyId("");
    }
  }

  async function handleReject(piece: ContentRequest) {
    setBusyId(piece.id);
    setError("");
    try {
      await requestContentRevision(piece.id, "Recusado pelo cliente no portal do parceiro.");
      await load();
      setSuccess("Peça recusada — o pedido voltou para ajuste.");
    } catch (caught) {
      setError(marketplaceErrorMessage(caught));
    } finally {
      setBusyId("");
    }
  }

  async function handleToggleApprove() {
    if (!partner) return;
    setBusyId("permissions");
    setError("");
    try {
      await updateBrandLink(brandId, {
        canCreate: partner.canCreate,
        canApprove: !canApprove,
        canPublish: partner.canPublish,
        canViewMetrics: partner.canViewMetrics,
      });
      setCanApprove(!canApprove);
      setSuccess(
        !canApprove
          ? "O parceiro agora pode aprovar peças em nome de você."
          : "Aprovação em nome de você desligada — só você aprova.",
      );
    } catch (caught) {
      setError(marketplaceErrorMessage(caught));
    } finally {
      setBusyId("");
    }
  }

  async function handleRevoke() {
    if (!window.confirm("Revogar o vínculo? O parceiro perde o acesso a esta marca na hora."))
      return;
    setBusyId("revoke");
    setError("");
    try {
      await revokeBrandLink(brandId);
      setPartner(null);
      setPartnerMissing(true);
      setSuccess("Vínculo revogado. O parceiro não vê mais esta marca.");
    } catch (caught) {
      setError(marketplaceErrorMessage(caught));
    } finally {
      setBusyId("");
    }
  }

  if (loading) {
    return (
      <main className="mp-shell">
        <div className="portal-spinner" />
        <p>Abrindo o portal da marca...</p>
      </main>
    );
  }

  return (
    <div className="mp-shell">
      <header className="mp-header">
        <div>
          <small>PORTAL DO CLIENTE · PARCEIRO VINCULADO</small>
          <h1>{brandName || "Sua marca"}</h1>
          <p>Quem atende você, o que foi criado e o que está esperando a sua aprovação.</p>
        </div>
        <a className="button button-outline" href="/app">
          Voltar ao app
        </a>
      </header>

      {error && <div className="portal-error">{error}</div>}
      {success && <div className="workspace-success">{success}</div>}

      <section className="mp-card">
        <h2>Parceiro vinculado</h2>
        {partner ? (
          <>
            <div className="mp-partner-head">
              <div>
                <strong>{partner.displayName}</strong>
                <span>{partner.companyName}</span>
                {partner.instagramUrl && (
                  <a href={partner.instagramUrl} target="_blank" rel="noreferrer">
                    {partner.instagramUrl} ↗
                  </a>
                )}
              </div>
              <span>{partner.role === "primary" ? "Parceiro principal" : "Colaborador"}</span>
            </div>
            <div className="mp-permissions">
              {partner.canCreate && <span>Criar peças</span>}
              {partner.canApprove && <span>Aprovar em nome de você</span>}
              {partner.canPublish && <span>Publicar</span>}
              {partner.canViewMetrics && <span>Ver métricas</span>}
            </div>
            <p className="mp-meta">
              Vínculo desde{" "}
              {partner.acceptedAt ? new Date(partner.acceptedAt).toLocaleDateString("pt-BR") : "—"}
            </p>
            <label className="mp-check">
              <input
                type="checkbox"
                checked={canApprove}
                disabled={busyId === "permissions"}
                onChange={() => void handleToggleApprove()}
              />
              Permitir que o parceiro aprove peças em nome de mim (opt-in, revogável)
            </label>
            <footer className="mp-card-footer">
              <a href={`/app/marca/${brandId}/relatorio`}>Ver relatório mensal ↗</a>
              <button
                type="button"
                className="button button-small button-outline"
                disabled={busyId === "revoke"}
                onClick={() => void handleRevoke()}
              >
                Revogar vínculo
              </button>
            </footer>
          </>
        ) : (
          partnerMissing && (
            <div className="mp-empty">
              <strong>Nenhum parceiro vinculado a esta marca.</strong>
              <p>
                Quando um parceiro te convidar e você aceitar, ele aparece aqui. Você também pode
                pedir ajuda humana no app e a MODO sugere um parceiro compatível.
              </p>
            </div>
          )
        )}
      </section>

      <section>
        <h2 className="mp-section-title">Peças desta marca</h2>
        <p className="mp-note">
          Aprove ou recuse com um toque. Nada é publicado sem a sua aprovação.
        </p>
        <div className="mp-list">
          {pieces.map((piece) => (
            <article className="mp-row" key={piece.id}>
              <div>
                <small>
                  {STATUS_LABELS[piece.status] || piece.status} · {piece.channel} ·{" "}
                  {new Date(piece.createdAt).toLocaleDateString("pt-BR")}
                </small>
                <strong>{piece.objective}</strong>
                <p>{piece.brief}</p>
              </div>
              {piece.status === "ready" && (
                <div className="mp-row-actions">
                  <button
                    type="button"
                    className="button button-small button-primary"
                    disabled={busyId === piece.id}
                    onClick={() => void handleApprove(piece)}
                  >
                    Aprovar
                  </button>
                  <button
                    type="button"
                    className="button button-small button-outline"
                    disabled={busyId === piece.id}
                    onClick={() => void handleReject(piece)}
                  >
                    Recusar
                  </button>
                </div>
              )}
            </article>
          ))}
          {!pieces.length && (
            <div className="mp-empty">
              <strong>Nenhuma peça criada para esta marca ainda.</strong>
              <p>As peças criadas pela MODO ou pelo seu parceiro aparecem aqui.</p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
