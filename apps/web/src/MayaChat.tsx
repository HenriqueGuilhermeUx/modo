import { useEffect, useState } from "react";
import {
  getMayaContext,
  getMayaHealth,
  postMayaChat,
  type MayaBrandMemory,
  type MayaContext,
  type MayaMessage,
} from "./maya-api";

type MayaChatProps = {
  brand?: { id: string; name: string } | null;
  /** Memória criativa já carregada pelo Diretor (nada novo é buscado). */
  brandMemory?: MayaBrandMemory | null;
};

const SUGGESTIONS = [
  "O que tenho pendente?",
  "Sugere 3 pautas para esta semana",
  "Como funcionam meus créditos?",
  "Como aprovo uma peça?",
];

const STATUS_LABELS: Record<string, string> = {
  ready: "aguardando aprovação",
  queued: "na fila",
  processing: "em produção",
  revision_requested: "aguardando revisão",
  failed: "falhou",
};

/**
 * Maya dentro da Modo — Nível 1: responde e prepara para aprovação em 1 toque.
 * Nunca cria, aprova, publica ou agenda peça sozinha: o botão "Usar como brief"
 * leva o texto para a tela de Criar (padrão `modo.directorPrefill`, o mesmo do
 * Diretor), onde o usuário revisa e cria no fluxo normal, com créditos e
 * Quality Gate. Nada é enviado ou publicado a partir daqui.
 */
export default function MayaChat({ brand, brandMemory }: MayaChatProps) {
  const [context, setContext] = useState<MayaContext | null>(null);
  const [messages, setMessages] = useState<MayaMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [bridgeConfigured, setBridgeConfigured] = useState<boolean | null>(null);

  useEffect(() => {
    void getMayaHealth().then((h) => setBridgeConfigured(h.bridgeConfigured === true)).catch(() => setBridgeConfigured(false));
  }, []);

  useEffect(() => {
    if (!brand?.id || bridgeConfigured !== true) return;
    void getMayaContext()
      .then(setContext)
      .catch(() => setError("Não foi possível carregar o resumo da Maya agora."));
  }, [brand?.id, bridgeConfigured]);

  async function send(message: string) {
    const text = message.trim();
    if (!text || sending) return;
    const history = [...messages, { role: "user" as const, content: text }];
    setMessages(history);
    setInput("");
    setError("");
    setNotice("");
    setSending(true);
    try {
      const answer = await postMayaChat({
        message: text,
        brandId: brand?.id,
        conversationHistory: history.slice(-12),
        brandMemory: brandMemory ?? undefined,
      });
      setMessages([...history, { role: "assistant", content: answer.response }]);
      setContext((current) =>
        current
          ? { ...current, pendingRequests: answer.pendingRequests, counts: answer.counts, plan: answer.plan }
          : current,
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "A Maya não respondeu agora.");
    } finally {
      setSending(false);
    }
  }

  function useAsBrief(content: string) {
    if (!brand?.id) return;
    const brief = content.trim().slice(0, 2000);
    if (brief.length < 10) {
      setNotice("Esse texto é curto demais para virar brief. Peça à Maya um brief completo.");
      return;
    }
    window.sessionStorage.setItem(
      "modo.directorPrefill",
      JSON.stringify({
        brandId: brand.id,
        contentType: "static_post",
        objective: "demanda",
        channel: "Instagram",
        brief,
      }),
    );
    window.location.href = "/app/content";
  }

  const briefing = context
    ? [
        context.counts.awaitingApproval > 0
          ? `${context.counts.awaitingApproval} peça(s) aguardando sua aprovação`
          : null,
        context.counts.inProduction > 0
          ? `${context.counts.inProduction} em produção`
          : null,
        context.counts.needsRevision > 0
          ? `${context.counts.needsRevision} aguardando revisão`
          : null,
        typeof context.plan.creditsRemaining === "number"
          ? `${context.plan.creditsRemaining} créditos`
          : null,
      ]
        .filter(Boolean)
        .join(" • ")
    : "";

  if (bridgeConfigured !== true) return null;

  return (
    <section
      className="maya-chat"
      style={{
        border: "1px solid var(--border, #e5e5e5)",
        borderRadius: 12,
        padding: 16,
        marginBottom: 24,
      }}
    >
      <div>
        <small>MAYA — ASSISTENTE DA MODO</small>
        <h2 style={{ margin: "4px 0" }}>Pergunte à Maya{brand ? ` sobre ${brand.name}` : ""}</h2>
        <p style={{ margin: "4px 0 0" }}>
          Ela explica as features, resume o que está pendente e prepara briefs e pautas para
          você aprovar. A Maya prepara — nada é publicado sem a sua aprovação.
        </p>
        {briefing && (
          <p style={{ margin: "8px 0 0" }}>
            <strong>Agora:</strong> {briefing}.
          </p>
        )}
      </div>

      {error && <div className="portal-error">{error}</div>}
      {notice && <div className="workspace-success">{notice}</div>}

      {messages.length > 0 && (
        <div style={{ display: "grid", gap: 12, marginTop: 16 }}>
          {messages.map((item, index) => (
            <div key={index}>
              <div
                style={{
                  whiteSpace: "pre-wrap",
                  background: item.role === "user" ? "var(--surface, #f6f6f6)" : "transparent",
                  borderRadius: 8,
                  padding: item.role === "user" ? 10 : 0,
                }}
              >
                <strong>{item.role === "user" ? "Você" : "Maya"}: </strong>
                {item.content}
              </div>
              {item.role === "assistant" && brand && (
                <button
                  className="button"
                  type="button"
                  style={{ marginTop: 8 }}
                  onClick={() => useAsBrief(item.content)}
                >
                  Usar como brief (você revisa antes de criar)
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 16 }}>
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion}
            className="button"
            type="button"
            disabled={sending}
            onClick={() => void send(suggestion)}
          >
            {suggestion}
          </button>
        ))}
      </div>

      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void send(input);
          }}
          placeholder="Ex.: sugere 3 pautas para esta semana"
          aria-label="Mensagem para a Maya"
          style={{ flex: 1, minWidth: 0, padding: "10px 12px", borderRadius: 8 }}
        />
        <button
          className="button button-primary"
          type="button"
          disabled={sending || !input.trim()}
          onClick={() => void send(input)}
        >
          {sending ? "Pensando..." : "Enviar"}
        </button>
      </div>

      {context && context.pendingRequests.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <strong>Peças pendentes</strong>
          <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
            {context.pendingRequests.slice(0, 5).map((item) => (
              <li key={item.id}>
                {item.contentType || "peça"} — {STATUS_LABELS[item.status || ""] || item.status}
                {item.brief ? ` — ${item.brief}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
