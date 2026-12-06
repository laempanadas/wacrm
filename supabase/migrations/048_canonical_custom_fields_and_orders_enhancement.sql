-- ============================================================
-- Migration 048: Campos canônicos oficiais e evolução da tabela orders
-- Responsabilidade: Adicionar pickup_time/índice em orders, criar os 7 campos oficiais e migrar forma_pagamento
-- ============================================================
BEGIN;

-- 1. Coluna pickup_time e índice de consulta rápida por contato/data
ALTER TABLE public.orders 
  ADD COLUMN IF NOT EXISTS pickup_time text;

CREATE INDEX IF NOT EXISTS idx_orders_account_contact_created 
  ON public.orders (account_id, contact_id, created_at DESC);

-- 2. Cria os 7 campos personalizados canônicos oficiais com o user_id do dono da conta
INSERT INTO public.custom_fields (id, account_id, user_id, field_name, field_type, created_at)
SELECT 
  gen_random_uuid(),
  a.id AS account_id,
  a.owner_user_id AS user_id,
  f.field_name,
  'text',
  now()
FROM public.accounts a
CROSS JOIN (
  VALUES 
    ('endereco_entrega'),
    ('bairro'),
    ('ponto_referencia'),
    ('forma_pagamento_preferida'),
    ('ultimo_pedido_resumo'),
    ('ultimo_pedido_data'),
    ('total_pedidos')
) AS f(field_name)
WHERE NOT EXISTS (
  SELECT 1 FROM public.custom_fields cf
  WHERE cf.account_id = a.id
    AND lower(cf.field_name) = lower(f.field_name)
);

-- 3. Migração dos 17 valores existentes de forma_pagamento para forma_pagamento_preferida
DO $$
DECLARE
  v_old_id uuid;
  v_new_id uuid;
BEGIN
  SELECT id INTO v_old_id FROM public.custom_fields WHERE field_name = 'forma_pagamento' LIMIT 1;
  SELECT id INTO v_new_id FROM public.custom_fields WHERE field_name = 'forma_pagamento_preferida' LIMIT 1;
  
  IF v_old_id IS NOT NULL AND v_new_id IS NOT NULL THEN
    INSERT INTO public.contact_custom_values (contact_id, custom_field_id, value, created_at)
    SELECT ccv.contact_id, v_new_id, ccv.value, ccv.created_at
    FROM public.contact_custom_values ccv
    WHERE ccv.custom_field_id = v_old_id
    ON CONFLICT (contact_id, custom_field_id) DO NOTHING;
  END IF;
END $$;

COMMIT;
