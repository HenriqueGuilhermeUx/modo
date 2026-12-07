import {
  MUSE_CONNECTOR_READ_SCOPES,
  MUSE_CONNECTOR_WRITE_SCOPES,
  type MuseConnectorApiKey,
  type MuseConnectorApiKeyCreated,
  type MuseConnectorAuditEntry,
  type MuseConnectorScope,
} from "@modo/contracts/muse-connector";
import { type FormEvent, useEffect, useState } from "react";
import {
  createMuseApiKey,
  getMuseConnectorStatus,
  listMuseApiKeys,
  listMuseAuditLog,
  revokeMuseApiKey,
  type MuseConnectorStatus,
} from "./muse-connector-api";

const SCOPE_LABELS: Record<MuseConnectorScope, string> = {
  "modo:read:brand": "Ler perfil da marca",
  "modo:read:plan": "Ler plano semanal",
  "modo:read:content:approved": "Ler conteúdo aprovado",
  "modo:read:analytics": "Ler analytics de publicação",
  "modo:write:signal": "Enviar sinais de performance",
};

const OPERATION_LABELS: Record<string, string> = {
  getBrandProfile: "Perfil da marca",
  getWeeklyPlan: "Plano semanal",
  listApprovedContent: "Conteúdo aprovado",
  getPublicationAnalytics: "Analytics",
  submitSignal: "Sinal de performance",
  submitFeedback: "Feedback criativo",
};

const AUDIT_STATUS_LABELS: Record<MuseConnectorAuditEntry["status"], string> = {
  ok: "OK",
  denied: "Negado",
  error: "Erro",
};

const ALL_SCOPES: MuseConnectorScope[] = [
  ...MUSE_CONNECTOR_READ_SCOPES,
  ...MUSE_CONNECTOR_WRITE_SCOPES,
];

function formatDate(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function shortId(value: string | null): string {
  return value ? `${value.slice(0, 8)}…` : "—";
}

export default function MuseConnectorPanel() {
  const [status, setStatus] = useState<MuseConnectorStatus | null>(null);
  const [keys, setKeys] = useState<MuseConnectorApiKey[]>([]);
  const [audit, setAudit] = useState<MuseConnectorAuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [action, setAction] = useState("");
  const [keyName, setKeyName] = useState("");
  const [scopes, setScopes] = useState<MuseConnectorScope[]>(ALL_SCOPES);
  const [createdKey, setCreatedKey] = useState<MuseConnectorApiKeyCreated | null>(null);
  const [copied, setCopied] = useState(false);

  async function load(showLoader = true) {
    if (showLoader) setLoading(true);
    try {
      const [currentStatus, currentKeys, currentAudit] = await Promise.all([
        getMuseConnectorStatus(),
        listMuseApiKeys(),
        listMuseAuditLog(),
      ]);
      setStatus(currentStatus);
      setKeys(currentKeys);
      setAudit(currentAudit);
      setError("");
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Não foi possível carregar as chaves do conector Muse.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function toggleScope(scope: MuseConnectorScope) {
    setScopes((current) =>
      current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope],
    );
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    if (scopes.length === 0) {
      setError("Escolha ao menos um escopo para a chave.");
      return;
    }
    setAction("create");
    setError("");
    setSuccess("");
    setCopied(false);
    try {
      const created = await createMuseApiKey({ name: keyName.trim(), scopes });
      setCreatedKey(created);
      setKeyName("");
      setScopes(ALL_SCOPES);
      setSuccess("Chave criada. Copie agora — ela não será exibida novamente.");
      await load(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível criar a chave.");
    } finally {
      setAction("");
    }
  }

  async function copySecret() {
    if (!createdKey) return;
    try {
      await navigator.clipboard.writeText(createdKey.apiKey);
      setCopied(true);
    } catch {
      setError("Não foi possível copiar automaticamente. Selecione o texto e copie manualmente.");
    }
  }

  async function handleRevoke(key: MuseConnectorApiKey) {
    if (
      !window.confirm(
        `Revogar a chave "${key.name}" (${key.keyPrefix})? O Muse deixará de conseguir usá-la imediatamente.`,
      )
    )
      return;
    setAction(`revoke-${key.id}`);
    setError("");
    setSuccess("");
    try {
      await revokeMuseApiKey(key.id);
      setSuccess(`Chave "${key.name}" revogada.`);
      await load(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Não foi possível revogar a chave.");
    } finally {
      setAction("");
    }
  }

  return (
    <section className="muse-connector-panel" aria-label="Integração Muse">
      <div className="muse-connector-heading">
        <div>
          <small>CONFIGURAÇÕES · INTEGRAÇÕES</small>
          <h2>Integração Muse</h2>
          <p>
            As chaves abaixo autorizam o agente Muse a operar pela sua organização: ler perfil da
            marca, plano semanal, conteúdo aprovado e analytics, e devolver sinais de performance. O
            Muse nunca publica, agenda ou cria conteúdo por este conector — a publicação continua
            pelo Instagram, após a sua aprovação.
          </p>
        </div>
        {status && (
          <span className={`status ${status.storage === "postgres" ? "connected" : ""}`}>
            {status.storage === "postgres" ? "Chaves persistidas" : "Armazenamento em memória"}
          </span>
        )}
      </div>

      {status?.storage === "memory" && (
        <div className="muse-connector-warning">
          <strong>Atenção:</strong> sem banco de dados configurado, as chaves ficam só na memória da
          API e se perdem a cada reinício. Não use chaves de produção neste ambiente.
        </div>
      )}
      {error && <div className="portal-error">{error}</div>}
      {success && <div className="workspace-success">{success}</div>}

      {createdKey && (
        <div className="muse-connector-secret" role="alert">
          <div>
            <small>CHAVE CRIADA — EXIBIDA UMA ÚNICA VEZ</small>
            <p>
              Copie agora e guarde em local seguro. Depois de fechar este aviso, o valor completo
              não poderá mais ser exibido — só o prefixo <code>{createdKey.keyPrefix}</code> ficará
              visível na lista.
            </p>
          </div>
          <code className="muse-connector-secret-value">{createdKey.apiKey}</code>
          <div className="muse-connector-secret-actions">
            <button
              className="button button-primary"
              type="button"
              onClick={() => void copySecret()}
            >
              {copied ? "Copiado!" : "Copiar chave"}
            </button>
            <button
              className="button button-outline"
              type="button"
              onClick={() => setCreatedKey(null)}
            >
              Já guardei — fechar
            </button>
          </div>
        </div>
      )}

      <div className="muse-connector-columns">
        <article className="muse-connector-card">
          <h3>Criar nova chave</h3>
          <form onSubmit={handleCreate}>
            <label className="muse-connector-field">
              Nome da chave
              <input
                value={keyName}
                onChange={(event) => setKeyName(event.target.value)}
                placeholder="Ex.: Muse — operação semanal"
                minLength={3}
                maxLength={100}
                required
              />
            </label>
            <fieldset className="muse-connector-scopes">
              <legend>Escopos permitidos</legend>
              {ALL_SCOPES.map((scope) => (
                <label key={scope}>
                  <input
                    type="checkbox"
                    checked={scopes.includes(scope)}
                    onChange={() => toggleScope(scope)}
                  />
                  {SCOPE_LABELS[scope]}
                  <small>{scope}</small>
                </label>
              ))}
            </fieldset>
            <button className="button button-primary" type="submit" disabled={Boolean(action)}>
              {action === "create" ? "Criando..." : "Criar chave"}
            </button>
          </form>
        </article>

        <article className="muse-connector-card">
          <h3>Chaves da organização</h3>
          {loading ? (
            <p>Carregando chaves...</p>
          ) : keys.length === 0 ? (
            <p>Nenhuma chave criada ainda. Crie a primeira ao lado para o Muse começar a operar.</p>
          ) : (
            <ul className="muse-connector-keys">
              {keys.map((key) => {
                const revoked = Boolean(key.revokedAt);
                return (
                  <li key={key.id} className={revoked ? "revoked" : ""}>
                    <div className="muse-connector-key-head">
                      <strong>{key.name}</strong>
                      <span className={revoked ? "status" : "status connected"}>
                        {revoked ? "Revogada" : "Ativa"}
                      </span>
                    </div>
                    <code>{key.keyPrefix}…</code>
                    <dl>
                      <div>
                        <dt>Criada em</dt>
                        <dd>{formatDate(key.createdAt)}</dd>
                      </div>
                      <div>
                        <dt>Último uso</dt>
                        <dd>{key.lastUsedAt ? formatDate(key.lastUsedAt) : "Nunca usada"}</dd>
                      </div>
                      <div>
                        <dt>Revogada em</dt>
                        <dd>{revoked ? formatDate(key.revokedAt) : "—"}</dd>
                      </div>
                    </dl>
                    <p className="muse-connector-key-scopes">
                      {key.scopes.map((scope) => SCOPE_LABELS[scope]).join(" · ")}
                    </p>
                    {!revoked && (
                      <button
                        className="button button-outline"
                        type="button"
                        disabled={Boolean(action)}
                        onClick={() => void handleRevoke(key)}
                      >
                        {action === `revoke-${key.id}` ? "Revogando..." : "Revogar chave"}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </article>
      </div>

      <article className="muse-connector-card muse-connector-audit">
        <h3>Auditoria de uso</h3>
        <p>
          Últimas operações feitas com as chaves desta organização (até 50 registros). Nenhuma chave
          ou segredo é registrado aqui — só a operação e o resultado.
        </p>
        {loading ? (
          <p>Carregando auditoria...</p>
        ) : audit.length === 0 ? (
          <p>Nenhuma operação registrada ainda.</p>
        ) : (
          <ul className="muse-connector-audit-list">
            {audit.map((entry) => (
              <li key={entry.id}>
                <strong>{OPERATION_LABELS[entry.operation] ?? entry.operation}</strong>
                <span>{formatDate(entry.createdAt)}</span>
                <span className={`muse-audit-status ${entry.status}`}>
                  {AUDIT_STATUS_LABELS[entry.status]}
                </span>
                <small>
                  chave {shortId(entry.keyId)}
                  {entry.brandId ? ` · marca ${shortId(entry.brandId)}` : ""}
                  {entry.detail ? ` · ${entry.detail}` : ""}
                </small>
              </li>
            ))}
          </ul>
        )}
      </article>
    </section>
  );
}
