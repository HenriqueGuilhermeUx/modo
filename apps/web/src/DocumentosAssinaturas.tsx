/**
 * "Documentos e assinaturas" dentro do Modo (frente D; rodada 3: UI
 * autenticada montada no BillingWorkspace). Sem marca DocWallet.
 * Desligada por padrao: sem VITE_DOCWALLET_HIDDEN_ENABLED=true retorna null
 * (invisivel; API tambem responde 503 com a flag server desligada).
 * Workspace (organizacao), plano e limites sao resolvidos NO SERVIDOR a
 * partir da sessao — daqui so vai o documento, nunca workspace/limites.
 * Mapeamento de planos: Essencial=start 100/10/3, Presenca=presenca
 * 500/30/10, Agencia=agency_professional (+legados) 2000/100/30
 * (docs/eletronicas/ICP por mes; ver docWalletPlanForModoPlan na API).
 */
import { useEffect, useState } from "react";

const API_URL = (import.meta.env.VITE_API_URL || "http://localhost:4000").replace(/\/$/, "");
const LIMITS: Record<string, [number, number, number]> = {
  essencial: [100, 10, 3], presenca: [500, 30, 10], agencia: [2000, 100, 30],
};

type Result = {
  signatureId: string; status: string; mode: string;
  parties: Array<{ name: string; email: string; signUrl?: string; url?: string }>;
};

async function api(path: string, init?: RequestInit) {
  const token = window.localStorage.getItem("modo.sessionToken") || "";
  if (!token) throw new Error("Sua sessao expirou. Entre novamente.");
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || body.error || "Nao foi possivel concluir.");
  return body;
}

export default function DocumentosAssinaturas() {
  const [planCode, setPlanCode] = useState<string>("");
  const [title, setTitle] = useState("");
  const [contentText, setContentText] = useState("");
  const [pdfBase64, setPdfBase64] = useState<string | undefined>();
  const [filename, setFilename] = useState<string | undefined>();
  const [party, setParty] = useState({ name: "", email: "" });
  const [mode, setMode] = useState<"electronic" | "icp">("electronic");
  const [icpConfirmed, setIcpConfirmed] = useState(false);
  const [externalRef, setExternalRef] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);

  const enabled = import.meta.env.VITE_DOCWALLET_HIDDEN_ENABLED === "true";
  useEffect(() => {
    if (!enabled) return;
    api("/api/v1/documents/status")
      .then((s) => setPlanCode(String(s.planCode ?? "")))
      .catch(() => setPlanCode(""));
  }, [enabled]);

  if (!enabled) return null;
  const [docs, electronic, icp] = LIMITS[planCode] ?? LIMITS.essencial;

  async function onPdf(file: File | undefined) {
    setError("");
    if (!file) { setPdfBase64(undefined); setFilename(undefined); return; }
    if (file.size > 25 * 1024 * 1024) { setError("PDF maior que 25 MB."); return; }
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000)
      bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    setPdfBase64(btoa(bin));
    setFilename(file.name);
  }

  async function submit() {
    setError(""); setResult(null);
    if (!title.trim() || (!contentText.trim() && !pdfBase64)) { setError("Informe titulo e texto ou PDF."); return; }
    if (!party.name.trim() || !party.email.trim()) { setError("Informe nome e e-mail de quem assina."); return; }
    if (mode === "icp" && !pdfBase64) { setError("Assinatura ICP-Brasil exige anexar o PDF original (texto so vai na eletronica)."); return; }
    if (mode === "icp" && !icpConfirmed) { setError("Confirme explicitamente o envio ICP-Brasil."); return; }
    setBusy(true);
    try {
      const out = await api("/api/v1/documents/signatures", {
        method: "POST",
        body: JSON.stringify({
          externalRef, title: title.trim(),
          ...(pdfBase64 ? { pdfBase64, filename } : { contentText }),
          parties: [party], signatureMode: mode,
        }),
      });
      setResult(out);
      setExternalRef(crypto.randomUUID());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro inesperado.");
    } finally { setBusy(false); }
  }

  return (
    <section>
      <h2>Documentos e assinaturas</h2>
      <p>Contratos com clientes e freelancers e termos de uso de imagem, com
        assinatura eletronica ou ICP-Brasil (ICP exige o PDF original).</p>
      <p>Franquia mensal do plano: {docs} documentos, {electronic} assinaturas
        eletronicas, {icp} ICP-Brasil.</p>
      <input value={title} onChange={(e) => setTitle(e.target.value)}
        placeholder="Titulo (ex.: Contrato de prestacao de servico)" />
      <textarea rows={6} value={contentText} disabled={Boolean(pdfBase64)}
        onChange={(e) => setContentText(e.target.value)}
        placeholder="Texto do documento (ou anexe o PDF abaixo)" />
      <label>PDF original (opcional, ate 25 MB):{" "}
        <input type="file" accept="application/pdf"
          onChange={(e) => void onPdf(e.target.files?.[0])} />
      </label>
      <input value={party.name} placeholder="Nome de quem assina"
        onChange={(e) => setParty({ ...party, name: e.target.value })} />
      <input value={party.email} type="email" placeholder="E-mail de quem assina"
        onChange={(e) => setParty({ ...party, email: e.target.value })} />
      <select value={mode} onChange={(e) => { setMode(e.target.value as "electronic" | "icp"); setIcpConfirmed(false); }}>
        <option value="electronic">Eletronica</option>
        <option value="icp">ICP-Brasil</option>
      </select>
      {mode === "icp" && (
        <label>
          <input type="checkbox" checked={icpConfirmed}
            onChange={(e) => setIcpConfirmed(e.target.checked)} />
          Confirmo que revisei o documento e autorizo o envio para assinatura
          ICP-Brasil, que consome a franquia ICP do plano.
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {result && (
        <div>
          <p>Pedido criado ({result.mode === "icp" ? "ICP-Brasil" : "eletronica"}, status {result.status}).</p>
          {result.parties?.map((p) => (
            <p key={p.email}>{p.name}: {p.signUrl || p.url}</p>
          ))}
        </div>
      )}
      <button disabled={busy || (mode === "icp" && (!icpConfirmed || !pdfBase64))}
        onClick={() => void submit()}>
        {busy ? "Enviando..." : "Enviar para assinatura"}
      </button>
    </section>
  );
}
