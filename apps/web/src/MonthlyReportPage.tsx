import type { MonthlyClientReport } from "@modo/contracts/marketplace";
import { useEffect, useState } from "react";
import { getMonthlyReport, marketplaceErrorMessage } from "./partner-marketplace-api";

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function formatMonth(period: string): string {
  const [year, month] = period.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("pt-BR", {
    month: "long",
    year: "numeric",
  });
}

function formatMetric(value: number | null): string {
  if (value === null) return "Sem dados";
  return new Intl.NumberFormat("pt-BR").format(value);
}

/**
 * Relatório mensal do cliente (§3.6): tela no app + exportação para
 * impressão/PDF via window.print (sem nova dependência). O relatório é
 * gerado mesmo sem parceiro — o parceiro vê o mesmo relatório (espelho),
 * sem dados de pagamento do cliente.
 *
 * Rota: /app/marca/:id/relatorio?period=YYYY-MM
 */
export default function MonthlyReportPage() {
  const segments = window.location.pathname.split("/").filter(Boolean);
  const brandId = segments[2] || "";
  const params = new URLSearchParams(window.location.search);
  const [period, setPeriod] = useState(params.get("period") || currentMonth());
  const [report, setReport] = useState<MonthlyClientReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    setLoading(true);
    setError("");
    getMonthlyReport(brandId, period)
      .then(setReport)
      .catch((caught) => setError(marketplaceErrorMessage(caught)))
      .finally(() => setLoading(false));
  }, [brandId, period]);

  if (loading) {
    return (
      <main className="mp-shell">
        <div className="portal-spinner" />
        <p>Gerando seu relatório mensal...</p>
      </main>
    );
  }

  if (error || !report) {
    return (
      <main className="mp-shell">
        <div className="portal-error">{error || "Não foi possível abrir o relatório."}</div>
        <a className="button button-outline" href="/app">
          Voltar ao app
        </a>
      </main>
    );
  }

  const details = report.reportJson;
  const channelEntries = Object.entries(details.byChannel);
  const typeEntries = Object.entries(details.byContentType);
  const supportEntries = Object.entries(details.supportRequestsByStatus);

  return (
    <div className="mp-shell mp-report">
      <header className="mp-header">
        <div>
          <small>RELATÓRIO MENSAL · {formatMonth(report.period).toUpperCase()}</small>
          <h1>{report.brandName || "Sua marca"}</h1>
          <p>
            Peças, aprovações, publicações, créditos e transbordo do mês — o mesmo relatório que o
            seu parceiro vê, sem dados de pagamento.
          </p>
        </div>
        <div className="mp-report-actions">
          <label>
            Mês
            <input
              type="month"
              value={period}
              onChange={(event) => setPeriod(event.target.value)}
            />
          </label>
          <button type="button" className="button button-primary" onClick={() => window.print()}>
            Imprimir / salvar PDF
          </button>
        </div>
      </header>

      <section className="mp-kpis">
        <article>
          <strong>{report.piecesCreated}</strong>
          <span>peças criadas</span>
        </article>
        <article>
          <strong>{report.piecesApproved}</strong>
          <span>aprovadas</span>
        </article>
        <article>
          <strong>{report.piecesPublished}</strong>
          <span>publicadas</span>
        </article>
        <article>
          <strong>{report.creditsConsumed}</strong>
          <span>créditos consumidos</span>
        </article>
        <article>
          <strong>{report.supportRequests}</strong>
          <span>pedidos de transbordo</span>
        </article>
      </section>

      <section className="mp-report-grid">
        <article className="mp-card">
          <h2>Por canal</h2>
          {channelEntries.length ? (
            <table className="mp-table">
              <tbody>
                {channelEntries.map(([channel, count]) => (
                  <tr key={channel}>
                    <td>{channel}</td>
                    <td>{count} peça(s) criada(s)</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>Nenhuma peça criada neste mês.</p>
          )}
          <h2>Por tipo</h2>
          {typeEntries.length ? (
            <table className="mp-table">
              <tbody>
                {typeEntries.map(([type, count]) => (
                  <tr key={type}>
                    <td>{type}</td>
                    <td>{count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>Sem peças por tipo neste mês.</p>
          )}
        </article>

        <article className="mp-card">
          <h2>Desempenho agregado</h2>
          <table className="mp-table">
            <tbody>
              <tr>
                <td>Visualizações</td>
                <td>{formatMetric(details.metrics.views)}</td>
              </tr>
              <tr>
                <td>Interações</td>
                <td>{formatMetric(details.metrics.interactions)}</td>
              </tr>
              <tr>
                <td>Visitas ao perfil</td>
                <td>{formatMetric(details.metrics.profileVisits)}</td>
              </tr>
            </tbody>
          </table>
          <p className="mp-note">
            Métricas das publicações do mês, quando a conta está conectada. Sem conta conectada, o
            desempenho aparece como “Sem dados”.
          </p>
          <h2>Transbordo no mês</h2>
          {supportEntries.length ? (
            <table className="mp-table">
              <tbody>
                {supportEntries.map(([status, count]) => (
                  <tr key={status}>
                    <td>{status}</td>
                    <td>{count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>Nenhum pedido de ajuda humana neste mês.</p>
          )}
        </article>
      </section>

      <section className="mp-card">
        <h2>Para o próximo mês</h2>
        <ul className="mp-recommendations">
          {details.recommendation.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>

      <p className="mp-note">
        Relatório gerado em {new Date(report.createdAt).toLocaleDateString("pt-BR")} · fonte:{" "}
        {details.source === "postgres" ? "histórico MODO" : "modo demonstração (sem banco)"}
        {report.emailedAt
          ? ` · enviado por e-mail em ${new Date(report.emailedAt).toLocaleDateString("pt-BR")}`
          : ""}
      </p>
      <a className="button button-outline mp-back" href="/app">
        Voltar ao app
      </a>
    </div>
  );
}
