-- ============================================================
-- Migration 049: Backfill de histórico nos contatos com pedidos válidos
-- Responsabilidade: Preencher total_pedidos, ultimo_pedido_data, ultimo_pedido_resumo e endereco_entrega
-- Regra de Pedido Válido: status IN ('paid', 'payment_approved', 'completed')
-- Regra de Endereço: apenas endereços reais (Rua, Av, etc.), sem sobrescrever dados existentes
-- ============================================================
BEGIN;

DO $$
DECLARE
  v_field_total_pedidos uuid;
  v_field_ultimo_data uuid;
  v_field_ultimo_resumo uuid;
  v_field_endereco uuid;
BEGIN
  SELECT id INTO v_field_total_pedidos FROM public.custom_fields WHERE field_name = 'total_pedidos' LIMIT 1;
  SELECT id INTO v_field_ultimo_data FROM public.custom_fields WHERE field_name = 'ultimo_pedido_data' LIMIT 1;
  SELECT id INTO v_field_ultimo_resumo FROM public.custom_fields WHERE field_name = 'ultimo_pedido_resumo' LIMIT 1;
  SELECT id INTO v_field_endereco FROM public.custom_fields WHERE field_name = 'endereco_entrega' LIMIT 1;

  -- 1. Backfill de total_pedidos (Sempre RECONTA os pedidos válidos)
  IF v_field_total_pedidos IS NOT NULL THEN
    INSERT INTO public.contact_custom_values (contact_id, custom_field_id, value, created_at)
    SELECT 
      o.contact_id,
      v_field_total_pedidos,
      count(*)::text,
      now()
    FROM public.orders o
    WHERE o.status IN ('paid', 'payment_approved', 'completed')
      AND o.contact_id IS NOT NULL
    GROUP BY o.contact_id
    ON CONFLICT (contact_id, custom_field_id) DO UPDATE SET value = EXCLUDED.value;
  END IF;

  -- 2. Backfill de ultimo_pedido_data
  IF v_field_ultimo_data IS NOT NULL THEN
    INSERT INTO public.contact_custom_values (contact_id, custom_field_id, value, created_at)
    SELECT 
      o.contact_id,
      v_field_ultimo_data,
      to_char(max(o.created_at), 'YYYY-MM-DD HH24:MI:SS'),
      now()
    FROM public.orders o
    WHERE o.status IN ('paid', 'payment_approved', 'completed')
      AND o.contact_id IS NOT NULL
    GROUP BY o.contact_id
    ON CONFLICT (contact_id, custom_field_id) DO UPDATE SET value = EXCLUDED.value;
  END IF;

  -- 3. Backfill de ultimo_pedido_resumo (extraído do JSONB do último pedido válido)
  IF v_field_ultimo_resumo IS NOT NULL THEN
    WITH ultimos_pedidos AS (
      SELECT DISTINCT ON (contact_id)
        id AS order_id,
        contact_id,
        items
      FROM public.orders
      WHERE status IN ('paid', 'payment_approved', 'completed')
        AND contact_id IS NOT NULL
        AND items IS NOT NULL
        AND jsonb_typeof(items) = 'array'
      ORDER BY contact_id, created_at DESC
    ),
    resumos_formatados AS (
      SELECT 
        u.contact_id,
        string_agg(
          concat(
            coalesce((item->>'quantity')::text, '1'),
            'x ',
            coalesce(item->>'title', item->>'name', 'Item')
          ),
          ', '
        ) AS resumo
      FROM ultimos_pedidos u,
      LATERAL jsonb_array_elements(u.items) AS item
      GROUP BY u.contact_id
    )
    INSERT INTO public.contact_custom_values (contact_id, custom_field_id, value, created_at)
    SELECT 
      r.contact_id,
      v_field_ultimo_resumo,
      r.resumo,
      now()
    FROM resumos_formatados r
    WHERE r.resumo IS NOT NULL AND trim(r.resumo) <> ''
    ON CONFLICT (contact_id, custom_field_id) DO UPDATE SET value = EXCLUDED.value;
  END IF;

  -- 4. Backfill de endereco_entrega (Apenas endereço real, NUNCA sobrescreve se já preenchido)
  IF v_field_endereco IS NOT NULL THEN
    WITH ultimos_enderecos AS (
      SELECT DISTINCT ON (contact_id)
        contact_id,
        trim(delivery_address) AS endereco_limpo
      FROM public.orders
      WHERE status IN ('paid', 'payment_approved', 'completed')
        AND contact_id IS NOT NULL
        AND delivery_address IS NOT NULL
        AND trim(delivery_address) <> ''
        AND delivery_address ~* '^(?:\*?\s*)?(?:rua|r\.|av|avenida|alameda|al\.|estrada|rodovia|praça)\b.*'
      ORDER BY contact_id, created_at DESC
    )
    INSERT INTO public.contact_custom_values (contact_id, custom_field_id, value, created_at)
    SELECT 
      ue.contact_id,
      v_field_endereco,
      ue.endereco_limpo,
      now()
    FROM ultimos_enderecos ue
    ON CONFLICT (contact_id, custom_field_id) DO NOTHING;
  END IF;

END $$;

COMMIT;
