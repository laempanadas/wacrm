-- ============================================================
-- Migration 053: Controle Global da Loja e Canais do Cardápio
--
-- Permite pausar/ativar todos os canais a partir de `/cardapio`:
--   - `is_store_open`: chave geral da loja (Aberta / Pausada em todos os canais)
--   - `pause_reason`: mensagem opcional exibida ao cliente quando pausada
--   - `site_enabled`: controle específico de pedidos no Site (laempanadas.com.br)
--   - `meta_catalog_visible`: controla vitrine do catálogo no perfil WhatsApp
--   - `meta_cart_enabled`: controla carrinho de compras nativo da Meta no WhatsApp
--   - `whatsapp_orders_enabled`: controla novos pedidos automáticos no Robô / IA
--
-- Preserva `menu_items.is_available` individual de cada produto para que,
-- ao reabrir a loja, sabores que já estavam esgotados continuem pausados.
-- ============================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.menu_store_settings (
  account_id              uuid PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  is_store_open           boolean NOT NULL DEFAULT true,
  pause_reason            text DEFAULT NULL,
  site_enabled            boolean NOT NULL DEFAULT true,
  meta_catalog_visible    boolean NOT NULL DEFAULT true,
  meta_cart_enabled       boolean NOT NULL DEFAULT true,
  whatsapp_orders_enabled boolean NOT NULL DEFAULT true,
  paused_at               timestamptz DEFAULT NULL,
  updated_at              timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.menu_store_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS menu_store_settings_select ON public.menu_store_settings;
CREATE POLICY menu_store_settings_select ON public.menu_store_settings FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS menu_store_settings_insert ON public.menu_store_settings;
CREATE POLICY menu_store_settings_insert ON public.menu_store_settings FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS menu_store_settings_update ON public.menu_store_settings;
CREATE POLICY menu_store_settings_update ON public.menu_store_settings FOR UPDATE
  USING (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS menu_store_settings_delete ON public.menu_store_settings;
CREATE POLICY menu_store_settings_delete ON public.menu_store_settings FOR DELETE
  USING (is_account_member(account_id, 'admin'));

CREATE OR REPLACE FUNCTION public.update_menu_store_settings_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS menu_store_settings_updated_at ON public.menu_store_settings;
CREATE TRIGGER menu_store_settings_updated_at
  BEFORE UPDATE ON public.menu_store_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.update_menu_store_settings_updated_at();

INSERT INTO public.menu_store_settings (account_id)
SELECT id FROM public.accounts
ON CONFLICT (account_id) DO NOTHING;

COMMIT;
