-- ============================================================
-- Migration 054: Gestão Financeira Multi-Canal, Engenharia de Cardápio (CMV & Markup),
--                Ledger iFood Financial v3.0, Repasses e DRE Gerencial
--
-- 100% aditiva e idempotente (nenhuma coluna/política existente de `orders` ou `menu_items` é removida):
--   1. `orders` (evolução aditiva multi-canal: channel, external_order_id, gross/delivery/discount/subsidy/net, competence_date)
--   2. `financial_settings` — Impostos, taxas por meio de pagamento, taxas por canal (Cardápio, WhatsApp, iFood, Keeta, 99Food) e Markup mínimo
--   3. `financial_categories` — Plano de Contas Gerencial padronizado para Food Service / DRE
--   4. `financial_ingredients` + `financial_ingredient_price_history` — Insumos, embalagens, fator de correção/perda e inflação
--   5. `financial_subrecipes` + `financial_subrecipe_items` — Sub-receitas e bases (Massa, Recheios em batelada)
--   6. `menu_item_cost_sheets` + `menu_item_cost_items` — Fichas técnicas (`product_recipes`) 1:1 com `menu_items` e Combos
--   7. `menu_item_channel_mappings` — Mapeamento `external_sku` e preço específico por canal para baixa/CMV automático na Etapa 2 (iFood/Keeta/99Food)
--   8. `financial_order_items` + `order_financial_snapshots` — Snapshot imutável de `unit_cost_cmv_cents` no momento da venda
--   9. `financial_ledger_events` — Ledger idempotente compatível com iFood Financial v3.0 (`/financial-events`)
--  10. `financial_settlements` — Repasses e conciliação bancária (`/settlements`)
--  11. `financial_entries` — Despesas Operacionais/Fixas e Receitas Avulsas (`expenses`) com recorrência mensal
--  12. `financial_channel_credentials` — Credenciais encriptadas (AES-256-GCM) por loja (`account_id`) e canal
--  13. Políticas RLS estritas (`is_account_member(account_id, 'admin')`)
-- ============================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.touch_financial_updated_at()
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
-- 1. EVOLUÇÃO ADITIVA MULTI-CANAL EM `public.orders`
-- ============================================================
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS channel text DEFAULT 'WHATSAPP',
  ADD COLUMN IF NOT EXISTS external_order_id text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS gross_amount_cents integer DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS delivery_fee_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS merchant_discount_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS platform_subsidy_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_amount_cents integer DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS competence_date date DEFAULT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_account_channel_external_id
  ON public.orders (account_id, channel, external_order_id)
  WHERE external_order_id IS NOT NULL AND length(btrim(external_order_id)) > 0;

-- ============================================================
-- 2. CONFIGURAÇÕES FINANCEIRAS, FISCAIS E TAXAS POR CANAL
-- ============================================================
CREATE TABLE IF NOT EXISTS public.financial_settings (
  account_id                        uuid PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  default_tax_pct                   numeric(6,2) NOT NULL DEFAULT 6.00
    CHECK (default_tax_pct >= 0 AND default_tax_pct <= 60),
  default_delivery_rider_cost_cents integer NOT NULL DEFAULT 800
    CHECK (default_delivery_rider_cost_cents >= 0),
  target_cmv_pct                    numeric(6,2) NOT NULL DEFAULT 30.00
    CHECK (target_cmv_pct > 0 AND target_cmv_pct < 100),
  min_healthy_markup                numeric(6,2) NOT NULL DEFAULT 2.50
    CHECK (min_healthy_markup >= 1.00 AND min_healthy_markup <= 20.00),
  target_profit_pct                 numeric(6,2) NOT NULL DEFAULT 15.00
    CHECK (target_profit_pct >= 0 AND target_profit_pct < 90),
  fixed_cost_allocation_pct         numeric(6,2) NOT NULL DEFAULT 25.00
    CHECK (fixed_cost_allocation_pct >= 0 AND fixed_cost_allocation_pct < 90),
  default_payment_fee_pct           numeric(6,2) NOT NULL DEFAULT 3.49
    CHECK (default_payment_fee_pct >= 0 AND default_payment_fee_pct <= 50),
  payment_fee_rules                 jsonb NOT NULL DEFAULT '{"mercado_pago":{"pct":4.99,"fixed_cents":0},"pix":{"pct":0.99,"fixed_cents":0},"cartao":{"pct":3.49,"fixed_cents":0},"dinheiro":{"pct":0,"fixed_cents":0},"na_retirada":{"pct":2.49,"fixed_cents":0}}'::jsonb
    CHECK (jsonb_typeof(payment_fee_rules) = 'object'),
  channel_configs                   jsonb NOT NULL DEFAULT '{"CARDAPIO_PROPRIO":{"commission_pct":0,"payment_fee_pct":3.49,"tax_pct":6.0,"fixed_fee_cents":0},"WHATSAPP":{"commission_pct":0,"payment_fee_pct":2.99,"tax_pct":6.0,"fixed_fee_cents":0},"IFOOD":{"commission_pct":12.0,"payment_fee_pct":3.20,"tax_pct":6.0,"fixed_fee_cents":0},"KEETA":{"commission_pct":10.0,"payment_fee_pct":3.20,"tax_pct":6.0,"fixed_fee_cents":0},"99FOOD":{"commission_pct":12.0,"payment_fee_pct":3.20,"tax_pct":6.0,"fixed_fee_cents":0}}'::jsonb
    CHECK (jsonb_typeof(channel_configs) = 'object'),
  created_at                        timestamptz NOT NULL DEFAULT now(),
  updated_at                        timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.financial_settings
  ADD COLUMN IF NOT EXISTS min_healthy_markup numeric(6,2) NOT NULL DEFAULT 2.50,
  ADD COLUMN IF NOT EXISTS channel_configs jsonb NOT NULL DEFAULT '{"CARDAPIO_PROPRIO":{"commission_pct":0,"payment_fee_pct":3.49,"tax_pct":6.0,"fixed_fee_cents":0},"WHATSAPP":{"commission_pct":0,"payment_fee_pct":2.99,"tax_pct":6.0,"fixed_fee_cents":0},"IFOOD":{"commission_pct":12.0,"payment_fee_pct":3.20,"tax_pct":6.0,"fixed_fee_cents":0},"KEETA":{"commission_pct":10.0,"payment_fee_pct":3.20,"tax_pct":6.0,"fixed_fee_cents":0},"99FOOD":{"commission_pct":12.0,"payment_fee_pct":3.20,"tax_pct":6.0,"fixed_fee_cents":0}}'::jsonb;

DROP TRIGGER IF EXISTS financial_settings_updated_at ON public.financial_settings;
CREATE TRIGGER financial_settings_updated_at
  BEFORE UPDATE ON public.financial_settings
  FOR EACH ROW EXECUTE FUNCTION public.touch_financial_updated_at();

-- ============================================================
-- 3. PLANO DE CONTAS GERENCIAL (MAPEADO PARA O DRE)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.financial_categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  code        text NOT NULL CHECK (length(btrim(code)) > 0),
  name        text NOT NULL CHECK (length(btrim(name)) > 0),
  direction   text NOT NULL CHECK (direction IN ('inflow', 'outflow')),
  dre_group   text NOT NULL CHECK (
    dre_group IN (
      'gross_revenue',
      'sales_deductions',
      'taxes_on_sales',
      'cogs_purchases',
      'variable_selling',
      'fixed_payroll',
      'fixed_occupancy',
      'fixed_utilities',
      'fixed_marketing',
      'fixed_packaging_extra',
      'fixed_admin',
      'financial_expenses',
      'non_operating'
    )
  ),
  is_system   boolean NOT NULL DEFAULT false,
  sort_order  integer NOT NULL DEFAULT 0,
  archived_at timestamptz DEFAULT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_financial_categories_account_code
  ON public.financial_categories (account_id, lower(btrim(code)))
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_financial_categories_account_dre
  ON public.financial_categories (account_id, dre_group, sort_order)
  WHERE archived_at IS NULL;

DROP TRIGGER IF EXISTS financial_categories_updated_at ON public.financial_categories;
CREATE TRIGGER financial_categories_updated_at
  BEFORE UPDATE ON public.financial_categories
  FOR EACH ROW EXECUTE FUNCTION public.touch_financial_updated_at();

-- ============================================================
-- 4. INSUMOS (`ingredients`), EMBALAGENS E HISTÓRICO DE PREÇOS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.financial_ingredients (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name                text NOT NULL CHECK (length(btrim(name)) > 0),
  kind                text NOT NULL DEFAULT 'ingredient'
    CHECK (kind IN ('ingredient', 'packaging', 'resale')),
  purchase_unit       text NOT NULL
    CHECK (purchase_unit IN ('kg', 'g', 'l', 'ml', 'un')),
  purchase_qty        numeric(14,4) NOT NULL CHECK (purchase_qty > 0),
  purchase_cost_cents integer NOT NULL CHECK (purchase_cost_cents >= 0),
  yield_pct           numeric(6,2) NOT NULL DEFAULT 100.00
    CHECK (yield_pct > 0 AND yield_pct <= 100),
  loss_pct            numeric(6,2) GENERATED ALWAYS AS (100.00 - yield_pct) STORED,
  supplier            text DEFAULT NULL,
  notes               text DEFAULT NULL,
  archived_at         timestamptz DEFAULT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_financial_ingredients_account_active
  ON public.financial_ingredients (account_id, kind, name)
  WHERE archived_at IS NULL;

DROP TRIGGER IF EXISTS financial_ingredients_updated_at ON public.financial_ingredients;
CREATE TRIGGER financial_ingredients_updated_at
  BEFORE UPDATE ON public.financial_ingredients
  FOR EACH ROW EXECUTE FUNCTION public.touch_financial_updated_at();

CREATE TABLE IF NOT EXISTS public.financial_ingredient_price_history (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  ingredient_id       uuid NOT NULL REFERENCES public.financial_ingredients(id) ON DELETE CASCADE,
  previous_cost_cents integer NOT NULL CHECK (previous_cost_cents >= 0),
  new_cost_cents      integer NOT NULL CHECK (new_cost_cents >= 0),
  purchase_qty        numeric(14,4) NOT NULL CHECK (purchase_qty > 0),
  purchase_unit       text NOT NULL CHECK (purchase_unit IN ('kg', 'g', 'l', 'ml', 'un')),
  changed_by          uuid DEFAULT NULL,
  changed_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fin_ing_price_hist_ingredient
  ON public.financial_ingredient_price_history (account_id, ingredient_id, changed_at DESC);

-- ============================================================
-- 5. SUB-RECEITAS / BASES DE PRODUÇÃO
-- ============================================================
CREATE TABLE IF NOT EXISTS public.financial_subrecipes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(btrim(name)) > 0),
  yield_qty   numeric(14,4) NOT NULL CHECK (yield_qty > 0),
  yield_unit  text NOT NULL CHECK (yield_unit IN ('kg', 'g', 'l', 'ml', 'un')),
  notes       text DEFAULT NULL,
  archived_at timestamptz DEFAULT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_financial_subrecipes_account_active
  ON public.financial_subrecipes (account_id, name)
  WHERE archived_at IS NULL;

DROP TRIGGER IF EXISTS financial_subrecipes_updated_at ON public.financial_subrecipes;
CREATE TRIGGER financial_subrecipes_updated_at
  BEFORE UPDATE ON public.financial_subrecipes
  FOR EACH ROW EXECUTE FUNCTION public.touch_financial_updated_at();

CREATE TABLE IF NOT EXISTS public.financial_subrecipe_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  subrecipe_id  uuid NOT NULL REFERENCES public.financial_subrecipes(id) ON DELETE CASCADE,
  ingredient_id uuid NOT NULL REFERENCES public.financial_ingredients(id) ON DELETE RESTRICT,
  quantity      numeric(14,4) NOT NULL CHECK (quantity > 0),
  usage_unit    text NOT NULL CHECK (usage_unit IN ('kg', 'g', 'l', 'ml', 'un')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_financial_subrecipe_items_subrecipe
  ON public.financial_subrecipe_items (account_id, subrecipe_id);

-- ============================================================
-- 6. FICHAS TÉCNICAS (`product_recipes`) E MAPEAMENTO `external_sku` POR CANAL
-- ============================================================
CREATE TABLE IF NOT EXISTS public.menu_item_cost_sheets (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id               uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  menu_item_id             uuid NOT NULL REFERENCES public.menu_items(id) ON DELETE CASCADE,
  cost_mode                text NOT NULL DEFAULT 'technical_sheet'
    CHECK (cost_mode IN ('technical_sheet', 'direct_cost', 'combo')),
  direct_cost_cents        integer NOT NULL DEFAULT 0 CHECK (direct_cost_cents >= 0),
  packaging_cost_cents     integer NOT NULL DEFAULT 0 CHECK (packaging_cost_cents >= 0),
  delivery_packaging_cents integer NOT NULL DEFAULT 0 CHECK (delivery_packaging_cents >= 0),
  target_profit_pct        numeric(6,2) DEFAULT NULL
    CHECK (target_profit_pct IS NULL OR (target_profit_pct >= 0 AND target_profit_pct < 90)),
  notes                    text DEFAULT NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, menu_item_id)
);

CREATE INDEX IF NOT EXISTS idx_menu_item_cost_sheets_account
  ON public.menu_item_cost_sheets (account_id, menu_item_id);

DROP TRIGGER IF EXISTS menu_item_cost_sheets_updated_at ON public.menu_item_cost_sheets;
CREATE TRIGGER menu_item_cost_sheets_updated_at
  BEFORE UPDATE ON public.menu_item_cost_sheets
  FOR EACH ROW EXECUTE FUNCTION public.touch_financial_updated_at();

CREATE TABLE IF NOT EXISTS public.menu_item_cost_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  cost_sheet_id      uuid NOT NULL REFERENCES public.menu_item_cost_sheets(id) ON DELETE CASCADE,
  component_type     text NOT NULL
    CHECK (component_type IN ('ingredient', 'subrecipe', 'child_menu_item')),
  ingredient_id      uuid REFERENCES public.financial_ingredients(id) ON DELETE RESTRICT,
  subrecipe_id       uuid REFERENCES public.financial_subrecipes(id) ON DELETE RESTRICT,
  child_menu_item_id uuid REFERENCES public.menu_items(id) ON DELETE RESTRICT,
  quantity           numeric(14,4) NOT NULL CHECK (quantity > 0),
  usage_unit         text NOT NULL DEFAULT 'un'
    CHECK (usage_unit IN ('kg', 'g', 'l', 'ml', 'un')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT menu_item_cost_items_target_check CHECK (
    (component_type = 'ingredient' AND ingredient_id IS NOT NULL AND subrecipe_id IS NULL AND child_menu_item_id IS NULL)
    OR (component_type = 'subrecipe' AND subrecipe_id IS NOT NULL AND ingredient_id IS NULL AND child_menu_item_id IS NULL)
    OR (component_type = 'child_menu_item' AND child_menu_item_id IS NOT NULL AND ingredient_id IS NULL AND subrecipe_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_menu_item_cost_items_sheet
  ON public.menu_item_cost_items (account_id, cost_sheet_id);

CREATE TABLE IF NOT EXISTS public.menu_item_channel_mappings (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  menu_item_id        uuid NOT NULL REFERENCES public.menu_items(id) ON DELETE CASCADE,
  channel             text NOT NULL
    CHECK (channel IN ('CARDAPIO_PROPRIO', 'WHATSAPP', 'IFOOD', 'KEETA', '99FOOD')),
  external_sku        text DEFAULT NULL,
  channel_price_cents integer DEFAULT NULL CHECK (channel_price_cents IS NULL OR channel_price_cents >= 0),
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, menu_item_id, channel)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_menu_channel_mappings_external_sku
  ON public.menu_item_channel_mappings (account_id, channel, lower(btrim(external_sku)))
  WHERE external_sku IS NOT NULL AND length(btrim(external_sku)) > 0;

DROP TRIGGER IF EXISTS menu_item_channel_mappings_updated_at ON public.menu_item_channel_mappings;
CREATE TRIGGER menu_item_channel_mappings_updated_at
  BEFORE UPDATE ON public.menu_item_channel_mappings
  FOR EACH ROW EXECUTE FUNCTION public.touch_financial_updated_at();

-- ============================================================
-- 7. ITENS VENDIDOS COM SNAPSHOT DE CMV (`order_items`) & SNAPSHOT DO PEDIDO
-- ============================================================
CREATE TABLE IF NOT EXISTS public.financial_order_items (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  order_id            uuid REFERENCES public.orders(id) ON DELETE CASCADE,
  external_order_id   text DEFAULT NULL,
  channel             text NOT NULL DEFAULT 'WHATSAPP'
    CHECK (channel IN ('CARDAPIO_PROPRIO', 'WHATSAPP', 'IFOOD', 'KEETA', '99FOOD')),
  menu_item_id        uuid REFERENCES public.menu_items(id) ON DELETE SET NULL,
  external_sku        text DEFAULT NULL,
  name                text NOT NULL,
  quantity            numeric(12,3) NOT NULL CHECK (quantity > 0),
  unit_price_cents    integer NOT NULL CHECK (unit_price_cents >= 0),
  unit_cost_cmv_cents integer NOT NULL DEFAULT 0 CHECK (unit_cost_cmv_cents >= 0),
  competence_date     date NOT NULL DEFAULT CURRENT_DATE,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_financial_order_items_account_date
  ON public.financial_order_items (account_id, competence_date DESC, channel);

CREATE INDEX IF NOT EXISTS idx_financial_order_items_order
  ON public.financial_order_items (account_id, order_id);

CREATE TABLE IF NOT EXISTS public.order_financial_snapshots (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id                uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  order_id                  uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  settled_at                timestamptz NOT NULL DEFAULT now(),
  competence_date           date NOT NULL DEFAULT CURRENT_DATE,
  channel                   text NOT NULL DEFAULT 'WHATSAPP'
    CHECK (channel IN ('CARDAPIO_PROPRIO', 'WHATSAPP', 'IFOOD', 'KEETA', '99FOOD')),
  delivery_kind             text NOT NULL DEFAULT 'delivery'
    CHECK (delivery_kind IN ('delivery', 'retirada')),
  payment_method            text NOT NULL DEFAULT 'mercado_pago',
  gross_revenue_cents       integer NOT NULL CHECK (gross_revenue_cents >= 0),
  merchant_discount_cents   integer NOT NULL DEFAULT 0 CHECK (merchant_discount_cents >= 0),
  platform_subsidy_cents    integer NOT NULL DEFAULT 0 CHECK (platform_subsidy_cents >= 0),
  tax_cents                 integer NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  commission_cents          integer NOT NULL DEFAULT 0 CHECK (commission_cents >= 0),
  payment_fee_cents         integer NOT NULL DEFAULT 0 CHECK (payment_fee_cents >= 0),
  delivery_rider_cost_cents integer NOT NULL DEFAULT 0 CHECK (delivery_rider_cost_cents >= 0),
  packaging_cost_cents      integer NOT NULL DEFAULT 0 CHECK (packaging_cost_cents >= 0),
  theoretical_cmv_cents     integer NOT NULL DEFAULT 0 CHECK (theoretical_cmv_cents >= 0),
  contribution_margin_cents integer NOT NULL DEFAULT 0,
  items_breakdown           jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(items_breakdown) = 'array'),
  created_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id),
  UNIQUE (account_id, order_id)
);

CREATE INDEX IF NOT EXISTS idx_order_fin_snapshots_account_competence
  ON public.order_financial_snapshots (account_id, competence_date DESC, channel);

-- ============================================================
-- 8. LEDGER DE EVENTOS FINANCEIROS MULTI-CANAL (ESPELHO IFOOD FINANCIAL V3.0)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.financial_ledger_events (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id               uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  channel                  text NOT NULL
    CHECK (channel IN ('CARDAPIO_PROPRIO', 'WHATSAPP', 'IFOOD', 'KEETA', '99FOOD')),
  external_event_id        text NOT NULL CHECK (length(btrim(external_event_id)) > 0),
  order_id                 uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  external_order_id        text DEFAULT NULL,
  event_type               text NOT NULL CHECK (
    event_type IN (
      'SALE',
      'COMMISSION',
      'PAYMENT_FEE',
      'ANTICIPATION_FEE',
      'REFUND',
      'ADJUSTMENT',
      'DELIVERY_FEE',
      'SUBSIDY',
      'TAX',
      'MERCHANT_DISCOUNT'
    )
  ),
  trigger_event            text DEFAULT NULL,
  direction                text NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
  amount_cents             integer NOT NULL CHECK (amount_cents >= 0),
  competence_date          date NOT NULL,
  expected_settlement_date date DEFAULT NULL,
  settled_date             date DEFAULT NULL,
  has_settlement_impact    boolean NOT NULL DEFAULT true,
  cancellation_code        text DEFAULT NULL,
  cancellation_description text DEFAULT NULL,
  description              text DEFAULT NULL,
  cmv_cents                integer NOT NULL DEFAULT 0 CHECK (cmv_cents >= 0),
  raw_payload              jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(raw_payload) = 'object'),
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, channel, external_event_id)
);

CREATE INDEX IF NOT EXISTS idx_fin_ledger_account_competence
  ON public.financial_ledger_events (account_id, competence_date DESC, channel, event_type);

CREATE INDEX IF NOT EXISTS idx_fin_ledger_account_settlement
  ON public.financial_ledger_events (account_id, expected_settlement_date DESC, channel);

-- ============================================================
-- 9. REPASSES E CONCILIAÇÃO BANCÁRIA (`settlements` / IFOOD V3.0)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.financial_settlements (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id             uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  channel                text NOT NULL
    CHECK (channel IN ('CARDAPIO_PROPRIO', 'WHATSAPP', 'IFOOD', 'KEETA', '99FOOD')),
  external_settlement_id text NOT NULL CHECK (length(btrim(external_settlement_id)) > 0),
  settlement_type        text NOT NULL
    CHECK (settlement_type IN ('REPASSE', 'REGISTRO_RECEBIVEIS', 'BOLETO', 'MANUAL')),
  amount_cents           integer NOT NULL,
  original_payment_date  date NOT NULL,
  payment_date           date DEFAULT NULL,
  status                 text NOT NULL DEFAULT 'SCHEDULED'
    CHECK (status IN ('SCHEDULED', 'PAID', 'FAILED')),
  notes                  text DEFAULT NULL,
  raw_payload            jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(raw_payload) = 'object'),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, channel, external_settlement_id)
);

CREATE INDEX IF NOT EXISTS idx_fin_settlements_account_dates
  ON public.financial_settlements (account_id, COALESCE(payment_date, original_payment_date) DESC, channel);

DROP TRIGGER IF EXISTS financial_settlements_updated_at ON public.financial_settlements;
CREATE TRIGGER financial_settlements_updated_at
  BEFORE UPDATE ON public.financial_settlements
  FOR EACH ROW EXECUTE FUNCTION public.touch_financial_updated_at();

-- ============================================================
-- 10. DESPESAS OPERACIONAIS E FIXAS / LANÇAMENTOS (`expenses`)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.financial_entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  category_id     uuid NOT NULL REFERENCES public.financial_categories(id) ON DELETE RESTRICT,
  channel         text DEFAULT NULL
    CHECK (channel IS NULL OR channel IN ('CARDAPIO_PROPRIO', 'WHATSAPP', 'IFOOD', 'KEETA', '99FOOD')),
  direction       text NOT NULL CHECK (direction IN ('inflow', 'outflow')),
  status          text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'cancelled')),
  description     text NOT NULL CHECK (length(btrim(description)) > 0),
  counterparty    text DEFAULT NULL,
  amount_cents    integer NOT NULL CHECK (amount_cents > 0),
  competence_date date NOT NULL,
  due_date        date NOT NULL,
  paid_date       date DEFAULT NULL,
  payment_method  text DEFAULT NULL,
  recurrence      text NOT NULL DEFAULT 'none'
    CHECK (recurrence IN ('none', 'weekly', 'monthly')),
  notes           text DEFAULT NULL,
  created_by      uuid DEFAULT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT financial_entries_paid_date_check CHECK (
    status <> 'paid' OR paid_date IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_financial_entries_account_competence
  ON public.financial_entries (account_id, competence_date DESC, status);

CREATE INDEX IF NOT EXISTS idx_financial_entries_account_due
  ON public.financial_entries (account_id, due_date ASC, status);

DROP TRIGGER IF EXISTS financial_entries_updated_at ON public.financial_entries;
CREATE TRIGGER financial_entries_updated_at
  BEFORE UPDATE ON public.financial_entries
  FOR EACH ROW EXECUTE FUNCTION public.touch_financial_updated_at();

-- ============================================================
-- 11. CREDENCIAIS ENCRIPTADAS DE CANAIS EXTERNOS (ETAPA 2 — IFOOD / KEETA / 99FOOD)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.financial_channel_credentials (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id              uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  channel                 text NOT NULL CHECK (channel IN ('IFOOD', 'KEETA', '99FOOD')),
  merchant_id             text DEFAULT NULL,
  client_id               text DEFAULT NULL,
  client_secret_encrypted text DEFAULT NULL,
  access_token_encrypted  text DEFAULT NULL,
  refresh_token_encrypted text DEFAULT NULL,
  token_expires_at        timestamptz DEFAULT NULL,
  is_enabled              boolean NOT NULL DEFAULT false,
  status                  text NOT NULL DEFAULT 'not_configured'
    CHECK (status IN ('not_configured', 'configured_pending_activation', 'connected', 'error')),
  last_sync_at            timestamptz DEFAULT NULL,
  last_error              text DEFAULT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, channel)
);

DROP TRIGGER IF EXISTS financial_channel_credentials_updated_at ON public.financial_channel_credentials;
CREATE TRIGGER financial_channel_credentials_updated_at
  BEFORE UPDATE ON public.financial_channel_credentials
  FOR EACH ROW EXECUTE FUNCTION public.touch_financial_updated_at();

-- ============================================================
-- 12. ROW LEVEL SECURITY (RESTRITO A OWNER E ADMIN)
-- ============================================================
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'financial_settings',
    'financial_categories',
    'financial_ingredients',
    'financial_ingredient_price_history',
    'financial_subrecipes',
    'financial_subrecipe_items',
    'menu_item_cost_sheets',
    'menu_item_cost_items',
    'menu_item_channel_mappings',
    'financial_order_items',
    'order_financial_snapshots',
    'financial_ledger_events',
    'financial_settlements',
    'financial_entries',
    'financial_channel_credentials'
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

-- ============================================================
-- 13. SEED IDEMPOTENTE DO PLANO DE CONTAS FOOD SERVICE POR CONTA
-- ============================================================
CREATE OR REPLACE FUNCTION public.seed_account_financial_defaults(p_account_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_account_id IS NULL THEN
    RETURN;
  END IF;

  IF auth.uid() IS NOT NULL AND NOT is_account_member(p_account_id, 'admin') THEN
    RAISE EXCEPTION 'Forbidden: requires admin role for account %', p_account_id
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.financial_settings (account_id)
  VALUES (p_account_id)
  ON CONFLICT (account_id) DO NOTHING;

  INSERT INTO public.financial_categories (
    account_id,
    code,
    name,
    direction,
    dre_group,
    is_system,
    sort_order
  )
  SELECT
    p_account_id,
    seed.code,
    seed.name,
    seed.direction,
    seed.dre_group,
    true,
    seed.sort_order
  FROM (
    VALUES
      ('1.01', 'Vendas Delivery & Balcão', 'inflow', 'gross_revenue', 10),
      ('1.02', 'Outras Receitas Operacionais (Eventos / Encomendas)', 'inflow', 'gross_revenue', 20),
      ('2.01', 'Cancelamentos, Estornos e Descontos da Loja', 'outflow', 'sales_deductions', 110),
      ('2.02', 'Impostos sobre Vendas (DAS / Simples Nacional)', 'outflow', 'taxes_on_sales', 120),
      ('3.01', 'Compra de Insumos e Matéria-Prima (Cozinha)', 'outflow', 'cogs_purchases', 210),
      ('3.02', 'Compra de Bebidas e Vinhos para Revenda', 'outflow', 'cogs_purchases', 220),
      ('4.01', 'Comissões Marketplace e Taxas de Pagamento (Pix/Cartão/Gateway)', 'outflow', 'variable_selling', 310),
      ('4.02', 'Logística e Entregadores / Motoboys', 'outflow', 'variable_selling', 320),
      ('5.01', 'Folha de Pagamento, Encargos, Diárias e Pró-labore', 'outflow', 'fixed_payroll', 410),
      ('5.02', 'Aluguel, Condomínio e IPTU (Ocupação)', 'outflow', 'fixed_occupancy', 420),
      ('5.03', 'Energia, Gás, Água e Internet (Utilidades)', 'outflow', 'fixed_utilities', 430),
      ('5.04', 'Marketing, Tráfego Pago e Campanhas', 'outflow', 'fixed_marketing', 440),
      ('5.05', 'Embalagens Extras e Descartáveis Operacionais', 'outflow', 'fixed_packaging_extra', 450),
      ('5.06', 'Sistemas, Contabilidade e Taxas Fixas Administrativas', 'outflow', 'fixed_admin', 460),
      ('6.01', 'Despesas Financeiras (Taxas de Antecipação, Juros e Tarifas Bancárias)', 'outflow', 'financial_expenses', 510)
  ) AS seed(code, name, direction, dre_group, sort_order)
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.financial_categories fc
    WHERE fc.account_id = p_account_id
      AND lower(btrim(fc.code)) = lower(btrim(seed.code))
      AND fc.archived_at IS NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.seed_account_financial_defaults(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seed_account_financial_defaults(uuid) TO authenticated, service_role;

DO $$
DECLARE
  acc record;
BEGIN
  FOR acc IN SELECT id FROM public.accounts LOOP
    PERFORM public.seed_account_financial_defaults(acc.id);
  END LOOP;
END $$;

COMMIT;
