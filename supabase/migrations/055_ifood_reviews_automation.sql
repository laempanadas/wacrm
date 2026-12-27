-- ============================================================
-- Migration 055: Automação de Avaliações iFood (Review API v2.0) + Piloto Automático IA
--
-- 100% aditiva e idempotente:
--   1. `ifood_review_settings` — Credenciais próprias do App separado de Review v2.0
--      (AES-256-GCM, sem sobrescrever o App do Financial v3.0), modo Piloto Automático
--      (full_autopilot / grace_period_autopilot / manual_negative) e cache do `/summary`.
--   2. `ifood_reviews` — Histórico idempotente de avaliações V2 (`PUBLIC`/`PRIVATE`),
--      prazo oficial de 6 dias para resposta, tags operacionais da cozinha, rascunho IA
--      e resposta publicada (`10..300` caracteres).
--   3. Políticas RLS estritas (`is_account_member(account_id, 'admin')`).
-- ============================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.touch_ifood_reviews_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ============================================================
-- 1. CONFIGURAÇÕES & CREDENCIAIS DO APP SEPARADO DE REVIEW v2.0
-- ============================================================
CREATE TABLE IF NOT EXISTS public.ifood_review_settings (
  account_id                 uuid PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  merchant_id                text DEFAULT NULL,
  client_id                  text DEFAULT NULL,
  client_secret_encrypted    text DEFAULT NULL,
  access_token_encrypted     text DEFAULT NULL,
  refresh_token_encrypted    text DEFAULT NULL,
  token_expires_at           timestamptz DEFAULT NULL,
  connection_status          text NOT NULL DEFAULT 'not_configured'
    CHECK (connection_status IN ('not_configured', 'configured_pending_activation', 'connected', 'error')),
  homologation_mode          boolean NOT NULL DEFAULT false,
  is_enabled                 boolean NOT NULL DEFAULT true,
  automation_mode            text NOT NULL DEFAULT 'full_autopilot'
    CHECK (automation_mode IN ('full_autopilot', 'grace_period_autopilot', 'manual_negative')),
  grace_period_hours         integer NOT NULL DEFAULT 12
    CHECK (grace_period_hours >= 1 AND grace_period_hours <= 96),
  brand_signature            text NOT NULL DEFAULT 'Equipe La Empanadas'
    CHECK (length(btrim(brand_signature)) <= 60),
  cached_score               numeric(4,2) DEFAULT NULL,
  cached_valid_reviews_count integer DEFAULT NULL,
  cached_total_reviews_count integer DEFAULT NULL,
  summary_updated_at         timestamptz DEFAULT NULL,
  last_sync_at               timestamptz DEFAULT NULL,
  last_error                 text DEFAULT NULL,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS ifood_review_settings_updated_at ON public.ifood_review_settings;
CREATE TRIGGER ifood_review_settings_updated_at
  BEFORE UPDATE ON public.ifood_review_settings
  FOR EACH ROW EXECUTE FUNCTION public.touch_ifood_reviews_updated_at();

-- ============================================================
-- 2. AVALIAÇÕES IFOOD v2.0 E FILA DE RESPOSTA AUTOMATIZADA
-- ============================================================
CREATE TABLE IF NOT EXISTS public.ifood_reviews (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id             uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  merchant_id            text NOT NULL CHECK (length(btrim(merchant_id)) > 0),
  external_review_id     text NOT NULL CHECK (length(btrim(external_review_id)) > 0),
  external_order_id      text DEFAULT NULL,
  short_order_number     text DEFAULT NULL,
  customer_name          text DEFAULT NULL,
  score                  numeric(3,1) NOT NULL CHECK (score >= 1 AND score <= 5),
  comment                text DEFAULT NULL,
  has_comment            boolean NOT NULL DEFAULT false,
  visibility             text NOT NULL DEFAULT 'PUBLIC'
    CHECK (visibility IN ('PUBLIC', 'PRIVATE')),
  ifood_status           text NOT NULL DEFAULT 'NOT_REPLIED',
  questions              jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(questions) = 'array'),
  replies                jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(replies) = 'array'),
  order_items_summary    text DEFAULT NULL,
  review_created_at      timestamptz NOT NULL,
  reply_deadline_at      timestamptz NOT NULL,
  attention_tags         text[] NOT NULL DEFAULT ARRAY[]::text[],
  reply_status           text NOT NULL DEFAULT 'pending'
    CHECK (
      reply_status IN (
        'pending',
        'scheduled_auto',
        'needs_approval',
        'auto_replied',
        'manual_replied',
        'already_replied_ifood',
        'expired',
        'failed'
      )
    ),
  ai_draft_reply         text DEFAULT NULL,
  published_reply_text   text DEFAULT NULL,
  scheduled_auto_send_at timestamptz DEFAULT NULL,
  replied_at             timestamptz DEFAULT NULL,
  last_reply_error       text DEFAULT NULL,
  raw_payload            jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(raw_payload) = 'object'),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, external_review_id)
);

CREATE INDEX IF NOT EXISTS idx_ifood_reviews_account_created
  ON public.ifood_reviews (account_id, review_created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ifood_reviews_account_status
  ON public.ifood_reviews (account_id, reply_status, scheduled_auto_send_at);

DROP TRIGGER IF EXISTS ifood_reviews_updated_at ON public.ifood_reviews;
CREATE TRIGGER ifood_reviews_updated_at
  BEFORE UPDATE ON public.ifood_reviews
  FOR EACH ROW EXECUTE FUNCTION public.touch_ifood_reviews_updated_at();

-- ============================================================
-- 3. ROW LEVEL SECURITY (RESTRITO A OWNER E ADMIN)
-- ============================================================
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'ifood_review_settings',
    'ifood_reviews'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', tbl || '_admin_select', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT USING (is_account_member(account_id, ''admin''));',
      tbl || '_admin_select',
      tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', tbl || '_admin_insert', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (is_account_member(account_id, ''admin''));',
      tbl || '_admin_insert',
      tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', tbl || '_admin_update', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR UPDATE USING (is_account_member(account_id, ''admin'')) WITH CHECK (is_account_member(account_id, ''admin''));',
      tbl || '_admin_update',
      tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', tbl || '_admin_delete', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR DELETE USING (is_account_member(account_id, ''admin''));',
      tbl || '_admin_delete',
      tbl
    );
  END LOOP;
END $$;

COMMIT;
