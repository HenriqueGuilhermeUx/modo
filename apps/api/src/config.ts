import "dotenv/config";
import { z } from "zod";

const emptyToUndefined = (value: unknown) => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
};

const optionalTrimmedString = z.preprocess(emptyToUndefined, z.string().optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.string().url().optional());
const booleanFromEnvironment = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  const normalized = value.trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off", ""].includes(normalized)) return false;
  return value;
}, z.boolean().default(false));

const ConfigSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(4000),
    PUBLIC_API_URL: z.preprocess(
      emptyToUndefined,
      z.string().url().default("http://localhost:4000"),
    ),
    PUBLIC_WEB_URL: z.preprocess(
      emptyToUndefined,
      z.string().url().default("http://localhost:5173"),
    ),
    ALLOWED_ORIGINS: z.preprocess(emptyToUndefined, z.string().default("http://localhost:5173")),
    DIAGNOSTIC_PROVIDER: z.enum(["demo", "n8n", "openai"]).default("demo"),
    DEMO_DIAGNOSTIC_DELAY_MS: z.coerce.number().int().nonnegative().default(2600),
    N8N_DIAGNOSTIC_WEBHOOK_URL: optionalTrimmedString,
    N8N_WEBHOOK_SECRET: optionalTrimmedString,
    CONTENT_PROVIDER: z.enum(["native", "openai", "demo", "n8n"]).default("native"),
    CONTENT_DEMO_DELAY_MS: z.coerce.number().int().nonnegative().default(1800),
    N8N_CONTENT_WEBHOOK_URL: optionalTrimmedString,
    N8N_CONTENT_SECRET: optionalTrimmedString,
    OPENAI_API_KEY: optionalTrimmedString,
    OPENAI_ADS_API_KEY: optionalTrimmedString,
    OPENAI_TEXT_MODEL: z.preprocess(emptyToUndefined, z.string().default("gpt-5-mini")),
    OPENAI_IMAGE_MODEL: z.preprocess(emptyToUndefined, z.string().default("gpt-image-2")),
    VIDEO_IMAGE_MODEL: z.preprocess(emptyToUndefined, z.string().default("gpt-image-2")),
    VIDEO_IMAGE_QUALITY: z.enum(["low", "medium", "high"]).default("low"),
    PEXELS_API_KEY: optionalTrimmedString,
    /** Vídeos de avatar (HeyGen, pay-as-you-go). Sem a chave, o avatar fica desabilitado com aviso. */
    HEYGEN_API_KEY: optionalTrimmedString,
    /** Mapeamento presenterId -> ID do avatar de estoque na HeyGen (JSON, ex.: {"ana-35":"..."}). */
    HEYGEN_AVATAR_IDS_JSON: optionalTrimmedString,
    INTELLIGENCE_PROVIDER: z.enum(["queue", "apify", "n8n"]).default("queue"),
    APIFY_API_BASE_URL: z.preprocess(
      emptyToUndefined,
      z.string().url().default("https://api.apify.com/v2"),
    ),
    APIFY_API_TOKEN: optionalTrimmedString,
    APIFY_MARKET_RADAR_TASK_ID: optionalTrimmedString,
    APIFY_B2B_PROSPECTING_TASK_ID: optionalTrimmedString,
    APIFY_PRICE_MONITORING_TASK_ID: optionalTrimmedString,
    CHANGEDETECTION_BASE_URL: optionalUrl,
    CHANGEDETECTION_API_KEY: optionalTrimmedString,
    SCRAPLING_BASE_URL: optionalUrl,
    SCRAPLING_API_KEY: optionalTrimmedString,
    N8N_INTELLIGENCE_WEBHOOK_URL: optionalUrl,
    N8N_INTELLIGENCE_SECRET: optionalTrimmedString,
    INTELLIGENCE_CALLBACK_SECRET: optionalTrimmedString,
    INTELLIGENCE_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
    SMARTBOTS_DISPATCH_PROVIDER: z.enum(["queue", "direct", "n8n"]).default("queue"),
    SMARTBOTS_PARTNER_ENDPOINT: optionalUrl,
    SMARTBOTS_PARTNER_API_KEY: optionalTrimmedString,
    N8N_SMARTBOTS_WEBHOOK_URL: optionalUrl,
    N8N_SMARTBOTS_SECRET: optionalTrimmedString,
    SMARTBOTS_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),
    DATABASE_URL: optionalTrimmedString,
    DATABASE_SSL: booleanFromEnvironment,
    AUTH_SESSION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    ENABLE_DEMO_BILLING: booleanFromEnvironment,
    PAYMENTS_PROVIDER: z.enum(["disabled", "woovi"]).default("disabled"),
    WOOVI_APP_ID: optionalTrimmedString,
    WOOVI_WEBHOOK_AUTHORIZATION: optionalTrimmedString,
    STRIPE_SECRET_KEY: optionalTrimmedString,
    STRIPE_WEBHOOK_SECRET: optionalTrimmedString,
    STRIPE_PRICE_IDS_JSON: optionalTrimmedString,
    STRIPE_TRIAL_DAYS: z.coerce.number().int().min(0).max(90).default(7),
    REVIEWER_TEST_PASSWORD: optionalTrimmedString,
    RESEND_API_KEY: optionalTrimmedString,
    HUMAN_SUPPORT_EMAIL_FROM: optionalTrimmedString,
    HUMAN_SUPPORT_EMAIL_TO: z.preprocess(
      emptyToUndefined,
      z.string().email().default("henriquecampos66@gmail.com"),
    ),
    HUMAN_SUPPORT_NOTIFICATION_WEBHOOK_URL: optionalUrl,
    HUMAN_SUPPORT_RESPONSE_SLA_BUSINESS_DAYS: z.coerce.number().int().min(1).max(10).default(2),
    LINKEDIN_CLIENT_ID: optionalTrimmedString,
    LINKEDIN_CLIENT_SECRET: optionalTrimmedString,
    LINKEDIN_REDIRECT_URI: optionalTrimmedString,
    LINKEDIN_SCOPES: z.preprocess(
      emptyToUndefined,
      z.string().default("r_liteprofile w_member_social"),
    ),
    LINKEDIN_TOKEN_ENCRYPTION_SECRET: optionalTrimmedString,
    LINKEDIN_API_VERSION: z.preprocess(emptyToUndefined, z.string().default("202607")),
    INSTAGRAM_CLIENT_ID: optionalTrimmedString,
    INSTAGRAM_CLIENT_SECRET: optionalTrimmedString,
    INSTAGRAM_REDIRECT_URI: z.preprocess(
      emptyToUndefined,
      z.string().url().default("https://modo-api-3m10.onrender.com/api/v1/instagram/callback"),
    ),
    INSTAGRAM_TOKEN_ENCRYPTION_SECRET: optionalTrimmedString,
    INSTAGRAM_SCOPES: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .default(
          "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights",
        ),
    ),
    INSTAGRAM_API_VERSION: z.preprocess(emptyToUndefined, z.string().default("v25.0")),
    INSTAGRAM_GRAPH_BASE_URL: z.preprocess(
      emptyToUndefined,
      z.string().url().default("https://graph.instagram.com"),
    ),
    POSTIZ_API_KEY: optionalTrimmedString,
    POSTIZ_BASE_URL: z.preprocess(
      emptyToUndefined,
      z.string().url().default("https://api.postiz.com/public/v1"),
    ),
    CANVA_CLIENT_ID: optionalTrimmedString,
    CANVA_CLIENT_SECRET: optionalTrimmedString,
    CANVA_REDIRECT_URI: optionalUrl,
    CANVA_TOKEN_ENCRYPTION_SECRET: optionalTrimmedString,
    CANVA_SCOPES: z.preprocess(
      emptyToUndefined,
      z.string().default("asset:read asset:write design:content:write design:meta:read"),
    ),
  })
  .superRefine((values, context) => {
    if (values.DIAGNOSTIC_PROVIDER === "n8n") {
      const webhookUrl = z.string().url().safeParse(values.N8N_DIAGNOSTIC_WEBHOOK_URL);
      if (!webhookUrl.success) {
        context.addIssue({
          code: "custom",
          path: ["N8N_DIAGNOSTIC_WEBHOOK_URL"],
          message: "Informe uma URL válida quando DIAGNOSTIC_PROVIDER=n8n.",
        });
      }
      if (!values.N8N_WEBHOOK_SECRET) {
        context.addIssue({
          code: "custom",
          path: ["N8N_WEBHOOK_SECRET"],
          message: "Informe um segredo quando DIAGNOSTIC_PROVIDER=n8n.",
        });
      }
    }

    if (values.DIAGNOSTIC_PROVIDER === "openai" && !values.OPENAI_API_KEY) {
      context.addIssue({
        code: "custom",
        path: ["OPENAI_API_KEY"],
        message: "Informe OPENAI_API_KEY quando DIAGNOSTIC_PROVIDER=openai.",
      });
    }

    if (values.INTELLIGENCE_PROVIDER === "apify" && !values.APIFY_API_TOKEN) {
      context.addIssue({
        code: "custom",
        path: ["APIFY_API_TOKEN"],
        message: "Informe o token do Apify quando INTELLIGENCE_PROVIDER=apify.",
      });
    }

    if (values.INTELLIGENCE_PROVIDER === "n8n") {
      if (!values.N8N_INTELLIGENCE_WEBHOOK_URL) {
        context.addIssue({
          code: "custom",
          path: ["N8N_INTELLIGENCE_WEBHOOK_URL"],
          message: "Informe o webhook do n8n quando INTELLIGENCE_PROVIDER=n8n.",
        });
      }
      if (!values.N8N_INTELLIGENCE_SECRET) {
        context.addIssue({
          code: "custom",
          path: ["N8N_INTELLIGENCE_SECRET"],
          message: "Informe o segredo do n8n quando INTELLIGENCE_PROVIDER=n8n.",
        });
      }
      if (!values.INTELLIGENCE_CALLBACK_SECRET) {
        context.addIssue({
          code: "custom",
          path: ["INTELLIGENCE_CALLBACK_SECRET"],
          message: "Informe o segredo de callback quando INTELLIGENCE_PROVIDER=n8n.",
        });
      }
    }

    if (values.SMARTBOTS_DISPATCH_PROVIDER === "direct") {
      if (!values.SMARTBOTS_PARTNER_ENDPOINT) {
        context.addIssue({
          code: "custom",
          path: ["SMARTBOTS_PARTNER_ENDPOINT"],
          message: "Informe o endpoint da SmartBots quando SMARTBOTS_DISPATCH_PROVIDER=direct.",
        });
      }
      if (!values.SMARTBOTS_PARTNER_API_KEY) {
        context.addIssue({
          code: "custom",
          path: ["SMARTBOTS_PARTNER_API_KEY"],
          message: "Informe a chave de parceiro quando SMARTBOTS_DISPATCH_PROVIDER=direct.",
        });
      }
    }

    if (values.SMARTBOTS_DISPATCH_PROVIDER === "n8n") {
      if (!values.N8N_SMARTBOTS_WEBHOOK_URL) {
        context.addIssue({
          code: "custom",
          path: ["N8N_SMARTBOTS_WEBHOOK_URL"],
          message: "Informe o webhook do n8n quando SMARTBOTS_DISPATCH_PROVIDER=n8n.",
        });
      }
      if (!values.N8N_SMARTBOTS_SECRET) {
        context.addIssue({
          code: "custom",
          path: ["N8N_SMARTBOTS_SECRET"],
          message: "Informe o segredo do webhook quando SMARTBOTS_DISPATCH_PROVIDER=n8n.",
        });
      }
    }

    if (values.PAYMENTS_PROVIDER === "woovi") {
      if (!values.WOOVI_APP_ID) {
        context.addIssue({
          code: "custom",
          path: ["WOOVI_APP_ID"],
          message: "Informe o AppID da Woovi.",
        });
      }
      if (!values.WOOVI_WEBHOOK_AUTHORIZATION) {
        context.addIssue({
          code: "custom",
          path: ["WOOVI_WEBHOOK_AUTHORIZATION"],
          message: "Informe a autorização secreta do webhook Woovi.",
        });
      }
    }

    // Stripe é aditivo ao Pix/Woovi e não muda PAYMENTS_PROVIDER: basta a
    // chave secreta presente para habilitar o checkout por cartão.
    if (values.STRIPE_SECRET_KEY) {
      if (!values.STRIPE_WEBHOOK_SECRET) {
        context.addIssue({
          code: "custom",
          path: ["STRIPE_WEBHOOK_SECRET"],
          message: "Informe o segredo do webhook Stripe quando STRIPE_SECRET_KEY estiver presente.",
        });
      }
      if (!values.STRIPE_PRICE_IDS_JSON) {
        context.addIssue({
          code: "custom",
          path: ["STRIPE_PRICE_IDS_JSON"],
          message:
            "Informe STRIPE_PRICE_IDS_JSON (mapa plano -> price_id) quando STRIPE_SECRET_KEY estiver presente.",
        });
      } else {
        try {
          const parsed = JSON.parse(values.STRIPE_PRICE_IDS_JSON);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("invalid");
          }
        } catch {
          context.addIssue({
            code: "custom",
            path: ["STRIPE_PRICE_IDS_JSON"],
            message: "STRIPE_PRICE_IDS_JSON deve ser um JSON válido (mapa plano -> price_id).",
          });
        }
      }
    }
  });

const parsed = ConfigSchema.parse(process.env);

export const config = {
  ...parsed,
  N8N_WEBHOOK_SECRET: parsed.N8N_WEBHOOK_SECRET ?? "",
  N8N_CONTENT_SECRET: parsed.N8N_CONTENT_SECRET ?? "",
  OPENAI_API_KEY: parsed.OPENAI_API_KEY ?? "",
  OPENAI_ADS_API_KEY: parsed.OPENAI_ADS_API_KEY ?? "",
  PEXELS_API_KEY: parsed.PEXELS_API_KEY ?? "",
  HEYGEN_API_KEY: parsed.HEYGEN_API_KEY ?? "",
  HEYGEN_AVATAR_IDS_JSON: parsed.HEYGEN_AVATAR_IDS_JSON ?? "",
  APIFY_API_TOKEN: parsed.APIFY_API_TOKEN ?? "",
  CHANGEDETECTION_API_KEY: parsed.CHANGEDETECTION_API_KEY ?? "",
  SCRAPLING_API_KEY: parsed.SCRAPLING_API_KEY ?? "",
  N8N_INTELLIGENCE_SECRET: parsed.N8N_INTELLIGENCE_SECRET ?? "",
  INTELLIGENCE_CALLBACK_SECRET: parsed.INTELLIGENCE_CALLBACK_SECRET ?? "",
  N8N_SMARTBOTS_SECRET: parsed.N8N_SMARTBOTS_SECRET ?? "",
  SMARTBOTS_PARTNER_API_KEY: parsed.SMARTBOTS_PARTNER_API_KEY ?? "",
  REVIEWER_TEST_PASSWORD: parsed.REVIEWER_TEST_PASSWORD ?? "",
  RESEND_API_KEY: parsed.RESEND_API_KEY ?? "",
  HUMAN_SUPPORT_EMAIL_FROM: parsed.HUMAN_SUPPORT_EMAIL_FROM ?? "",
  INSTAGRAM_CLIENT_ID: parsed.INSTAGRAM_CLIENT_ID ?? "",
  INSTAGRAM_CLIENT_SECRET: parsed.INSTAGRAM_CLIENT_SECRET ?? "",
  INSTAGRAM_TOKEN_ENCRYPTION_SECRET: parsed.INSTAGRAM_TOKEN_ENCRYPTION_SECRET ?? "",
  POSTIZ_API_KEY: parsed.POSTIZ_API_KEY ?? "",
  STRIPE_SECRET_KEY: parsed.STRIPE_SECRET_KEY ?? "",
  STRIPE_WEBHOOK_SECRET: parsed.STRIPE_WEBHOOK_SECRET ?? "",
  STRIPE_PRICE_IDS_JSON: parsed.STRIPE_PRICE_IDS_JSON ?? "",
  allowedOrigins: parsed.ALLOWED_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
};
