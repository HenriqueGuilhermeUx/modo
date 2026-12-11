/**
 * "Documentos e assinaturas" dentro do Modo (frente D) — UI minima, sem
 * marca DocWallet. Desligada por padrao (VITE_DOCWALLET_HIDDEN_ENABLED).
 * Montar no workspace apos review (nao feito nesta PR).
 */
const LIMITS: Record<string, [number, number, number]> = {
  essencial: [100, 10, 3], presenca: [500, 30, 10], agencia: [2000, 100, 30],
};

export default function DocumentosAssinaturas({ planCode = "essencial" }: { planCode?: string }) {
  if (import.meta.env.VITE_DOCWALLET_HIDDEN_ENABLED !== "true") return null;
  const [docs, electronic, icp] = LIMITS[planCode] ?? LIMITS.essencial;
  return (
    <section>
      <h2>Documentos e assinaturas</h2>
      <p>Contratos com clientes e freelancers e termos de uso de imagem, com
        assinatura eletronica ou ICP-Brasil.</p>
      <p>Franquia mensal do plano: {docs} documentos, {electronic} assinaturas
        eletronicas, {icp} ICP-Brasil.</p>
      {/* TODO: criar/listar via POST /api/v1/documents/signatures da API do Modo */}
    </section>
  );
}
