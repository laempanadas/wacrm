-- ============================================================
-- Migration 050: Limpeza idempotente dos campos personalizados legados/depreciados
-- Pré-requisito: Migrations 047 (backup), 048 (campos canônicos), 049 (backfill) e 051 aplicadas.
-- Mantém exclusivamente os 7 campos canônicos oficiais:
--   endereco_entrega, bairro, ponto_referencia, forma_pagamento_preferida,
--   ultimo_pedido_resumo, ultimo_pedido_data, total_pedidos
-- ============================================================
BEGIN;

-- 1. Sincronização final de segurança: garante que qualquer valor recente em forma_pagamento
--    esteja copiado em forma_pagamento_preferida antes da remoção.
DO $$
DECLARE
  r RECORD;
  v_new_id uuid;
BEGIN
  FOR r IN
    SELECT id, account_id
    FROM public.custom_fields
    WHERE field_name = 'forma_pagamento'
  LOOP
    SELECT id INTO v_new_id
    FROM public.custom_fields
    WHERE account_id = r.account_id
      AND field_name = 'forma_pagamento_preferida'
    LIMIT 1;

    IF v_new_id IS NOT NULL THEN
      INSERT INTO public.contact_custom_values (contact_id, custom_field_id, value, created_at)
      SELECT ccv.contact_id, v_new_id, ccv.value, ccv.created_at
      FROM public.contact_custom_values ccv
      WHERE ccv.custom_field_id = r.id
        AND ccv.value IS NOT NULL
        AND trim(ccv.value) <> ''
      ON CONFLICT (contact_id, custom_field_id) DO NOTHING;
    END IF;
  END LOOP;
END $$;

-- 2. Remove os valores órfãos/legados e as definições dos 12+ campos depreciados
DELETE FROM public.contact_custom_values ccv
USING public.custom_fields cf
WHERE cf.id = ccv.custom_field_id
  AND cf.field_name IN (
    'forma_pagamento',
    'nome_cliente',
    'Pix',
    'Cartão',
    'Dinheiro',
    'Cliente Recorrente',
    'itens_pedido',
    'itens_ultimo_pedido',
    'horario_retirada',
    'pedido_id',
    'pedido_total',
    'status_pedido',
    'tipo_pedido',
    'endereco_completo',
    'cidade'
  );

DELETE FROM public.custom_fields
WHERE field_name IN (
  'forma_pagamento',
  'nome_cliente',
  'Pix',
  'Cartão',
  'Dinheiro',
  'Cliente Recorrente',
  'itens_pedido',
  'itens_ultimo_pedido',
  'horario_retirada',
  'pedido_id',
  'pedido_total',
  'status_pedido',
  'tipo_pedido',
  'endereco_completo',
  'cidade'
);

COMMIT;
