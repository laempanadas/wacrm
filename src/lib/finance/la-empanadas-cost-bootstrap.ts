// ============================================================
// Estrutura Padrão das 27 Fichas Técnicas — La Empanadas
//
// Responsabilidades:
//   1. Arquiva suavemente (archived_at) itens pessoais/avulsos de supermercado
//      que vieram do CSV histórico e não pertencem a receitas (sem tocar em financial_entries).
//   2. Normaliza unidades de insumos importados via CSV como `un` ("1 lote") para `kg` ou `l`,
//      permitindo uso por gramatura (`g` / `ml`) nas fichas técnicas sem erro de incompatibilidade.
//   3. Garante que todos os insumos base, embalagens, bebidas/vinhos de revenda e a
//      sub-receita "Massa Base de Empanada" existam na conta.
//   4. Monta de forma 100% idempotente as 27 fichas técnicas oficiais (`menu_item_cost_sheets`
//      + `menu_item_cost_items` + `menu_item_channel_mappings`), preservando fichas já editadas
//      pelo usuário quando `overwriteExisting` for `false` (default).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { computeCatalogCosts } from './cost-engine';
import { fromCents } from './money';
import { loadAccountComputedCatalog } from './order-snapshot';
import { normalizeTextKey } from './purchases-intake';
import { ensureAccountFinancialSeeded } from './server-helpers';
import type {
  CostMode,
  FinancialIngredient,
  FinancialSubrecipe,
  IngredientKind,
  MeasurementUnit,
  MenuItemCostSheet,
  MenuItemForCosting,
} from './types';

type CostSheetItemRow = NonNullable<MenuItemCostSheet['items']>[number];

export const OFF_MENU_PERSONAL_INGREDIENT_KEYS: ReadonlySet<string> = new Set(
  [
    'Bis',
    'bombom Nestle',
    'brócolis',
    'batata Yoki',
    'carvão',
    'cerveja Amstel 269ml',
    'guaraná',
    'iogurte',
    'Monster',
  ].map((n) => normalizeTextKey(n))
);

export interface IngredientNormalizationRule {
  normKey: string;
  targetUnit: MeasurementUnit;
  /** Se definido, multiplica o `purchase_qty` original quando ainda estiver em `un`; senão usa `fixedQty`. */
  qtyMultiplierFromUn?: number;
  fixedQty?: number;
  yieldPct?: number;
  noteSuffix: string;
}

export const HERMES_INGREDIENT_UNIT_NORMALIZATIONS: readonly IngredientNormalizationRule[] =
  [
    {
      normKey: normalizeTextKey('farinha Nita pastel 5kg'),
      targetUnit: 'kg',
      qtyMultiplierFromUn: 5,
      noteSuffix: 'Normalizado p/ kg (pacotes de 5kg)',
    },
    {
      normKey: normalizeTextKey('cream cheese'),
      targetUnit: 'kg',
      qtyMultiplierFromUn: 1.01,
      noteSuffix: 'Normalizado p/ kg (bisnaga padrão ~1,01kg — conferir peso)',
    },
    {
      normKey: normalizeTextKey('goiabada'),
      targetUnit: 'kg',
      qtyMultiplierFromUn: 1.01,
      noteSuffix: 'Normalizado p/ kg (embalagem ~1,01kg — conferir peso)',
    },
    {
      normKey: normalizeTextKey('atum'),
      targetUnit: 'kg',
      qtyMultiplierFromUn: 0.5,
      yieldPct: 85,
      noteSuffix:
        'Normalizado p/ kg (~500g bruto/un c/ 85% drenado — conferir peso)',
    },
    {
      normKey: normalizeTextKey('bacon'),
      targetUnit: 'kg',
      fixedQty: 1.0,
      yieldPct: 85,
      noteSuffix: 'Normalizado p/ kg (~1,0kg c/ 85% aproveitamento)',
    },
    {
      normKey: normalizeTextKey('bacon defumado'),
      targetUnit: 'kg',
      fixedQty: 0.35,
      yieldPct: 85,
      noteSuffix: 'Normalizado p/ kg (~350g c/ 85% aproveitamento)',
    },
    {
      normKey: normalizeTextKey('peito de frango'),
      targetUnit: 'kg',
      fixedQty: 1.5,
      yieldPct: 80,
      noteSuffix:
        'Normalizado p/ kg (~1,5kg c/ 80% rendimento cozido/desfiado — conferir peso)',
    },
    {
      normKey: normalizeTextKey('requeijão'),
      targetUnit: 'kg',
      fixedQty: 1.8,
      noteSuffix: 'Normalizado p/ kg (bisnaga/balde ~1,8kg — conferir peso)',
    },
    {
      normKey: normalizeTextKey('requeijão cheddar'),
      targetUnit: 'kg',
      fixedQty: 1.2,
      noteSuffix: 'Normalizado p/ kg (bisnaga ~1,2kg — conferir peso)',
    },
    {
      normKey: normalizeTextKey('ricota'),
      targetUnit: 'kg',
      fixedQty: 0.4,
      noteSuffix: 'Normalizado p/ kg (peça ~400g — conferir peso)',
    },
    {
      normKey: normalizeTextKey('espinafre'),
      targetUnit: 'kg',
      fixedQty: 0.25,
      yieldPct: 75,
      noteSuffix: 'Normalizado p/ kg (maço ~250g c/ 75% folhas limpas)',
    },
    {
      normKey: normalizeTextKey('cebola'),
      targetUnit: 'kg',
      fixedQty: 3.0,
      yieldPct: 85,
      noteSuffix: 'Normalizado p/ kg (lote ~3,0kg c/ 85% aproveitamento)',
    },
    {
      normKey: normalizeTextKey('azeitona'),
      targetUnit: 'kg',
      fixedQty: 0.5,
      noteSuffix: 'Normalizado p/ kg (pote/sachê drenado ~500g)',
    },
    {
      normKey: normalizeTextKey('sal'),
      targetUnit: 'kg',
      fixedQty: 1.0,
      noteSuffix: 'Normalizado p/ kg (pacote 1kg)',
    },
    {
      normKey: normalizeTextKey('vinagre'),
      targetUnit: 'l',
      fixedQty: 0.75,
      noteSuffix: 'Normalizado p/ litros (frasco 750ml)',
    },
    {
      normKey: normalizeTextKey('chocolate com avelã'),
      targetUnit: 'kg',
      fixedQty: 1.01,
      noteSuffix: 'Normalizado p/ kg (bisnaga 1,01kg)',
    },
  ];

export interface SeedIngredientDefinition {
  key: string;
  name: string;
  aliases?: string[];
  kind: IngredientKind;
  purchase_unit: MeasurementUnit;
  purchase_qty: number;
  purchase_cost_cents: number;
  yield_pct: number;
  supplier: string;
  notes: string;
}

export const LA_EMPANADAS_REQUIRED_INGREDIENTS: readonly SeedIngredientDefinition[] =
  [
    // Insumos já presentes nas notas reais da loja (usados como fallback se a conta ainda não importou)
    {
      key: 'farinha',
      name: 'farinha Nita pastel 5kg',
      aliases: ['farinha de trigo', 'farinha de trigo especial'],
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 10,
      purchase_cost_cents: 3698,
      yield_pct: 100,
      supplier: 'WMS SUPERMERCADOS DO BRASIL LTDA',
      notes: 'Base nota real WMS (10kg = R$ 36,98)',
    },
    {
      key: 'mussarela',
      name: 'mussarela',
      aliases: ['queijo mussarela', 'mucarela', 'queijo mucarela'],
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 10.7,
      purchase_cost_cents: 37001,
      yield_pct: 100,
      supplier: 'RARA Distribuidora de Alimentos Ltda',
      notes: 'Base nota real RARA (10,7kg = R$ 370,01)',
    },
    {
      key: 'calabresa',
      name: 'calabresa',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 5,
      purchase_cost_cents: 7990,
      yield_pct: 100,
      supplier: 'RARA Distribuidora de Alimentos Ltda',
      notes: 'Base nota real RARA (5kg = R$ 79,90)',
    },
    {
      key: 'acem',
      name: 'acem sem osso',
      aliases: ['miolo de acem', 'carne moida'],
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 2.178,
      purchase_cost_cents: 8668,
      yield_pct: 90,
      supplier: 'WMS SUPERMERCADOS DO BRASIL LTDA',
      notes: 'Base nota real WMS (2,178kg = R$ 86,68)',
    },
    {
      key: 'ponta_peito',
      name: 'ponta peito sem osso',
      aliases: ['peito bovino', 'blend hamburguer'],
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 1.274,
      purchase_cost_cents: 4967,
      yield_pct: 90,
      supplier: 'WMS SUPERMERCADOS DO BRASIL LTDA',
      notes: 'Base nota real WMS (1,274kg = R$ 49,67)',
    },
    {
      key: 'tomate',
      name: 'tomate granel',
      aliases: ['tomate'],
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 0.576,
      purchase_cost_cents: 1324,
      yield_pct: 90,
      supplier: 'CIA BRASILEIRA DE DISTRIBUICAO',
      notes: 'Base nota real Pão de Açúcar (0,576kg = R$ 13,24)',
    },
    {
      key: 'cream_cheese',
      name: 'cream cheese',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 6.06,
      purchase_cost_cents: 18228,
      yield_pct: 100,
      supplier: 'RARA Distribuidora de Alimentos Ltda',
      notes: 'Base nota real RARA (6 bisnagas ~1,01kg = R$ 182,28)',
    },
    {
      key: 'goiabada',
      name: 'goiabada',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 2.02,
      purchase_cost_cents: 2376,
      yield_pct: 100,
      supplier: 'RARA Distribuidora de Alimentos Ltda',
      notes: 'Base nota real RARA (2 un ~1,01kg = R$ 23,76)',
    },
    {
      key: 'atum',
      name: 'atum',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 2.0,
      purchase_cost_cents: 9592,
      yield_pct: 85,
      supplier: 'RARA Distribuidora de Alimentos Ltda',
      notes: 'Base nota real RARA (4 un = R$ 95,92 — conferir peso drenado)',
    },
    {
      key: 'bacon',
      name: 'bacon',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 1.0,
      purchase_cost_cents: 2378,
      yield_pct: 85,
      supplier: 'RARA Distribuidora de Alimentos Ltda',
      notes: 'Base nota real RARA (R$ 23,78/kg)',
    },
    {
      key: 'frango',
      name: 'peito de frango',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 1.5,
      purchase_cost_cents: 3704,
      yield_pct: 80,
      supplier: 'SENDAS DISTRIBUIDORA S/A LJ123',
      notes: 'Base nota real Sendas (R$ 37,04 p/ ~1,5kg)',
    },
    {
      key: 'requeijao',
      name: 'requeijão',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 1.8,
      purchase_cost_cents: 4798,
      yield_pct: 100,
      supplier: 'RARA Distribuidora de Alimentos Ltda',
      notes: 'Base nota real RARA (R$ 47,98 p/ ~1,8kg)',
    },
    {
      key: 'cheddar',
      name: 'requeijão cheddar',
      aliases: ['cheddar'],
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 1.2,
      purchase_cost_cents: 2490,
      yield_pct: 100,
      supplier: 'SENDAS DISTRIBUIDORA S/A LJ123',
      notes: 'Base nota real Sendas (R$ 24,90 p/ ~1,2kg)',
    },
    {
      key: 'ricota',
      name: 'ricota',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 0.4,
      purchase_cost_cents: 702,
      yield_pct: 100,
      supplier: 'SENDAS DISTRIBUIDORA S/A LJ123',
      notes: 'Base nota real Sendas (R$ 7,02 p/ ~400g)',
    },
    {
      key: 'espinafre',
      name: 'espinafre',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 0.25,
      purchase_cost_cents: 449,
      yield_pct: 75,
      supplier: 'SENDAS DISTRIBUIDORA S/A LJ123',
      notes: 'Base nota real Sendas (maço ~250g = R$ 4,49)',
    },
    {
      key: 'cebola',
      name: 'cebola',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 3.0,
      purchase_cost_cents: 1862,
      yield_pct: 85,
      supplier: 'SENDAS DISTRIBUIDORA S/A LJ123',
      notes: 'Base nota real Sendas (lote ~3kg = R$ 18,62)',
    },
    {
      key: 'azeitona',
      name: 'azeitona',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 0.5,
      purchase_cost_cents: 1195,
      yield_pct: 100,
      supplier: 'SENDAS DISTRIBUIDORA S/A LJ123',
      notes: 'Base nota real Sendas (sachê ~500g = R$ 11,95)',
    },
    {
      key: 'sal',
      name: 'sal',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 1.0,
      purchase_cost_cents: 389,
      yield_pct: 100,
      supplier: 'SENDAS DISTRIBUIDORA S/A LJ123',
      notes: 'Base nota real Sendas (1kg = R$ 3,89)',
    },
    {
      key: 'vinagre',
      name: 'vinagre',
      kind: 'ingredient',
      purchase_unit: 'l',
      purchase_qty: 0.75,
      purchase_cost_cents: 349,
      yield_pct: 100,
      supplier: 'SENDAS DISTRIBUIDORA S/A LJ123',
      notes: 'Base nota real Sendas (750ml = R$ 3,49)',
    },
    {
      key: 'chocolate',
      name: 'chocolate com avelã',
      aliases: ['chocolate ao leite'],
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 1.01,
      purchase_cost_cents: 3598,
      yield_pct: 100,
      supplier: 'NADIR DISTRIBUIDORA DE ALIMENTOS',
      notes: 'Base nota real Nadir (1,01kg = R$ 35,98)',
    },

    // Insumos complementares de cozinha (referência inicial até próxima nota no Hermes)
    {
      key: 'gordura',
      name: 'gordura vegetal / margarina',
      aliases: ['margarina', 'manteiga', 'banha'],
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 1.0,
      purchase_cost_cents: 1690,
      yield_pct: 100,
      supplier: 'Atacado',
      notes: '[REFERÊNCIA INICIAL] Conferir custo/kg na próxima nota da massa',
    },
    {
      key: 'ovos',
      name: 'ovos',
      aliases: ['ovo'],
      kind: 'ingredient',
      purchase_unit: 'un',
      purchase_qty: 30,
      purchase_cost_cents: 2400,
      yield_pct: 100,
      supplier: 'Atacado',
      notes: '[REFERÊNCIA INICIAL] Cartela 30 ovos (R$ 0,80/un) — conferir na próxima nota',
    },
    {
      key: 'palmito',
      name: 'palmito pupunha picado',
      aliases: ['palmito', 'palmito pupunha'],
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 1.8,
      purchase_cost_cents: 5400,
      yield_pct: 100,
      supplier: 'RARA / Atacado',
      notes: '[REFERÊNCIA INICIAL] Vidro 1,8kg drenado — conferir na próxima nota',
    },
    {
      key: 'escarola',
      name: 'escarola',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 0.35,
      purchase_cost_cents: 550,
      yield_pct: 75,
      supplier: 'Hortifruti',
      notes: '[REFERÊNCIA INICIAL] Maço ~350g c/ 75% aproveitamento — conferir na próxima nota',
    },
    {
      key: 'tomate_seco',
      name: 'tomate seco',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 1.0,
      purchase_cost_cents: 3800,
      yield_pct: 100,
      supplier: 'RARA / Atacado',
      notes: '[REFERÊNCIA INICIAL] Balde 1kg drenado — conferir na próxima nota',
    },
    {
      key: 'ervas',
      name: 'manjericão e orégano',
      aliases: ['manjericao', 'oregano'],
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 0.2,
      purchase_cost_cents: 1200,
      yield_pct: 100,
      supplier: 'Hortifruti / Atacado',
      notes: '[REFERÊNCIA INICIAL] Ervas aromáticas — conferir na próxima nota',
    },
    {
      key: 'morango',
      name: 'morango',
      kind: 'ingredient',
      purchase_unit: 'kg',
      purchase_qty: 0.25,
      purchase_cost_cents: 850,
      yield_pct: 90,
      supplier: 'Hortifruti',
      notes: '[REFERÊNCIA INICIAL] Bandeja 250g (item pausado)',
    },

    // Embalagens reais (Alcalima e Stillos)
    {
      key: 'emb_preta',
      name: 'embalagem preta',
      kind: 'packaging',
      purchase_unit: 'un',
      purchase_qty: 50,
      purchase_cost_cents: 4990,
      yield_pct: 100,
      supplier: 'Alcalima Grafica e Editora Ltda',
      notes: 'Base nota real Alcalima (50 un = R$ 49,90 -> R$ 1,00/un)',
    },
    {
      key: 'caixa_retangular',
      name: 'caixa para pastel retangular',
      kind: 'packaging',
      purchase_unit: 'un',
      purchase_qty: 100,
      purchase_cost_cents: 18000,
      yield_pct: 100,
      supplier: 'STILLOS EMBALAGENS',
      notes: 'Base nota real Stillos (100 un = R$ 180,00 -> R$ 1,80/un)',
    },

    // Bebidas, Vinhos e Sobremesas de Revenda (`resale` -> atualiza automático via Hermes)
    {
      key: 'coca_350',
      name: 'Coca-Cola Original 350ml',
      kind: 'resale',
      purchase_unit: 'un',
      purchase_qty: 12,
      purchase_cost_cents: 3792,
      yield_pct: 100,
      supplier: 'SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A',
      notes: '[REFERÊNCIA INICIAL] Fardo 12x350ml (R$ 3,16/un) — atualiza automático via Hermes',
    },
    {
      key: 'coca_zero_350',
      name: 'Coca-Cola sem Açúcar 350ml',
      aliases: ['Coca-Cola Zero 350ml'],
      kind: 'resale',
      purchase_unit: 'un',
      purchase_qty: 12,
      purchase_cost_cents: 3792,
      yield_pct: 100,
      supplier: 'SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A',
      notes: '[REFERÊNCIA INICIAL] Fardo 12x350ml (R$ 3,16/un) — atualiza automático via Hermes',
    },
    {
      key: 'coca_600',
      name: 'Coca-Cola Original 600ml',
      kind: 'resale',
      purchase_unit: 'un',
      purchase_qty: 6,
      purchase_cost_cents: 3300,
      yield_pct: 100,
      supplier: 'SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A',
      notes: '[REFERÊNCIA INICIAL] Fardo 6x600ml (R$ 5,50/un) — atualiza automático via Hermes',
    },
    {
      key: 'coca_zero_600',
      name: 'Coca-Cola Zero 600ml',
      kind: 'resale',
      purchase_unit: 'un',
      purchase_qty: 6,
      purchase_cost_cents: 3300,
      yield_pct: 100,
      supplier: 'SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A',
      notes: '[REFERÊNCIA INICIAL] Fardo 6x600ml (R$ 5,50/un) — atualiza automático via Hermes',
    },
    {
      key: 'coca_2l',
      name: 'Coca-Cola 2L',
      kind: 'resale',
      purchase_unit: 'un',
      purchase_qty: 6,
      purchase_cost_cents: 5340,
      yield_pct: 100,
      supplier: 'SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A',
      notes: '[REFERÊNCIA INICIAL] Fardo 6x2L (R$ 8,90/un) — atualiza automático via Hermes',
    },
    {
      key: 'coca_zero_2l',
      name: 'Coca-Cola zero 2L',
      kind: 'resale',
      purchase_unit: 'un',
      purchase_qty: 6,
      purchase_cost_cents: 5340,
      yield_pct: 100,
      supplier: 'SPAL INDUSTRIA BRASILEIRA DE BEBIDAS S/A',
      notes: '[REFERÊNCIA INICIAL] Fardo 6x2L (R$ 8,90/un) — atualiza automático via Hermes',
    },
    {
      key: 'vinho_la_plata',
      name: 'Vinho La Plata Branco Argentino 750ml',
      kind: 'resale',
      purchase_unit: 'un',
      purchase_qty: 1,
      purchase_cost_cents: 2490,
      yield_pct: 100,
      supplier: 'Importadora / Atacado',
      notes: '[REFERÊNCIA INICIAL] Conferir custo unitário de compra da garrafa',
    },
    {
      key: 'vinho_san_telmo',
      name: 'Vinho Tinto Argentino San Telmo Malbec 750ml',
      kind: 'resale',
      purchase_unit: 'un',
      purchase_qty: 1,
      purchase_cost_cents: 3690,
      yield_pct: 100,
      supplier: 'Importadora / Atacado',
      notes: '[REFERÊNCIA INICIAL] Item pausado — conferir custo de compra',
    },
    {
      key: 'vinho_cavic',
      name: 'Vinho Tinto Seco Argentino Cavic 750ml',
      kind: 'resale',
      purchase_unit: 'un',
      purchase_qty: 1,
      purchase_cost_cents: 1790,
      yield_pct: 100,
      supplier: 'Importadora / Atacado',
      notes: '[REFERÊNCIA INICIAL] Item pausado — conferir custo de compra',
    },
    {
      key: 'sobremesa_ovomaltine',
      name: 'Tortinha de Ovomaltine (Combo)',
      kind: 'resale',
      purchase_unit: 'un',
      purchase_qty: 1,
      purchase_cost_cents: 750,
      yield_pct: 100,
      supplier: 'Fornecedor Sobremesas',
      notes: '[REFERÊNCIA INICIAL] Sobremesa do combo pausado — conferir custo',
    },
    {
      key: 'sobremesa_cheesecake',
      name: 'Cheesecake de Frutas Vermelhas (Combo)',
      kind: 'resale',
      purchase_unit: 'un',
      purchase_qty: 1,
      purchase_cost_cents: 850,
      yield_pct: 100,
      supplier: 'Fornecedor Sobremesas',
      notes: '[REFERÊNCIA INICIAL] Sobremesa do combo pausado — conferir custo',
    },
  ];

export const LA_EMPANADAS_DOUGH_SUBRECIPE = {
  name: 'Massa Base de Empanada',
  yield_qty: 7000,
  yield_unit: 'g' as MeasurementUnit,
  notes:
    'Batelada base (5kg farinha + 750g gordura + 100g sal + 50ml vinagre + ~1,1L água = 7.000g / ~140 discos de 50g). Ajuste se sua receita tiver outro rendimento.',
  items: [
    { ingredientKey: 'farinha', quantity: 5000, usage_unit: 'g' as MeasurementUnit },
    { ingredientKey: 'gordura', quantity: 750, usage_unit: 'g' as MeasurementUnit },
    { ingredientKey: 'sal', quantity: 100, usage_unit: 'g' as MeasurementUnit },
    { ingredientKey: 'vinagre', quantity: 50, usage_unit: 'ml' as MeasurementUnit },
  ],
};

export type TemplateComponentRef =
  | {
      type: 'subrecipe_dough';
      quantity: number;
      usage_unit: MeasurementUnit;
    }
  | {
      type: 'ingredient';
      ingredientKey: string;
      quantity: number;
      usage_unit: MeasurementUnit;
    }
  | {
      type: 'child_sku';
      childSku: string;
      quantity: number;
    };

export interface CostSheetTemplateDefinition {
  sku: string;
  fallbackName: string;
  cost_mode: CostMode;
  packaging_cost_cents: number;
  delivery_packaging_cents: number;
  notes: string;
  components: TemplateComponentRef[];
}

export const LA_EMPANADAS_COST_TEMPLATES: readonly CostSheetTemplateDefinition[] =
  [
    // 1. Empanadas Salgadas & Doces (13 sabores — disco 50g + recheio ~80g + rateio embalagem R$ 0,25)
    {
      sku: 'emp_carne',
      fallbackName: 'Empanada de Carne com Ovos',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 60g carne + 1/4 ovo + 15g cebola + 5g azeitona). Ajuste na balança se necessário.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'acem', quantity: 60, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'ovos', quantity: 0.25, usage_unit: 'un' },
        { type: 'ingredient', ingredientKey: 'cebola', quantity: 15, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'azeitona', quantity: 5, usage_unit: 'g' },
      ],
    },
    {
      sku: 'emp_ Frango com Espinafre e Cheddar',
      fallbackName: 'Empanada de Frango com Espinafre e Cheddar',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 50g frango + 15g espinafre + 20g cheddar). Ajuste na balança se necessário.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'frango', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'espinafre', quantity: 15, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'cheddar', quantity: 20, usage_unit: 'g' },
      ],
    },
    {
      sku: 'emp_Bacon Cheeseburger',
      fallbackName: 'Empanada Bacon Cheeseburger',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 45g blend bovino + 25g mussarela + 12g bacon). Ajuste na balança se necessário.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'ponta_peito', quantity: 45, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'mussarela', quantity: 25, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'bacon', quantity: 12, usage_unit: 'g' },
      ],
    },
    {
      sku: 'emp_hamburguer',
      fallbackName: 'Empanada Hamburguer',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 45g blend bovino + 25g cheddar + 10g bacon). Ajuste na balança se necessário.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'ponta_peito', quantity: 45, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'cheddar', quantity: 25, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'bacon', quantity: 10, usage_unit: 'g' },
      ],
    },
    {
      sku: 'empcalabresa',
      fallbackName: 'Empanada de Calabresa com Cream Cheese',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 55g calabresa + 25g cream cheese). Ajuste na balança se necessário.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'calabresa', quantity: 55, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'cream_cheese', quantity: 25, usage_unit: 'g' },
      ],
    },
    {
      sku: 'emp_Atum',
      fallbackName: 'Empanada de Atum com Queijo',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 45g atum + 35g mussarela). Ajuste na balança se necessário.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'atum', quantity: 45, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'mussarela', quantity: 35, usage_unit: 'g' },
      ],
    },
    {
      sku: 'emp_queijo_tomate',
      fallbackName: 'Empanada de Queijo, Tomate, Manjericão e Orégano',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 60g mussarela + 20g tomate + 2g manjericão/orégano). Ajuste na balança se necessário.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'mussarela', quantity: 60, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'tomate', quantity: 20, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'ervas', quantity: 2, usage_unit: 'g' },
      ],
    },
    {
      sku: 'emp_queijo_cebola',
      fallbackName: 'Empanada de Queijo com Cebola Caramelizada',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 55g mussarela + 35g cebola). Ajuste na balança se necessário.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'mussarela', quantity: 55, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'cebola', quantity: 35, usage_unit: 'g' },
      ],
    },
    {
      sku: 'emp_palmito',
      fallbackName: 'Empanada de Palmito',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 50g palmito pupunha + 30g requeijão cremoso). Ajuste na balança se necessário.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'palmito', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'requeijao', quantity: 30, usage_unit: 'g' },
      ],
    },
    {
      sku: 'emp_Espinafre com Ricota e Tomate Seco',
      fallbackName: 'Empanada de Espinafre com Ricota e Tomate Seco',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 40g ricota + 25g espinafre + 15g tomate seco). Ajuste na balança se necessário.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'ricota', quantity: 40, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'espinafre', quantity: 25, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'tomate_seco', quantity: 15, usage_unit: 'g' },
      ],
    },
    {
      sku: 'emp_Escarola com Queijo',
      fallbackName: 'Empanada de Escarola com Queijo',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 45g mussarela + 40g escarola). Ajuste na balança se necessário.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'mussarela', quantity: 45, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'escarola', quantity: 40, usage_unit: 'g' },
      ],
    },
    {
      sku: 'emp_romeu',
      fallbackName: 'Empanada Romeu e Julieta',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 40g mussarela + 40g goiabada). Ajuste na balança se necessário.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'mussarela', quantity: 40, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'goiabada', quantity: 40, usage_unit: 'g' },
      ],
    },
    {
      sku: 'empchocolate',
      fallbackName: 'Empanada de Chocolate ao Leite com Morango',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 25,
      delivery_packaging_cents: 15,
      notes:
        'Estrutura padrão (disco 50g + 50g chocolate + 25g morango). Item atualmente pausado no cardápio.',
      components: [
        { type: 'subrecipe_dough', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'chocolate', quantity: 50, usage_unit: 'g' },
        { type: 'ingredient', ingredientKey: 'morango', quantity: 25, usage_unit: 'g' },
      ],
    },

    // 2. Combos (5 combos — calculam automaticamente N × média simples das empanadas ativas + itens fixos)
    {
      sku: 'combo_quatro',
      fallbackName: 'Combo 4 Empanadas',
      cost_mode: 'combo',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 25,
      notes: '4x média automática das empanadas ativas + 1 embalagem preta.',
      components: [
        { type: 'ingredient', ingredientKey: 'emb_preta', quantity: 1, usage_unit: 'un' },
      ],
    },
    {
      sku: 'combo_coca',
      fallbackName: 'Combo Coca-Cola',
      cost_mode: 'combo',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 30,
      notes:
        '4x média automática das empanadas ativas + 1 Coca-Cola Original 600ml + 1 embalagem preta.',
      components: [
        { type: 'child_sku', childSku: 'beb_coca_600', quantity: 1 },
        { type: 'ingredient', ingredientKey: 'emb_preta', quantity: 1, usage_unit: 'un' },
      ],
    },
    {
      sku: 'combo_familia',
      fallbackName: 'Combo Família (8 Empanadas Assadas)',
      cost_mode: 'combo',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 40,
      notes:
        '8x média automática das empanadas ativas + 1 caixa retangular grande.',
      components: [
        {
          type: 'ingredient',
          ingredientKey: 'caixa_retangular',
          quantity: 1,
          usage_unit: 'un',
        },
      ],
    },
    {
      sku: 'combo_quatro_ovomaltine',
      fallbackName: 'Combo 4 Empanadas + Tortinha de Ovomaltine',
      cost_mode: 'combo',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 30,
      notes:
        '4x média automática das empanadas ativas + 1 Tortinha de Ovomaltine + 1 caixa.',
      components: [
        {
          type: 'ingredient',
          ingredientKey: 'sobremesa_ovomaltine',
          quantity: 1,
          usage_unit: 'un',
        },
        { type: 'ingredient', ingredientKey: 'emb_preta', quantity: 1, usage_unit: 'un' },
      ],
    },
    {
      sku: 'combo_quatro_cheesecake',
      fallbackName: 'Combo 4 Empanadas + Cheesecake de Frutas Vermelhas',
      cost_mode: 'combo',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 30,
      notes:
        '4x média automática das empanadas ativas + 1 Cheesecake + 1 caixa.',
      components: [
        {
          type: 'ingredient',
          ingredientKey: 'sobremesa_cheesecake',
          quantity: 1,
          usage_unit: 'un',
        },
        { type: 'ingredient', ingredientKey: 'emb_preta', quantity: 1, usage_unit: 'un' },
      ],
    },

    // 3. Bebidas & Vinhos (9 itens vinculados a insumo `resale` -> atualizam CMV sozinhos via notas no Hermes)
    {
      sku: 'beb_coca_original_350',
      fallbackName: 'Coca-Cola Original 350ml',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 0,
      notes: 'Vinculado ao item de revenda p/ atualização automática de preço via Hermes.',
      components: [
        { type: 'ingredient', ingredientKey: 'coca_350', quantity: 1, usage_unit: 'un' },
      ],
    },
    {
      sku: 'beb_coca_zero_350',
      fallbackName: 'Coca-Cola sem Açúcar 350ml',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 0,
      notes: 'Vinculado ao item de revenda p/ atualização automática de preço via Hermes.',
      components: [
        { type: 'ingredient', ingredientKey: 'coca_zero_350', quantity: 1, usage_unit: 'un' },
      ],
    },
    {
      sku: 'beb_coca_600',
      fallbackName: 'Coca-Cola Original 600ml',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 0,
      notes: 'Vinculado ao item de revenda p/ atualização automática de preço via Hermes.',
      components: [
        { type: 'ingredient', ingredientKey: 'coca_600', quantity: 1, usage_unit: 'un' },
      ],
    },
    {
      sku: 'beb_coca_zero_600',
      fallbackName: 'Coca-Cola Zero 600ml',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 0,
      notes: 'Vinculado ao item de revenda p/ atualização automática de preço via Hermes.',
      components: [
        { type: 'ingredient', ingredientKey: 'coca_zero_600', quantity: 1, usage_unit: 'un' },
      ],
    },
    {
      sku: 'beb_coca_2l',
      fallbackName: 'Coca-Cola 2L',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 0,
      notes: 'Vinculado ao item de revenda p/ atualização automática de preço via Hermes.',
      components: [
        { type: 'ingredient', ingredientKey: 'coca_2l', quantity: 1, usage_unit: 'un' },
      ],
    },
    {
      sku: 'beb_coca_zero_2l',
      fallbackName: 'Coca-Cola zero 2L',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 0,
      notes: 'Vinculado ao item de revenda p/ atualização automática de preço via Hermes.',
      components: [
        { type: 'ingredient', ingredientKey: 'coca_zero_2l', quantity: 1, usage_unit: 'un' },
      ],
    },
    {
      sku: 'vin_la_plata',
      fallbackName: 'Vinho La Plata Branco Argentino 750ml',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 50,
      notes: 'Vinculado ao item de revenda p/ atualização automática de preço via Hermes.',
      components: [
        { type: 'ingredient', ingredientKey: 'vinho_la_plata', quantity: 1, usage_unit: 'un' },
      ],
    },
    {
      sku: 'vin_san_telmo',
      fallbackName: 'Vinho Tinto Argentino San Telmo Malbec 750ml',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 50,
      notes: 'Vinculado ao item de revenda (pausado no cardápio).',
      components: [
        { type: 'ingredient', ingredientKey: 'vinho_san_telmo', quantity: 1, usage_unit: 'un' },
      ],
    },
    {
      sku: 'vin_cavic',
      fallbackName: 'Vinho Tinto Seco Argentino Cavic 750ml',
      cost_mode: 'technical_sheet',
      packaging_cost_cents: 0,
      delivery_packaging_cents: 50,
      notes: 'Vinculado ao item de revenda (pausado no cardápio).',
      components: [
        { type: 'ingredient', ingredientKey: 'vinho_cavic', quantity: 1, usage_unit: 'un' },
      ],
    },
  ];

/**
 * Monta em memória a estrutura completa das 27 fichas técnicas para simulação/testes
 * sem depender de chamadas ao banco.
 */
export function buildLaEmpanadasPreviewCatalog(
  accountId: string,
  menuItems: MenuItemForCosting[]
): {
  ingredients: FinancialIngredient[];
  subrecipes: FinancialSubrecipe[];
  costSheets: MenuItemCostSheet[];
} {
  const ingIdByKey = new Map<string, string>();
  const ingredients: FinancialIngredient[] =
    LA_EMPANADAS_REQUIRED_INGREDIENTS.map((def, idx) => {
      const id = `ing-${idx + 1}-${def.key}`;
      ingIdByKey.set(def.key, id);
      return {
        id,
        account_id: accountId,
        name: def.name,
        kind: def.kind,
        purchase_unit: def.purchase_unit,
        purchase_qty: def.purchase_qty,
        purchase_cost_cents: def.purchase_cost_cents,
        yield_pct: def.yield_pct,
        supplier: def.supplier,
        notes: def.notes,
      };
    });

  const subId = 'sub-dough-base';
  const subrecipes: FinancialSubrecipe[] = [
    {
      id: subId,
      account_id: accountId,
      name: LA_EMPANADAS_DOUGH_SUBRECIPE.name,
      yield_qty: LA_EMPANADAS_DOUGH_SUBRECIPE.yield_qty,
      yield_unit: LA_EMPANADAS_DOUGH_SUBRECIPE.yield_unit,
      notes: LA_EMPANADAS_DOUGH_SUBRECIPE.notes,
      items: LA_EMPANADAS_DOUGH_SUBRECIPE.items.map((it, idx) => ({
        id: `sub-item-${idx + 1}`,
        account_id: accountId,
        subrecipe_id: subId,
        ingredient_id: ingIdByKey.get(it.ingredientKey) ?? '',
        quantity: it.quantity,
        usage_unit: it.usage_unit,
      })),
    },
  ];

  const menuBySku = new Map<string, MenuItemForCosting>();
  const menuByNormName = new Map<string, MenuItemForCosting>();
  for (const m of menuItems) {
    if (m.sku) menuBySku.set(m.sku.trim(), m);
    menuByNormName.set(normalizeTextKey(m.name), m);
  }

  const costSheets: MenuItemCostSheet[] = [];
  LA_EMPANADAS_COST_TEMPLATES.forEach((tpl, idx) => {
    const matched =
      menuBySku.get(tpl.sku) ??
      menuByNormName.get(normalizeTextKey(tpl.fallbackName));
    if (!matched) return;

    const sheetId = `sheet-${idx + 1}`;
    const items: CostSheetItemRow[] = [];
    tpl.components.forEach((comp, cIdx) => {
      if (comp.type === 'subrecipe_dough') {
        items.push({
          id: `${sheetId}-c-${cIdx}`,
          account_id: accountId,
          cost_sheet_id: sheetId,
          component_type: 'subrecipe',
          ingredient_id: null,
          subrecipe_id: subId,
          child_menu_item_id: null,
          quantity: comp.quantity,
          usage_unit: comp.usage_unit,
        });
      } else if (comp.type === 'ingredient') {
        const targetId = ingIdByKey.get(comp.ingredientKey);
        if (!targetId) return;
        items.push({
          id: `${sheetId}-c-${cIdx}`,
          account_id: accountId,
          cost_sheet_id: sheetId,
          component_type: 'ingredient',
          ingredient_id: targetId,
          subrecipe_id: null,
          child_menu_item_id: null,
          quantity: comp.quantity,
          usage_unit: comp.usage_unit,
        });
      } else if (comp.type === 'child_sku') {
        const child = menuBySku.get(comp.childSku);
        if (!child) return;
        items.push({
          id: `${sheetId}-c-${cIdx}`,
          account_id: accountId,
          cost_sheet_id: sheetId,
          component_type: 'child_menu_item',
          ingredient_id: null,
          subrecipe_id: null,
          child_menu_item_id: child.id,
          quantity: comp.quantity,
          usage_unit: 'un',
        });
      }
    });

    costSheets.push({
      id: sheetId,
      account_id: accountId,
      menu_item_id: matched.id,
      cost_mode: tpl.cost_mode,
      direct_cost_cents: 0,
      packaging_cost_cents: tpl.packaging_cost_cents,
      delivery_packaging_cents: tpl.delivery_packaging_cents,
      target_profit_pct: null,
      notes: tpl.notes,
      items,
    });
  });

  return { ingredients, subrecipes, costSheets };
}

export interface BootstrapCostStructureResult {
  archivedPersonalIngredientsCount: number;
  normalizedIngredientsCount: number;
  createdIngredientsCount: number;
  subrecipeId: string;
  subrecipeCreated: boolean;
  costSheetsCreatedCount: number;
  costSheetsSkippedExistingCount: number;
  channelMappingsUpsertedCount: number;
  activeEmpanadaAvgCmvCents: number;
  activeEmpanadaAvgCmvBrl: number;
  configuredMenuItemsCount: number;
  totalMenuItemsCount: number;
}

/**
 * Executa no Supabase (escopado estritamente por `accountId`) a montagem idempotente
 * dos insumos padronizados, sub-receita base da massa e 27 fichas técnicas oficiais.
 */
export async function bootstrapLaEmpanadasCostStructure(
  db: SupabaseClient,
  params: {
    accountId: string;
    overwriteExisting?: boolean;
  }
): Promise<BootstrapCostStructureResult> {
  await ensureAccountFinancialSeeded(db, params.accountId);

  const [ingRes, subRes, menuRes, existingSheetsRes] = await Promise.all([
    db
      .from('financial_ingredients')
      .select('*')
      .eq('account_id', params.accountId)
      .is('archived_at', null),
    db
      .from('financial_subrecipes')
      .select('*')
      .eq('account_id', params.accountId)
      .is('archived_at', null),
    db
      .from('menu_items')
      .select(
        'id, sku, name, price, category, is_available, combo_flavors_count, archived_at'
      )
      .eq('account_id', params.accountId)
      .is('archived_at', null),
    db
      .from('menu_item_cost_sheets')
      .select('id, menu_item_id')
      .eq('account_id', params.accountId),
  ]);

  if (ingRes.error) throw ingRes.error;
  if (subRes.error) throw subRes.error;
  if (menuRes.error) throw menuRes.error;
  if (existingSheetsRes.error) throw existingSheetsRes.error;

  const activeIngredients = (ingRes.data ?? []) as Array<
    Record<string, unknown>
  >;

  // 1. Arquiva itens pessoais/avulsos do CSV histórico
  const idsToArchive: string[] = [];
  for (const row of activeIngredients) {
    const norm = normalizeTextKey(String(row.name ?? ''));
    if (OFF_MENU_PERSONAL_INGREDIENT_KEYS.has(norm)) {
      idsToArchive.push(String(row.id));
    }
  }

  if (idsToArchive.length > 0) {
    const archRes = await db
      .from('financial_ingredients')
      .update({ archived_at: new Date().toISOString() })
      .eq('account_id', params.accountId)
      .in('id', idsToArchive);
    if (archRes.error) throw archRes.error;
  }

  const remainingIngredients = activeIngredients.filter(
    (r) => !idsToArchive.includes(String(r.id))
  );

  // 2. Normaliza unidades (`un` -> `kg` / `l`) em insumos existentes vindos de "1 lote" no CSV
  const ruleByNorm = new Map(
    HERMES_INGREDIENT_UNIT_NORMALIZATIONS.map((r) => [r.normKey, r])
  );
  let normalizedIngredientsCount = 0;

  for (const row of remainingIngredients) {
    const norm = normalizeTextKey(String(row.name ?? ''));
    const rule = ruleByNorm.get(norm);
    if (!rule) continue;
    const currentUnit = String(row.purchase_unit ?? 'un') as MeasurementUnit;
    if (currentUnit !== 'un') continue;

    const prevQty = Math.max(0.01, Number(row.purchase_qty) || 1);
    const nextQty = rule.qtyMultiplierFromUn
      ? Math.round(prevQty * rule.qtyMultiplierFromUn * 10000) / 10000
      : (rule.fixedQty ?? prevQty);
    const nextYield = rule.yieldPct ?? (Number(row.yield_pct) || 100);
    const nextNotes = [
      typeof row.notes === 'string' ? row.notes.trim() : '',
      rule.noteSuffix,
    ]
      .filter(Boolean)
      .join(' | ')
      .slice(0, 500);

    const upd = await db
      .from('financial_ingredients')
      .update({
        purchase_unit: rule.targetUnit,
        purchase_qty: nextQty,
        yield_pct: nextYield,
        notes: nextNotes,
      })
      .eq('account_id', params.accountId)
      .eq('id', String(row.id));

    if (upd.error) throw upd.error;

    row.purchase_unit = rule.targetUnit;
    row.purchase_qty = nextQty;
    row.yield_pct = nextYield;
    normalizedIngredientsCount += 1;
  }

  // 3. Indexa insumos ativos por nome normalizado e cria os complementares que faltarem
  const ingIdByNorm = new Map<string, string>();
  for (const row of remainingIngredients) {
    ingIdByNorm.set(normalizeTextKey(String(row.name ?? '')), String(row.id));
  }

  const ingIdByTemplateKey = new Map<string, string>();
  let createdIngredientsCount = 0;

  for (const def of LA_EMPANADAS_REQUIRED_INGREDIENTS) {
    const candidates = [def.name, ...(def.aliases ?? [])].map((n) =>
      normalizeTextKey(n)
    );
    let foundId: string | undefined;
    for (const c of candidates) {
      const existing = ingIdByNorm.get(c);
      if (existing) {
        foundId = existing;
        break;
      }
    }

    if (!foundId) {
      const ins = await db
        .from('financial_ingredients')
        .insert({
          account_id: params.accountId,
          name: def.name,
          kind: def.kind,
          purchase_unit: def.purchase_unit,
          purchase_qty: def.purchase_qty,
          purchase_cost_cents: def.purchase_cost_cents,
          yield_pct: def.yield_pct,
          supplier: def.supplier,
          notes: def.notes,
        })
        .select('id')
        .single();

      if (ins.error) throw ins.error;
      foundId = String(ins.data.id);
      ingIdByNorm.set(normalizeTextKey(def.name), foundId);
      createdIngredientsCount += 1;
    }

    ingIdByTemplateKey.set(def.key, foundId);
  }

  // 4. Garante Sub-receita "Massa Base de Empanada"
  const existingSubs = (subRes.data ?? []) as Array<Record<string, unknown>>;
  const targetDoughNorm = normalizeTextKey(LA_EMPANADAS_DOUGH_SUBRECIPE.name);
  let doughSub = existingSubs.find(
    (s) => normalizeTextKey(String(s.name ?? '')) === targetDoughNorm
  );
  let subrecipeCreated = false;

  if (!doughSub) {
    const insSub = await db
      .from('financial_subrecipes')
      .insert({
        account_id: params.accountId,
        name: LA_EMPANADAS_DOUGH_SUBRECIPE.name,
        yield_qty: LA_EMPANADAS_DOUGH_SUBRECIPE.yield_qty,
        yield_unit: LA_EMPANADAS_DOUGH_SUBRECIPE.yield_unit,
        notes: LA_EMPANADAS_DOUGH_SUBRECIPE.notes,
      })
      .select('*')
      .single();

    if (insSub.error) throw insSub.error;
    doughSub = insSub.data as Record<string, unknown>;
    subrecipeCreated = true;

    const subItemsPayload = LA_EMPANADAS_DOUGH_SUBRECIPE.items
      .map((it) => {
        const ingredientId = ingIdByTemplateKey.get(it.ingredientKey);
        if (!ingredientId) return null;
        return {
          account_id: params.accountId,
          subrecipe_id: String(doughSub!.id),
          ingredient_id: ingredientId,
          quantity: it.quantity,
          usage_unit: it.usage_unit,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    if (subItemsPayload.length > 0) {
      const insItems = await db
        .from('financial_subrecipe_items')
        .insert(subItemsPayload);
      if (insItems.error) throw insItems.error;
    }
  }

  const doughSubId = String(doughSub.id);

  // 5. Monta as 27 Fichas Técnicas Oficiais + Mapeamento de SKUs Canônicos
  const menuRows = (menuRes.data ?? []) as Array<Record<string, unknown>>;
  const menuBySku = new Map<string, Record<string, unknown>>();
  const menuByNormName = new Map<string, Record<string, unknown>>();

  for (const m of menuRows) {
    if (typeof m.sku === 'string' && m.sku.trim()) {
      menuBySku.set(m.sku.trim(), m);
    }
    menuByNormName.set(normalizeTextKey(String(m.name ?? '')), m);
  }

  const existingSheetByMenuId = new Map<string, string>();
  for (const s of (existingSheetsRes.data ?? []) as Array<
    Record<string, unknown>
  >) {
    existingSheetByMenuId.set(String(s.menu_item_id), String(s.id));
  }

  let costSheetsCreatedCount = 0;
  let costSheetsSkippedExistingCount = 0;
  let channelMappingsUpsertedCount = 0;

  for (const tpl of LA_EMPANADAS_COST_TEMPLATES) {
    const matchedMenu =
      menuBySku.get(tpl.sku) ??
      menuByNormName.get(normalizeTextKey(tpl.fallbackName));
    if (!matchedMenu) continue;

    const menuItemId = String(matchedMenu.id);
    if (existingSheetByMenuId.has(menuItemId) && !params.overwriteExisting) {
      costSheetsSkippedExistingCount += 1;
      continue;
    }

    const upSheet = await db
      .from('menu_item_cost_sheets')
      .upsert(
        {
          account_id: params.accountId,
          menu_item_id: menuItemId,
          cost_mode: tpl.cost_mode,
          direct_cost_cents: 0,
          packaging_cost_cents: tpl.packaging_cost_cents,
          delivery_packaging_cents: tpl.delivery_packaging_cents,
          notes: tpl.notes,
        },
        { onConflict: 'account_id,menu_item_id' }
      )
      .select('id')
      .single();

    if (upSheet.error) throw upSheet.error;
    const sheetId = String(upSheet.data.id);

    const delItems = await db
      .from('menu_item_cost_items')
      .delete()
      .eq('account_id', params.accountId)
      .eq('cost_sheet_id', sheetId);
    if (delItems.error) throw delItems.error;

    const componentsPayload: Array<Record<string, unknown>> = [];
    for (const comp of tpl.components) {
      if (comp.type === 'subrecipe_dough') {
        componentsPayload.push({
          account_id: params.accountId,
          cost_sheet_id: sheetId,
          component_type: 'subrecipe',
          ingredient_id: null,
          subrecipe_id: doughSubId,
          child_menu_item_id: null,
          quantity: comp.quantity,
          usage_unit: comp.usage_unit,
        });
      } else if (comp.type === 'ingredient') {
        const ingId = ingIdByTemplateKey.get(comp.ingredientKey);
        if (!ingId) continue;
        componentsPayload.push({
          account_id: params.accountId,
          cost_sheet_id: sheetId,
          component_type: 'ingredient',
          ingredient_id: ingId,
          subrecipe_id: null,
          child_menu_item_id: null,
          quantity: comp.quantity,
          usage_unit: comp.usage_unit,
        });
      } else if (comp.type === 'child_sku') {
        const child = menuBySku.get(comp.childSku);
        if (!child) continue;
        componentsPayload.push({
          account_id: params.accountId,
          cost_sheet_id: sheetId,
          component_type: 'child_menu_item',
          ingredient_id: null,
          subrecipe_id: null,
          child_menu_item_id: String(child.id),
          quantity: comp.quantity,
          usage_unit: 'un',
        });
      }
    }

    if (componentsPayload.length > 0) {
      const insComp = await db
        .from('menu_item_cost_items')
        .insert(componentsPayload);
      if (insComp.error) throw insComp.error;
    }

    const skuVal =
      typeof matchedMenu.sku === 'string' && matchedMenu.sku.trim()
        ? matchedMenu.sku.trim()
        : tpl.sku;

    const mapUpsert = await db.from('menu_item_channel_mappings').upsert(
      [
        {
          account_id: params.accountId,
          menu_item_id: menuItemId,
          channel: 'CARDAPIO_PROPRIO',
          external_sku: skuVal,
          channel_price_cents: null,
          is_active: true,
        },
        {
          account_id: params.accountId,
          menu_item_id: menuItemId,
          channel: 'WHATSAPP',
          external_sku: skuVal,
          channel_price_cents: null,
          is_active: true,
        },
      ],
      { onConflict: 'account_id,menu_item_id,channel' }
    );
    if (!mapUpsert.error) {
      channelMappingsUpsertedCount += 2;
    }

    costSheetsCreatedCount += 1;
  }

  const catalog = await loadAccountComputedCatalog(db, params.accountId);
  const configuredCount = catalog.computedCosts.filter(
    (c) => c.isConfigured
  ).length;

  return {
    archivedPersonalIngredientsCount: idsToArchive.length,
    normalizedIngredientsCount,
    createdIngredientsCount,
    subrecipeId: doughSubId,
    subrecipeCreated,
    costSheetsCreatedCount,
    costSheetsSkippedExistingCount,
    channelMappingsUpsertedCount,
    activeEmpanadaAvgCmvCents: catalog.activeEmpanadaSimpleAvgCmvCents,
    activeEmpanadaAvgCmvBrl: fromCents(catalog.activeEmpanadaSimpleAvgCmvCents),
    configuredMenuItemsCount: configuredCount,
    totalMenuItemsCount: catalog.computedCosts.length,
  };
}

/** Utilitário para gerar resumo tabular dos 27 produtos a partir do preview puro. */
export function computeLaEmpanadasReferenceTable(
  menuItems: MenuItemForCosting[]
) {
  const preview = buildLaEmpanadasPreviewCatalog('preview-account', menuItems);
  return computeCatalogCosts({
    menuItems,
    costSheets: preview.costSheets,
    ingredients: preview.ingredients,
    subrecipes: preview.subrecipes,
  });
}
