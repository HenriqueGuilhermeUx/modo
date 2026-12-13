import type { StoredLeadRequest } from "./lead-request-service.js";

/**
 * Notifica um novo pedido de "Leads sob consulta" usando o mesmo pipe
 * Resend/webhook já configurado para alertas internos da MODO
 * (RESEND_API_KEY + HUMAN_SUPPORT_EMAIL_FROM/TO). Nenhum serviço novo.
 */

interface Options {
  resendApiKey?: string;
  emailFrom?: string;
  emailTo?: string;
  webhookUrl?: string;
  timeoutMs?: number;
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export class LeadRequestNotifier {
  private readonly resendApiKey?: string;
  private readonly emailFrom?: string;
  private readonly emailTo: string;
  private readonly webhookUrl?: string;
  private readonly timeoutMs: number;

  constructor(options: Options = {}) {
    this.resendApiKey = options.resendApiKey?.trim() || undefined;
    this.emailFrom = options.emailFrom?.trim() || undefined;
    this.emailTo = options.emailTo?.trim() || "henriquecampos66@gmail.com";
    this.webhookUrl = options.webhookUrl?.trim() || undefined;
    this.timeoutMs = Math.min(15_000, Math.max(1_000, options.timeoutMs || 8_000));
  }

  get configured() {
    return Boolean((this.resendApiKey && this.emailFrom) || this.webhookUrl);
  }

  async notifyNewRequest(request: StoredLeadRequest): Promise<boolean> {
    const kindLabel =
      request.kind === "free_test"
        ? "Geração de teste GRÁTIS (assinante)"
        : "Sob consulta (cotação + Pix avulso)";
    const subject = `[MODO] Novo pedido de leads · ${request.segment} · ${request.city}`;
    const lines = [
      "Novo pedido de Leads sob consulta recebido.",
      "",
      `Tipo: ${kindLabel}`,
      `Segmento: ${request.segment}`,
      `Cidade/região: ${request.city}`,
      `Cargo decisor: ${request.decisionRole}`,
      `Quantidade: ${request.quantity} leads`,
      `O que o cliente vende: ${request.offer}`,
      "",
      `Nome: ${request.contactName}`,
      `E-mail: ${request.contactEmail}`,
      `WhatsApp: ${request.contactWhatsapp}`,
      request.organizationId ? `Conta (organização): ${request.organizationId}` : "Visitante (sem conta)",
      `Pedido: ${request.id}`,
      `Recebido em: ${request.createdAt}`,
      "",
      request.kind === "free_test"
        ? "Próximo passo: entregar em até 1 dia útil, sem cobrança."
        : "Próximo passo: enviar cotação por e-mail/WhatsApp; entrega em até 1 dia útil após o Pix avulso.",
    ];
    const text = lines.join("\n");
    const attempts: Promise<void>[] = [];

    if (this.resendApiKey && this.emailFrom) {
      attempts.push(this.sendEmail({ subject, text, replyTo: request.contactEmail }));
    }
    if (this.webhookUrl) {
      attempts.push(
        this.sendWebhook({ type: "lead_request_created", subject, request }),
      );
    }

    if (!attempts.length) {
      console.warn("[MODO_LEAD_REQUEST_NOTIFICATION_NOT_CONFIGURED]", {
        requestId: request.id,
        emailTo: this.emailTo,
      });
      return false;
    }

    const results = await Promise.allSettled(attempts);
    const failures = results.filter((result) => result.status === "rejected");
    if (failures.length === results.length) {
      console.warn("[MODO_LEAD_REQUEST_NOTIFICATION_FAILED]", {
        requestId: request.id,
        failures: failures.length,
      });
      return false;
    }
    if (failures.length) {
      console.warn("[MODO_LEAD_REQUEST_NOTIFICATION_PARTIAL_FAILURE]", {
        requestId: request.id,
        failures: failures.length,
      });
    }
    return true;
  }

  private async sendEmail(input: { subject: string; text: string; replyTo: string }) {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.resendApiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: this.emailFrom,
        to: [this.emailTo],
        reply_to: input.replyTo,
        subject: input.subject,
        text: input.text,
        html: `<div style="font-family:Arial,sans-serif;color:#0d1b3e;line-height:1.6"><h2>Novo pedido de Leads sob consulta</h2><p>${escapeHtml(input.text).replace(/\n/g, "<br>")}</p></div>`,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 500);
      throw new Error(`Resend respondeu ${response.status}: ${detail}`);
    }
  }

  private async sendWebhook(payload: Record<string, unknown>) {
    const response = await fetch(this.webhookUrl!, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 500);
      throw new Error(`Webhook respondeu ${response.status}: ${detail}`);
    }
  }
}
