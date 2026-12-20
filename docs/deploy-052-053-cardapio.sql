-- ============================================================
-- DEPLOY MANUAL NO SUPABASE SQL EDITOR: Migrations 052 + 053
-- Cardápio Unificado + Controle Total de Pausa (CRM -> WhatsApp/IA + Site + Meta)
--
-- Seguro e idempotente (pode ser executado mais de uma vez sem duplicar dados
-- e sem alterar os itens que já estão marcados como `is_available = false`).
-- ============================================================
BEGIN;

-- ============================================================
-- PARTE 1 (Migration 052): Colunas estendidas em menu_items, meta_catalog_id e bucket menu-media
-- ============================================================
ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS sku text,
  ADD COLUMN IF NOT EXISTS aliases text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS combo_flavors_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS meta_sync_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS meta_synced_at timestamptz DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS meta_last_error text DEFAULT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'menu_items_combo_flavors_count_check'
  ) THEN
    ALTER TABLE public.menu_items
      ADD CONSTRAINT menu_items_combo_flavors_count_check
      CHECK (combo_flavors_count >= 0 AND combo_flavors_count <= 30);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'menu_items_meta_sync_status_check'
  ) THEN
    ALTER TABLE public.menu_items
      ADD CONSTRAINT menu_items_meta_sync_status_check
      CHECK (meta_sync_status IN ('pending', 'synced', 'error', 'skipped'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_menu_items_account_sku
  ON public.menu_items (account_id, lower(btrim(sku)))
  WHERE sku IS NOT NULL AND btrim(sku) <> '' AND archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_menu_items_account_active_sort
  ON public.menu_items (account_id, sort_order, category, name)
  WHERE archived_at IS NULL;

ALTER TABLE public.whatsapp_config
  ADD COLUMN IF NOT EXISTS meta_catalog_id text DEFAULT NULL;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'menu-media',
  'menu-media',
  TRUE,
  5242880,
  ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/avif']
)
ON CONFLICT (id) DO UPDATE
SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Menu media is publicly readable" ON storage.objects;
CREATE POLICY "Menu media is publicly readable"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'menu-media');

DROP POLICY IF EXISTS "Members can upload menu media" ON storage.objects;
CREATE POLICY "Members can upload menu media"
  ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id = 'menu-media'
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.user_id = auth.uid()
        AND ('account-' || p.account_id::text) = (storage.foldername(name))[1]
    )
  );

DROP POLICY IF EXISTS "Members can update menu media" ON storage.objects;
CREATE POLICY "Members can update menu media"
  ON storage.objects FOR UPDATE
  USING (
    bucket_id = 'menu-media'
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.user_id = auth.uid()
        AND ('account-' || p.account_id::text) = (storage.foldername(name))[1]
    )
  );

DROP POLICY IF EXISTS "Members can delete menu media" ON storage.objects;
CREATE POLICY "Members can delete menu media"
  ON storage.objects FOR DELETE
  USING (
    bucket_id = 'menu-media'
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.user_id = auth.uid()
        AND ('account-' || p.account_id::text) = (storage.foldername(name))[1]
    )
  );

INSERT INTO public.menu_items (
  account_id, name, price, category, is_available, description, image_url, sku, aliases, combo_flavors_count, sort_order
)
SELECT
  acc.account_id,
  'Empanada Hamburguer',
  14.00::numeric(10,2),
  'Empanadas Salgadas',
  true,
  'Hambúrguer bovino artesanal com queijo cheddar derretido e bacon.',
  'https://www.laempanadas.com.br/assets/js/img/empanada_bacon_cheesburguer.webp',
  'emp_hamburguer',
  ARRAY['empanada hamburguer', 'empanada de hamburguer', 'hamburguer']::text[],
  0,
  285
FROM (SELECT DISTINCT account_id FROM public.menu_items) acc
WHERE NOT EXISTS (
  SELECT 1
  FROM public.menu_items m
  WHERE m.account_id = acc.account_id
    AND lower(btrim(m.name)) = 'empanada hamburguer'
);

WITH official_catalog (name, sku, combo_flavors_count, sort_order, image_url, default_aliases) AS (
  VALUES
    ('Combo Coca-Cola','combo_coca',4,10,'https://www.laempanadas.com.br/assets/js/img/empanada_combo_coca_600ml.webp',ARRAY['combo coca-cola','combo coca','combo de 4 empanadas com coca']::text[]),
    ('Combo Família (8 Empanadas Assadas)','combo_familia',8,20,'https://www.laempanadas.com.br/assets/js/img/empanadas_combo_8.webp',ARRAY['combo familia','combo de 8 empanadas','combo 8 empanadas']::text[]),
    ('Combo 4 Empanadas','combo_quatro',4,30,'https://www.laempanadas.com.br/assets/js/img/empanadas_combo_4.webp',ARRAY['combo de 4 empanadas','combo 4 empanadas','combo 4']::text[]),
    ('Combo 4 Empanadas + Tortinha de Ovomaltine','combo_quatro_ovomaltine',4,40,'https://www.laempanadas.com.br/assets/js/img/COMBO_4_OVOMALTINE.webp',ARRAY['combo ovomaltine','combo 4 ovomaltine','combo tortinha']::text[]),
    ('Combo 4 Empanadas + Cheesecake de Frutas Vermelhas','combo_quatro_cheesecake',4,50,'https://www.laempanadas.com.br/assets/js/img/COMBO-4-EMPANADAS-CHEESECAKE-_1_.webp',ARRAY['combo cheesecake','combo 4 cheesecake']::text[]),
    ('Empanada Romeu e Julieta','emp_romeu',0,110,'https://www.laempanadas.com.br/assets/js/img/empanada_romeu.webp',ARRAY['romeu e julieta','goiabada com queijo','romeu']::text[]),
    ('Empanada de Chocolate ao Leite com Morango','empchocolate',0,120,'https://www.laempanadas.com.br/assets/js/img/empanada_chocolate_morango.webp',ARRAY['chocolate com morango','chocolate e morango','chocolate']::text[]),
    ('Empanada de Queijo, Tomate, Manjericão e Orégano','emp_queijo_tomate',0,210,'https://www.laempanadas.com.br/assets/js/img/empanada_queijo.webp',ARRAY['queijo com tomate','queijo e tomate','caprese']::text[]),
    ('Empanada de Queijo com Cebola Caramelizada','emp_queijo_cebola',0,220,'https://www.laempanadas.com.br/assets/js/img/empanada_queijo_cebola.webp',ARRAY['queijo com cebola caramelizada','cebola caramelizada','queijo com cebola']::text[]),
    ('Empanada de Palmito','emp_palmito',0,230,'https://www.laempanadas.com.br/assets/js/img/empanada_palmito.webp',ARRAY['palmito pupunha','palmito']::text[]),
    ('Empanada de Carne com Ovos','emp_carne',0,240,'https://www.laempanadas.com.br/assets/js/img/empanada_carne.webp',ARRAY['empanada carne com ovo','carne com ovo','carne com ovos','carne']::text[]),
    ('Empanada de Frango com Espinafre e Cheddar','emp_ Frango com Espinafre e Cheddar',0,250,'https://www.laempanadas.com.br/assets/js/img/empanada_frango_cheddar.webp',ARRAY['frango com espinafre e cheddar','frango com cheddar','frango']::text[]),
    ('Empanada de Espinafre com Ricota e Tomate Seco','emp_Espinafre com Ricota e Tomate Seco',0,260,'https://www.laempanadas.com.br/assets/js/img/empanada_espinafre.webp',ARRAY['espinafre com ricota','ricota com espinafre','ricota','espinafre']::text[]),
    ('Empanada de Escarola com Queijo','emp_Escarola com Queijo',0,270,'https://www.laempanadas.com.br/assets/js/img/empanada_escarola.webp',ARRAY['escarola com queijo','escarola']::text[]),
    ('Empanada Bacon Cheeseburger','emp_Bacon Cheeseburger',0,280,'https://www.laempanadas.com.br/assets/js/img/empanada_bacon_cheesburguer.webp',ARRAY['bacon cheeseburger','bacon cheeseburguer','cheeseburger','bacon']::text[]),
    ('Empanada Hamburguer','emp_hamburguer',0,285,'https://www.laempanadas.com.br/assets/js/img/empanada_bacon_cheesburguer.webp',ARRAY['empanada hamburguer','empanada de hamburguer','hamburguer']::text[]),
    ('Empanada de Calabresa com Cream Cheese','empcalabresa',0,290,'https://www.laempanadas.com.br/assets/js/img/empanada_calabresa.webp',ARRAY['calabresa com cream cheese','calabresa']::text[]),
    ('Empanada de Atum com Queijo','emp_Atum',0,300,'https://www.laempanadas.com.br/assets/js/img/empanada_atum.webp',ARRAY['atum com queijo','atum']::text[]),
    ('Coca-Cola Original 350ml','beb_coca_original_350',0,410,'https://www.laempanadas.com.br/assets/js/img/coca_cola_350ml.webp',ARRAY['coca lata','coca 350ml']::text[]),
    ('Coca-Cola sem Açúcar 350ml','beb_coca_zero_350',0,420,'https://www.laempanadas.com.br/assets/js/img/coca_cola_zero_350ml.webp',ARRAY['coca zero lata','coca zero 350ml']::text[]),
    ('Coca-Cola Original 600ml','beb_coca_600',0,430,'https://www.laempanadas.com.br/assets/js/img/coca_cola_original_600ml.webp',ARRAY['coca 600ml','coca 600']::text[]),
    ('Coca-Cola Zero 600ml','beb_coca_zero_600',0,440,'https://www.laempanadas.com.br/assets/js/img/coca_cola_zero_600ml.webp',ARRAY['coca zero 600ml','coca zero 600']::text[]),
    ('Coca-Cola 2L','beb_coca_2l',0,450,'https://www.laempanadas.com.br/assets/js/img/coca_cola_original_2lts.webp',ARRAY['coca 2l','coca 2 litros']::text[]),
    ('Coca-Cola zero 2L','beb_coca_zero_2l',0,460,'https://www.laempanadas.com.br/assets/js/img/coca_cola_zero_2lts.webp',ARRAY['coca zero 2l','coca zero 2 litros']::text[]),
    ('Vinho La Plata Branco Argentino 750ml','vin_la_plata',0,510,'https://images.unsplash.com/photo-1510812431401-41d2bd2722f3?w=500&auto=format&fit=crop&q=60',ARRAY['vinho la plata','vinho branco']::text[]),
    ('Vinho Tinto Argentino San Telmo Malbec 750ml','vin_san_telmo',0,520,'https://images.unsplash.com/photo-1510812431401-41d2bd2722f3?w=500&auto=format&fit=crop&q=60',ARRAY['vinho san telmo','san telmo malbec']::text[]),
    ('Vinho Tinto Seco Argentino Cavic 750ml','vin_cavic',0,530,'https://images.unsplash.com/photo-1510812431401-41d2bd2722f3?w=500&auto=format&fit=crop&q=60',ARRAY['vinho cavic','cavic']::text[])
)
UPDATE public.menu_items m
SET
  sku = COALESCE(NULLIF(btrim(m.sku), ''), oc.sku),
  combo_flavors_count = CASE
    WHEN m.combo_flavors_count > 0 THEN m.combo_flavors_count
    ELSE oc.combo_flavors_count
  END,
  sort_order = CASE
    WHEN m.sort_order > 0 THEN m.sort_order
    ELSE oc.sort_order
  END,
  image_url = CASE
    WHEN m.image_url IS NULL OR btrim(m.image_url) = '' OR m.image_url LIKE '%photo-1622483767028%' OR m.image_url LIKE '%photo-1604382355076%'
      THEN oc.image_url
    ELSE m.image_url
  END,
  aliases = CASE
    WHEN cardinality(m.aliases) = 0 THEN oc.default_aliases
    ELSE m.aliases
  END
FROM official_catalog oc
WHERE lower(btrim(m.name)) = lower(btrim(oc.name));

UPDATE public.menu_items
SET sku = 'item_' || substr(replace(id::text, '-', ''), 1, 12)
WHERE (sku IS NULL OR btrim(sku) = '')
  AND archived_at IS NULL;

-- ============================================================
-- PARTE 2 (Migration 053): Controle Global da Loja e Canais do Cardápio
-- ============================================================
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
