-- ============================================================
-- Montagem Completa e Idempotente das 27 Fichas Técnicas Oficiais — La Empanadas
-- Conta: Diego Machado (6f62f315-8015-4130-b5e4-1290138384d3)
--
-- O que este script faz com 100% de segurança (idempotente, pode rodar mais de 1 vez):
--   1. Arquiva suavemente (archived_at) os 9 itens avulsos de mercado vindos do CSV
--      (Monster, Bis, carvão, cerveja Amstel, etc.) sem alterar nenhum lançamento do DRE.
--   2. Padroniza para `kg` / `l` os insumos reais das notas (RARA, WMS, Sendas, Nadir)
--      que entraram como `un` ("1 lote"), preservando os valores pagos nas notas fiscais.
--   3. Cadastra os insumos complementares (gordura, ovos, palmito, escarola, tomate seco,
--      ervas, Coca-Colas e Vinhos de revenda) caso ainda não existam.
--   4. Cria a Sub-receita "Massa Base de Empanada" (batelada de 7.000g -> ~140 discos de 50g).
--   5. Monta as 27 Fichas Técnicas Oficiais (13 empanadas, 5 combos, 6 bebidas e 3 vinhos)
--      + vínculo de SKUs canônicos em CARDAPIO_PROPRIO e WHATSAPP.
-- ============================================================

BEGIN;

-- 1. Arquiva itens pessoais/avulsos do CSV histórico
UPDATE public.financial_ingredients
SET
  archived_at = now(),
  notes = COALESCE(notes, '') || ' | Arquivado na limpeza inicial de fichas técnicas'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3'
  AND archived_at IS NULL
  AND name IN (
    'Bis',
    'bombom Nestle',
    'brócolis',
    'batata Yoki',
    'carvão',
    'cerveja Amstel 269ml',
    'guaraná',
    'iogurte',
    'Monster'
  );

-- 2. Normaliza unidades (`un` -> `kg` / `l`) dos insumos já importados pelo Hermes
UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 10.0000,
    notes = 'Nota WMS (2x 5kg = 10kg a R$ 36,98 -> R$ 3,70/kg)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'farinha Nita pastel 5kg' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 6.0600,
    notes = 'Nota RARA (6 bisnagas ~1,01kg = 6,06kg a R$ 182,28 -> conferir peso da bisnaga)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'cream cheese' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 2.0200,
    notes = 'Nota RARA (2 un ~1,01kg = 2,02kg a R$ 23,76 -> conferir peso da embalagem)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'goiabada' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 2.0000, yield_pct = 85.00,
    notes = 'Nota RARA (4 un a R$ 95,92; estimado 2,0kg bruto c/ 85% drenado -> conferir peso)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'atum' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 1.0000, yield_pct = 85.00,
    notes = 'Nota RARA (R$ 23,78; estimado 1,0kg c/ 85% aproveitamento frito -> conferir peso)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'bacon' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 1.5000, yield_pct = 80.00,
    notes = 'Nota Sendas (R$ 37,04; estimado 1,5kg c/ 80% rendimento cozido/desfiado -> conferir peso)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'peito de frango' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 1.8000,
    notes = 'Nota RARA (R$ 47,98; estimado bisnaga/balde 1,8kg -> conferir peso)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'requeijão' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 1.2000,
    notes = 'Nota Sendas (R$ 24,90; estimado bisnaga 1,2kg -> conferir peso)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'requeijão cheddar' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 0.4000,
    notes = 'Nota Sendas (R$ 7,02; peça estimada 400g -> conferir peso)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'ricota' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 0.2500, yield_pct = 75.00,
    notes = 'Nota Sendas (R$ 4,49; maço estimado 250g c/ 75% folhas limpas -> conferir peso)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'espinafre' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 3.0000, yield_pct = 85.00,
    notes = 'Nota Sendas (R$ 18,62; lote estimado 3,0kg c/ 85% aproveitamento -> conferir peso)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'cebola' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 0.5000,
    notes = 'Nota Sendas (R$ 11,95; pote/sachê drenado estimado 500g -> conferir peso)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'azeitona' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 1.0000,
    notes = 'Nota Sendas (pacote 1kg a R$ 3,89)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'sal' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'l', purchase_qty = 0.7500,
    notes = 'Nota Sendas (frasco 750ml a R$ 3,49)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'vinagre' AND purchase_unit = 'un';

UPDATE public.financial_ingredients
SET purchase_unit = 'kg', purchase_qty = 1.0100,
    notes = 'Nota Nadir Distribuidora (bisnaga 1,01kg a R$ 35,98)'
WHERE account_id = '6f62f315-8015-4130-b5e4-1290138384d3' AND name = 'chocolate com avelã' AND purchase_unit = 'un';

-- 3. Insere insumos complementares de cozinha e bebidas/vinhos de revenda (apenas se não existirem)
INSERT INTO public.financial_ingredients (
  account_id, name, kind, purchase_unit, purchase_qty, purchase_cost_cents, yield_pct, supplier, notes
)
SELECT
  '6f62f315-8015-4130-b5e4-1290138384d3'::uuid,
  v.name,
  v.kind,
  v.purchase_unit,
  v.purchase_qty,
  v.purchase_cost_cents,
  v.yield_pct,
  v.supplier,
  v.notes
FROM (
  VALUES
    ('gordura vegetal / margarina', 'ingredient', 'kg', 1.0000, 1690, 100.00, 'Atacado', '[REFERÊNCIA INICIAL] Conferir custo/kg na próxima nota da massa'),
    ('ovos', 'ingredient', 'un', 30.0000, 2400, 100.00, 'Atacado', '[REFERÊNCIA INICIAL] Cartela 30 ovos (R$ 0,80/un) — conferir na próxima nota'),
    ('palmito pupunha picado', 'ingredient', 'kg', 1.8000, 5400, 100.00, 'RARA / Atacado', '[REFERÊNCIA INICIAL] Vidro 1,8kg drenado — conferir na próxima nota'),
    ('escarola', 'ingredient', 'kg', 0.3500, 550, 75.00, 'Hortifruti', '[REFERÊNCIA INICIAL] Maço ~350g c/ 75% aproveitamento — conferir na próxima nota'),
    ('tomate seco', 'ingredient', 'kg', 1.0000, 3800, 100.00, 'RARA / Atacado', '[REFERÊNCIA INICIAL] Balde 1kg drenado — conferir na próxima nota'),
    ('manjericão e orégano', 'ingredient', 'kg', 0.2000, 1200, 100.00, 'Hortifruti / Atacado', '[REFERÊNCIA INICIAL] Ervas aromáticas — conferir na próxima nota'),
    ('morango', 'ingredient', 'kg', 0.2500, 850, 90.00, 'Hortifruti', '[REFERÊNCIA INICIAL] Bandeja 250g (item pausado)'),
    ('Coca-Cola Original 350ml', 'resale', 'un', 12.0000, 3792, 100.00, 'SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A', '[REFERÊNCIA INICIAL] Fardo 12x350ml (R$ 3,16/un) — atualiza automático via Hermes'),
    ('Coca-Cola sem Açúcar 350ml', 'resale', 'un', 12.0000, 3792, 100.00, 'SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A', '[REFERÊNCIA INICIAL] Fardo 12x350ml (R$ 3,16/un) — atualiza automático via Hermes'),
    ('Coca-Cola Original 600ml', 'resale', 'un', 6.0000, 3300, 100.00, 'SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A', '[REFERÊNCIA INICIAL] Fardo 6x600ml (R$ 5,50/un) — atualiza automático via Hermes'),
    ('Coca-Cola Zero 600ml', 'resale', 'un', 6.0000, 3300, 100.00, 'SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A', '[REFERÊNCIA INICIAL] Fardo 6x600ml (R$ 5,50/un) — atualiza automático via Hermes'),
    ('Coca-Cola 2L', 'resale', 'un', 6.0000, 5340, 100.00, 'SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A', '[REFERÊNCIA INICIAL] Fardo 6x2L (R$ 8,90/un) — atualiza automático via Hermes'),
    ('Coca-Cola zero 2L', 'resale', 'un', 6.0000, 5340, 100.00, 'SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A', '[REFERÊNCIA INICIAL] Fardo 6x2L (R$ 8,90/un) — atualiza automático via Hermes'),
    ('Vinho La Plata Branco Argentino 750ml', 'resale', 'un', 1.0000, 2490, 100.00, 'Importadora / Atacado', '[REFERÊNCIA INICIAL] Garrafa 750ml — conferir custo de compra'),
    ('Vinho Tinto Argentino San Telmo Malbec 750ml', 'resale', 'un', 1.0000, 3690, 100.00, 'Importadora / Atacado', '[REFERÊNCIA INICIAL] Item pausado — conferir custo de compra'),
    ('Vinho Tinto Seco Argentino Cavic 750ml', 'resale', 'un', 1.0000, 1790, 100.00, 'Importadora / Atacado', '[REFERÊNCIA INICIAL] Item pausado — conferir custo de compra'),
    ('Tortinha de Ovomaltine (Combo)', 'resale', 'un', 1.0000, 750, 100.00, 'Fornecedor Sobremesas', '[REFERÊNCIA INICIAL] Sobremesa do combo pausado — conferir custo'),
    ('Cheesecake de Frutas Vermelhas (Combo)', 'resale', 'un', 1.0000, 850, 100.00, 'Fornecedor Sobremesas', '[REFERÊNCIA INICIAL] Sobremesa do combo pausado — conferir custo')
) AS v(name, kind, purchase_unit, purchase_qty, purchase_cost_cents, yield_pct, supplier, notes)
WHERE NOT EXISTS (
  SELECT 1 FROM public.financial_ingredients fi
  WHERE fi.account_id = '6f62f315-8015-4130-b5e4-1290138384d3'
    AND lower(fi.name) = lower(v.name)
    AND fi.archived_at IS NULL
);

-- 4. Cria Sub-receita "Massa Base de Empanada" (7.000g -> ~140 discos de 50g)
DO $$
DECLARE
  v_acc uuid := '6f62f315-8015-4130-b5e4-1290138384d3';
  v_sub_id uuid;
  v_sheet_id uuid;
  rec record;
BEGIN
  SELECT id INTO v_sub_id
  FROM public.financial_subrecipes
  WHERE account_id = v_acc AND name = 'Massa Base de Empanada' AND archived_at IS NULL
  LIMIT 1;

  IF v_sub_id IS NULL THEN
    INSERT INTO public.financial_subrecipes (account_id, name, yield_qty, yield_unit, notes)
    VALUES (
      v_acc,
      'Massa Base de Empanada',
      7000.0000,
      'g',
      'Batelada padrão (5kg farinha + 750g gordura + 100g sal + 50ml vinagre + ~1,1L água = 7.000g / ~140 discos de 50g).'
    )
    RETURNING id INTO v_sub_id;

    INSERT INTO public.financial_subrecipe_items (account_id, subrecipe_id, ingredient_id, quantity, usage_unit)
    SELECT v_acc, v_sub_id, fi.id, c.qty, c.unit
    FROM (
      VALUES
        ('farinha Nita pastel 5kg', 5000.0000, 'g'),
        ('gordura vegetal / margarina', 750.0000, 'g'),
        ('sal', 100.0000, 'g'),
        ('vinagre', 50.0000, 'ml')
    ) AS c(ing_name, qty, unit)
    JOIN public.financial_ingredients fi
      ON fi.account_id = v_acc AND lower(fi.name) = lower(c.ing_name) AND fi.archived_at IS NULL;
  END IF;

  -- 5. Cria cabeçalhos das 27 Fichas Técnicas (preservando fichas que você já tenha editado)
  FOR rec IN
    SELECT
      m.id AS menu_item_id,
      m.sku,
      t.cost_mode,
      t.pack_cents,
      t.del_pack_cents,
      t.notes
    FROM (
      VALUES
        ('emp_carne', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 60g carne + 1/4 ovo + 15g cebola + 5g azeitona).'),
        ('emp_ Frango com Espinafre e Cheddar', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 50g frango + 15g espinafre + 20g cheddar).'),
        ('emp_Bacon Cheeseburger', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 45g blend bovino + 25g mussarela + 12g bacon).'),
        ('emp_hamburguer', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 45g blend bovino + 25g cheddar + 10g bacon).'),
        ('empcalabresa', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 55g calabresa + 25g cream cheese).'),
        ('emp_Atum', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 45g atum + 35g mussarela).'),
        ('emp_queijo_tomate', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 60g mussarela + 20g tomate + 2g ervas).'),
        ('emp_queijo_cebola', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 55g mussarela + 35g cebola).'),
        ('emp_palmito', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 50g palmito pupunha + 30g requeijão).'),
        ('emp_Espinafre com Ricota e Tomate Seco', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 40g ricota + 25g espinafre + 15g tomate seco).'),
        ('emp_Escarola com Queijo', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 45g mussarela + 40g escarola).'),
        ('emp_romeu', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 40g mussarela + 40g goiabada).'),
        ('empchocolate', 'technical_sheet', 25, 15, 'Estrutura padrão (disco 50g + 50g chocolate + 25g morango) — pausada.'),
        ('combo_quatro', 'combo', 0, 25, '4x média automática das empanadas ativas + 1 embalagem preta.'),
        ('combo_coca', 'combo', 0, 30, '4x média automática das empanadas ativas + 1 Coca-Cola 600ml + 1 embalagem preta.'),
        ('combo_familia', 'combo', 0, 40, '8x média automática das empanadas ativas + 1 caixa retangular.'),
        ('combo_quatro_ovomaltine', 'combo', 0, 30, '4x média automática das empanadas ativas + 1 Tortinha Ovomaltine + 1 embalagem preta.'),
        ('combo_quatro_cheesecake', 'combo', 0, 30, '4x média automática das empanadas ativas + 1 Cheesecake + 1 embalagem preta.'),
        ('beb_coca_original_350', 'technical_sheet', 0, 0, 'Vinculado ao item de revenda p/ atualização automática via Hermes.'),
        ('beb_coca_zero_350', 'technical_sheet', 0, 0, 'Vinculado ao item de revenda p/ atualização automática via Hermes.'),
        ('beb_coca_600', 'technical_sheet', 0, 0, 'Vinculado ao item de revenda p/ atualização automática via Hermes.'),
        ('beb_coca_zero_600', 'technical_sheet', 0, 0, 'Vinculado ao item de revenda p/ atualização automática via Hermes.'),
        ('beb_coca_2l', 'technical_sheet', 0, 0, 'Vinculado ao item de revenda p/ atualização automática via Hermes.'),
        ('beb_coca_zero_2l', 'technical_sheet', 0, 0, 'Vinculado ao item de revenda p/ atualização automática via Hermes.'),
        ('vin_la_plata', 'technical_sheet', 0, 50, 'Vinculado ao item de revenda p/ atualização automática via Hermes.'),
        ('vin_san_telmo', 'technical_sheet', 0, 50, 'Vinculado ao item de revenda (pausado).'),
        ('vin_cavic', 'technical_sheet', 0, 50, 'Vinculado ao item de revenda (pausado).')
    ) AS t(sku, cost_mode, pack_cents, del_pack_cents, notes)
    JOIN public.menu_items m ON m.account_id = v_acc AND m.sku = t.sku AND m.archived_at IS NULL
    WHERE NOT EXISTS (
      SELECT 1 FROM public.menu_item_cost_sheets s
      WHERE s.account_id = v_acc AND s.menu_item_id = m.id
    )
  LOOP
    INSERT INTO public.menu_item_cost_sheets (
      account_id, menu_item_id, cost_mode, direct_cost_cents, packaging_cost_cents, delivery_packaging_cents, notes
    ) VALUES (
      v_acc, rec.menu_item_id, rec.cost_mode, 0, rec.pack_cents, rec.del_pack_cents, rec.notes
    )
    RETURNING id INTO v_sheet_id;

    -- Se for empanada unitária, adiciona 50g da sub-receita Massa Base de Empanada
    IF rec.sku LIKE 'emp%' THEN
      INSERT INTO public.menu_item_cost_items (
        account_id, cost_sheet_id, component_type, subrecipe_id, quantity, usage_unit
      ) VALUES (
        v_acc, v_sheet_id, 'subrecipe', v_sub_id, 50.0000, 'g'
      );
    END IF;

    -- Adiciona insumos específicos de cada SKU
    INSERT INTO public.menu_item_cost_items (
      account_id, cost_sheet_id, component_type, ingredient_id, quantity, usage_unit
    )
    SELECT v_acc, v_sheet_id, 'ingredient', fi.id, ci.qty, ci.unit
    FROM (
      VALUES
        ('emp_carne', 'acem sem osso', 60.0, 'g'),
        ('emp_carne', 'ovos', 0.25, 'un'),
        ('emp_carne', 'cebola', 15.0, 'g'),
        ('emp_carne', 'azeitona', 5.0, 'g'),
        ('emp_ Frango com Espinafre e Cheddar', 'peito de frango', 50.0, 'g'),
        ('emp_ Frango com Espinafre e Cheddar', 'espinafre', 15.0, 'g'),
        ('emp_ Frango com Espinafre e Cheddar', 'requeijão cheddar', 20.0, 'g'),
        ('emp_Bacon Cheeseburger', 'ponta peito sem osso', 45.0, 'g'),
        ('emp_Bacon Cheeseburger', 'mussarela', 25.0, 'g'),
        ('emp_Bacon Cheeseburger', 'bacon', 12.0, 'g'),
        ('emp_hamburguer', 'ponta peito sem osso', 45.0, 'g'),
        ('emp_hamburguer', 'requeijão cheddar', 25.0, 'g'),
        ('emp_hamburguer', 'bacon', 10.0, 'g'),
        ('empcalabresa', 'calabresa', 55.0, 'g'),
        ('empcalabresa', 'cream cheese', 25.0, 'g'),
        ('emp_Atum', 'atum', 45.0, 'g'),
        ('emp_Atum', 'mussarela', 35.0, 'g'),
        ('emp_queijo_tomate', 'mussarela', 60.0, 'g'),
        ('emp_queijo_tomate', 'tomate granel', 20.0, 'g'),
        ('emp_queijo_tomate', 'manjericão e orégano', 2.0, 'g'),
        ('emp_queijo_cebola', 'mussarela', 55.0, 'g'),
        ('emp_queijo_cebola', 'cebola', 35.0, 'g'),
        ('emp_palmito', 'palmito pupunha picado', 50.0, 'g'),
        ('emp_palmito', 'requeijão', 30.0, 'g'),
        ('emp_Espinafre com Ricota e Tomate Seco', 'ricota', 40.0, 'g'),
        ('emp_Espinafre com Ricota e Tomate Seco', 'espinafre', 25.0, 'g'),
        ('emp_Espinafre com Ricota e Tomate Seco', 'tomate seco', 15.0, 'g'),
        ('emp_Escarola com Queijo', 'mussarela', 45.0, 'g'),
        ('emp_Escarola com Queijo', 'escarola', 40.0, 'g'),
        ('emp_romeu', 'mussarela', 40.0, 'g'),
        ('emp_romeu', 'goiabada', 40.0, 'g'),
        ('empchocolate', 'chocolate com avelã', 50.0, 'g'),
        ('empchocolate', 'morango', 25.0, 'g'),
        ('combo_quatro', 'embalagem preta', 1.0, 'un'),
        ('combo_coca', 'embalagem preta', 1.0, 'un'),
        ('combo_familia', 'caixa para pastel retangular', 1.0, 'un'),
        ('combo_quatro_ovomaltine', 'Tortinha de Ovomaltine (Combo)', 1.0, 'un'),
        ('combo_quatro_ovomaltine', 'embalagem preta', 1.0, 'un'),
        ('combo_quatro_cheesecake', 'Cheesecake de Frutas Vermelhas (Combo)', 1.0, 'un'),
        ('combo_quatro_cheesecake', 'embalagem preta', 1.0, 'un'),
        ('beb_coca_original_350', 'Coca-Cola Original 350ml', 1.0, 'un'),
        ('beb_coca_zero_350', 'Coca-Cola sem Açúcar 350ml', 1.0, 'un'),
        ('beb_coca_600', 'Coca-Cola Original 600ml', 1.0, 'un'),
        ('beb_coca_zero_600', 'Coca-Cola Zero 600ml', 1.0, 'un'),
        ('beb_coca_2l', 'Coca-Cola 2L', 1.0, 'un'),
        ('beb_coca_zero_2l', 'Coca-Cola zero 2L', 1.0, 'un'),
        ('vin_la_plata', 'Vinho La Plata Branco Argentino 750ml', 1.0, 'un'),
        ('vin_san_telmo', 'Vinho Tinto Argentino San Telmo Malbec 750ml', 1.0, 'un'),
        ('vin_cavic', 'Vinho Tinto Seco Argentino Cavic 750ml', 1.0, 'un')
    ) AS ci(sku, ing_name, qty, unit)
    JOIN public.financial_ingredients fi
      ON fi.account_id = v_acc AND lower(fi.name) = lower(ci.ing_name) AND fi.archived_at IS NULL
    WHERE ci.sku = rec.sku;

    -- Item filho fixo do Combo Coca-Cola (1x Coca-Cola Original 600ml)
    IF rec.sku = 'combo_coca' THEN
      INSERT INTO public.menu_item_cost_items (
        account_id, cost_sheet_id, component_type, child_menu_item_id, quantity, usage_unit
      )
      SELECT v_acc, v_sheet_id, 'child_menu_item', m_child.id, 1.0000, 'un'
      FROM public.menu_items m_child
      WHERE m_child.account_id = v_acc AND m_child.sku = 'beb_coca_600' AND m_child.archived_at IS NULL
      LIMIT 1;
    END IF;

    -- Mapeamento de SKUs canônicos em CARDAPIO_PROPRIO e WHATSAPP
    INSERT INTO public.menu_item_channel_mappings (account_id, menu_item_id, channel, external_sku, is_active)
    VALUES
      (v_acc, rec.menu_item_id, 'CARDAPIO_PROPRIO', rec.sku, true),
      (v_acc, rec.menu_item_id, 'WHATSAPP', rec.sku, true)
    ON CONFLICT (account_id, menu_item_id, channel) DO NOTHING;
  END LOOP;
END $$;

COMMIT;
