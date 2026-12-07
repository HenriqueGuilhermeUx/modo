import { defaultLinkPermissions, type PartnerInvitePreview } from "@modo/contracts/marketplace";
import { type FormEvent, useState } from "react";
import { getSessionToken } from "./api";
import {
  acceptPartnerInvite,
  declinePartnerInvite,
  marketplaceErrorMessage,
} from "./partner-marketplace-api";

const PERMISSION_COPY: Array<{
  key: keyof typeof defaultLinkPermissions;
  label: string;
  hint: string;
  defaultOn: boolean;
}> = [
  {
    key: "canCreate",
    label: "Criar peças para a minha marca",
    hint: "O parceiro cria posts, carrosséis e Reels dentro da MODO.",
    defaultOn: true,
  },
  {
    key: "canApprove",
    label: "Aprovar peças em nome de mim",
    hint: "Opt-in: com isso, o parceiro aprova sem você tocar em nada. Desligado por padrão — você sempre aprova.",
    defaultOn: false,
  },
  {
    key: "canPublish",
    label: "Publicar peças aprovadas",
    hint: "Nada sai sem aprovação: sua ou, se você ligar a opção acima, do parceiro.",
    defaultOn: true,
  },
  {
    key: "canViewMetrics",
    label: "Ver métricas da marca",
    hint: "O parceiro acompanha o desempenho para melhorar a próxima semana.",
    defaultOn: true,
  },
];

/**
 * Aceite de convite de parceiro (§3.4). Rota pública `/convite/:token`:
 * mostra quem convidou (nome, empresa, Instagram) e deixa o cliente aceitar
 * escolhendo as permissões — ou recusar.
 *
 * Aceitar exige login do cliente (conta MODO). Sem sessão, a página pede
 * para entrar antes de concluir.
 */
export default function PartnerInvitePage({
  preview,
  token,
}: {
  preview: PartnerInvitePreview;
  token: string;
}) {
  const [permissions, setPermissions] = useState({ ...defaultLinkPermissions });
  const [submitting, setSubmitting] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [done, setDone] = useState<"accepted" | "declined" | null>(null);
  const [error, setError] = useState("");
  const loggedIn = Boolean(getSessionToken());

  async function handleAccept(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await acceptPartnerInvite(token, { permissions });
      setDone("accepted");
    } catch (caught) {
      setError(marketplaceErrorMessage(caught));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDecline() {
    setDeclining(true);
    setError("");
    try {
      await declinePartnerInvite(token);
      setDone("declined");
    } catch (caught) {
      setError(marketplaceErrorMessage(caught));
    } finally {
      setDeclining(false);
    }
  }

  if (done === "accepted") {
    return (
      <main className="invite-page">
        <section>
          <img src="/logo.svg" alt="MODO" />
          <span>VÍNCULO ATIVO</span>
          <h1>Parceria confirmada.</h1>
          <p>
            {preview.partnerName} ({preview.companyName}) agora atende a sua marca dentro da MODO.
            Você pode revogar o vínculo a qualquer momento no portal da marca.
          </p>
          <a className="button button-primary" href="/app">
            Abrir meu app
          </a>
        </section>
      </main>
    );
  }

  if (done === "declined") {
    return (
      <main className="invite-page">
        <section>
          <img src="/logo.svg" alt="MODO" />
          <span>CONVITE RECUSADO</span>
          <h1>Tudo certo — nenhum vínculo foi criado.</h1>
          <p>
            {preview.partnerName} foi avisado de que você não aceitou. Você pode pedir ajuda de um
            parceiro quando quiser, dentro do app.
          </p>
          <a className="button button-primary" href="/">
            Voltar ao site
          </a>
        </section>
      </main>
    );
  }

  return (
    <main className="invite-page">
      <section>
        <img src="/logo.svg" alt="MODO" />
        <span>VOCÊ FOI CONVIDADO POR UM PARCEIRO MODO</span>
        <h1>{preview.partnerName} quer cuidar da sua presença.</h1>
        <p>
          Este convite é para <strong>{preview.inviteeEmail}</strong>. Ao aceitar, o parceiro passa
          a criar dentro da MODO para a sua marca — sempre com a sua aprovação.
        </p>
        <div className="invite-benefits">
          <article>
            <small>PARCEIRO</small>
            <strong>{preview.partnerName}</strong>
          </article>
          <article>
            <small>EMPRESA</small>
            <strong>{preview.companyName}</strong>
          </article>
          <article>
            <small>INSTAGRAM</small>
            <strong>
              {preview.instagramUrl ? (
                <a href={preview.instagramUrl} target="_blank" rel="noreferrer">
                  {preview.instagramUrl}
                </a>
              ) : (
                "Não informado"
              )}
            </strong>
          </article>
          <article>
            <small>VALIDADE</small>
            <strong>{new Date(preview.expiresAt).toLocaleDateString("pt-BR")}</strong>
          </article>
        </div>

        {!loggedIn && (
          <div className="portal-error">
            Para aceitar, entre primeiro na sua conta MODO. Depois volte a este link — ele continua
            válido até {new Date(preview.expiresAt).toLocaleDateString("pt-BR")}.
            <a className="button button-primary button-full" href="/app">
              Entrar na minha conta
            </a>
          </div>
        )}

        {error && <div className="portal-error">{error}</div>}

        <form onSubmit={handleAccept}>
          <fieldset className="mp-permissions-field">
            <legend>O que o parceiro poderá fazer na sua marca</legend>
            {PERMISSION_COPY.map((item) => (
              <label className="mp-check" key={item.key}>
                <input
                  type="checkbox"
                  checked={permissions[item.key]}
                  onChange={(event) =>
                    setPermissions((current) => ({ ...current, [item.key]: event.target.checked }))
                  }
                />
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.hint}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <button className="button button-primary button-full" disabled={submitting || !loggedIn}>
            {submitting ? "Confirmando vínculo..." : "Aceitar vínculo"}
          </button>
        </form>
        <button
          type="button"
          className="button button-outline button-full"
          disabled={declining}
          onClick={() => void handleDecline()}
        >
          {declining ? "Registrando recusa..." : "Recusar convite"}
        </button>
        <small className="invite-company">
          Você pode revogar o vínculo a qualquer momento no portal da marca. O parceiro nunca vê
          seus dados de pagamento.
        </small>
      </section>
    </main>
  );
}
