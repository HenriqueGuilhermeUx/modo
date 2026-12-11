-- DocWallet escondido (rodada 3): dedupe idempotente de webhook por eventId.
-- NAO APLICADO por esta PR. Rodar manualmente apos review, antes de ligar
-- DOCWALLET_HIDDEN_ENABLED / cadastrar o webhook no backend.
create table if not exists public.docwallet_webhook_events (
  event_id text primary key,
  event_type text not null,
  signature_id text,
  received_at timestamptz not null default now()
);
-- Supabase (SindCopilot/NexJud): sem policies = so service role acessa.
-- Modo (Postgres proprio): a linha abaixo e inofensiva se RLS nao existir;
-- remover se o banco nao suportar. alter table ... enable row level security;
