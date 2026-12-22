// ============================================================
// Cost Sheet, Multi-Channel Margin & Markup Engine
// ============================================================

import {
  applyPercentageCents,
  areUnitsCompatible,
  DEFAULT_PAYMENT_FEE_RULES,
  getCanonicalUnit,
  safePercentage,
  toCanonicalQuantity,
  toCents,
} from './money';
import {
  ALL_SALES_CHANNELS,
  type CanonicalUnit,
  type ChannelConfigsMap,
  type ComputedCostComponentBreakdown,
  type ComputedMenuItemCost,
  type ComputedProductChannelMargin,
  type CostMode,
  type FinancialIngredient,
  type FinancialSettings,
  type FinancialSubrecipe,
  type MarkupSimulationResult,
  type MenuItemChannelMapping,
  type MenuItemCostSheet,
  type MenuItemForCosting,
  type SalesChannel,
} from './types';

export const DEFAULT_CHANNEL_CONFIGS: ChannelConfigsMap = {
  CARDAPIO_PROPRIO: {
    commission_pct: 0,
    payment_fee_pct: 3.49,
    tax_pct: 6.0,
    fixed_fee_cents: 0,
  },
  WHATSAPP: {
    commission_pct: 0,
    payment_fee_pct: 2.99,
    tax_pct: 6.0,
    fixed_fee_cents: 0,
  },
  IFOOD: {
    commission_pct: 12.0,
    payment_fee_pct: 3.2,
    tax_pct: 6.0,
    fixed_fee_cents: 0,
  },
  KEETA: {
    commission_pct: 10.0,
    payment_fee_pct: 3.2,
    tax_pct: 6.0,
    fixed_fee_cents: 0,
  },
  '99FOOD': {
    commission_pct: 12.0,
    payment_fee_pct: 3.2,
    tax_pct: 6.0,
    fixed_fee_cents: 0,
  },
};

export const DEFAULT_FINANCIAL_SETTINGS: Omit<FinancialSettings, 'account_id'> =
  {
    default_tax_pct: 6.0,
    default_delivery_rider_cost_cents: 800,
    target_cmv_pct: 30.0,
    min_healthy_markup: 2.5,
    target_profit_pct: 15.0,
    fixed_cost_allocation_pct: 25.0,
    default_payment_fee_pct: 3.49,
    payment_fee_rules: DEFAULT_PAYMENT_FEE_RULES,
    channel_configs: DEFAULT_CHANNEL_CONFIGS,
  };

export interface ResolvedSubrecipeCost {
  subrecipeId: string;
  name: string;
  batchTotalCostCents: number;
  canonicalUnit: CanonicalUnit;
  canonicalYieldQty: number;
  costPerCanonicalUnitCents: number;
  warnings: string[];
}

export function computeIngredientCostPerCanonicalUnitCents(
  ingredient: Pick<
    FinancialIngredient,
    'purchase_cost_cents' | 'purchase_qty' | 'purchase_unit' | 'yield_pct'
  >
): number {
  const canonicalQty = toCanonicalQuantity(
    ingredient.purchase_qty,
    ingredient.purchase_unit
  );
  const yieldRatio =
    Math.min(100, Math.max(0.01, Number(ingredient.yield_pct) || 100)) / 100;
  const usableCanonicalQty = canonicalQty * yieldRatio;
  if (usableCanonicalQty <= 0) return 0;
  return (
    Math.max(0, Number(ingredient.purchase_cost_cents) || 0) /
    usableCanonicalQty
  );
}

export function resolveAllSubrecipes(
  subrecipes: FinancialSubrecipe[],
  ingredientsById: Map<string, FinancialIngredient>
): Map<string, ResolvedSubrecipeCost> {
  const result = new Map<string, ResolvedSubrecipeCost>();

  for (const sub of subrecipes) {
    const warnings: string[] = [];
    let totalFloatCents = 0;

    for (const item of sub.items ?? []) {
      const ing = ingredientsById.get(item.ingredient_id);
      if (!ing) {
        warnings.push(
          `Insumo ${item.ingredient_id} não encontrado na sub-receita "${sub.name}".`
        );
        continue;
      }
      if (!areUnitsCompatible(ing.purchase_unit, item.usage_unit)) {
        warnings.push(
          `Unidade incompatível em "${sub.name}": "${ing.name}" (${ing.purchase_unit}) usado em ${item.usage_unit}.`
        );
        continue;
      }
      const usageCanonical = toCanonicalQuantity(item.quantity, item.usage_unit);
      const unitCost = computeIngredientCostPerCanonicalUnitCents(ing);
      totalFloatCents += usageCanonical * unitCost;
    }

    const canonicalYieldQty = toCanonicalQuantity(sub.yield_qty, sub.yield_unit);
    const canonicalUnit = getCanonicalUnit(sub.yield_unit);
    const costPerCanonicalUnitCents =
      canonicalYieldQty > 0 ? totalFloatCents / canonicalYieldQty : 0;

    result.set(sub.id, {
      subrecipeId: sub.id,
      name: sub.name,
      batchTotalCostCents: Math.round(totalFloatCents + Number.EPSILON),
      canonicalUnit,
      canonicalYieldQty,
      costPerCanonicalUnitCents,
      warnings,
    });
  }

  return result;
}

export function isEligibleActiveSingleEmpanada(
  item: MenuItemForCosting
): boolean {
  if (!item.is_available) return false;
  if ((item.combo_flavors_count ?? 0) > 0) return false;
  const cat = (item.category || '').trim();
  const name = (item.name || '').trim();
  if (/combo|bebida|vinho|refrigerante/i.test(cat)) return false;
  return /empanada/i.test(cat) || /empanada/i.test(name);
}

/** Calcula o Markup praticado (`Preço de Venda / CMV`), retornando null quando CMV <= 0. */
export function computeCurrentMarkup(
  priceCents: number,
  cmvCents: number
): number | null {
  if (!Number.isFinite(priceCents) || !Number.isFinite(cmvCents) || cmvCents <= 0) {
    return null;
  }
  return Math.round((priceCents / cmvCents + Number.EPSILON) * 100) / 100;
}

export function simulateMarkupPricing(params: {
  unitCmvCents: number;
  taxPct: number;
  paymentFeePct: number;
  commissionPct?: number;
  fixedCostAllocationPct: number;
  targetProfitPct: number;
}): MarkupSimulationResult {
  const unitCmvCents = Math.max(0, Math.round(params.unitCmvCents));
  const taxPct = Math.max(0, Number(params.taxPct) || 0);
  const paymentFeePct = Math.max(0, Number(params.paymentFeePct) || 0);
  const commissionPct = Math.max(0, Number(params.commissionPct) || 0);
  const fixedCostAllocationPct = Math.max(
    0,
    Number(params.fixedCostAllocationPct) || 0
  );
  const targetProfitPct = Math.max(0, Number(params.targetProfitPct) || 0);

  const directDeductionsPct = taxPct + paymentFeePct + commissionPct;
  const minimumFloorDivisor = 1 - directDeductionsPct / 100;
  const minimumFloorPriceCents =
    unitCmvCents > 0 && minimumFloorDivisor > 0.05
      ? Math.round(unitCmvCents / minimumFloorDivisor)
      : null;

  const totalDeductionsPct =
    Math.round(
      (directDeductionsPct +
        fixedCostAllocationPct +
        targetProfitPct +
        Number.EPSILON) *
        100
    ) / 100;

  if (totalDeductionsPct >= 95) {
    return {
      isViable: false,
      totalDeductionsPct,
      markupDivisor: null,
      markupMultiplier: null,
      suggestedPriceCents: null,
      minimumFloorPriceCents,
      warning:
        'A soma de comissão, impostos, taxas, rateio fixo e lucro desejado atinge ou supera 95%, tornando o Markup matematicamente inviável.',
    };
  }

  const divisor = 1 - totalDeductionsPct / 100;
  const multiplier = 1 / divisor;
  const suggestedPriceCents =
    unitCmvCents > 0 ? Math.round(unitCmvCents / divisor) : 0;

  return {
    isViable: true,
    totalDeductionsPct,
    markupDivisor: Math.round((divisor + Number.EPSILON) * 10000) / 10000,
    markupMultiplier: Math.round((multiplier + Number.EPSILON) * 1000) / 1000,
    suggestedPriceCents,
    minimumFloorPriceCents,
  };
}

export interface ComputeCatalogCostsInput {
  menuItems: MenuItemForCosting[];
  costSheets: MenuItemCostSheet[];
  ingredients: FinancialIngredient[];
  subrecipes: FinancialSubrecipe[];
  channelMappings?: MenuItemChannelMapping[];
  settings?: Partial<FinancialSettings> | null;
}

export interface ComputeCatalogCostsOutput {
  items: ComputedMenuItemCost[];
  byMenuItemId: Map<string, ComputedMenuItemCost>;
  subrecipes: Map<string, ResolvedSubrecipeCost>;
  activeEmpanadaSimpleAvgCmvCents: number;
  activeConfiguredEmpanadasCount: number;
}

export function computeCatalogCosts(
  input: ComputeCatalogCostsInput
): ComputeCatalogCostsOutput {
  const cfg: Omit<FinancialSettings, 'account_id'> = {
    ...DEFAULT_FINANCIAL_SETTINGS,
    ...(input.settings ?? {}),
    channel_configs: {
      ...DEFAULT_CHANNEL_CONFIGS,
      ...(input.settings?.channel_configs ?? {}),
    },
  };

  const ingredientsById = new Map(input.ingredients.map((i) => [i.id, i]));
  const resolvedSubrecipes = resolveAllSubrecipes(
    input.subrecipes,
    ingredientsById
  );
  const menuById = new Map(input.menuItems.map((m) => [m.id, m]));
  const sheetByMenuId = new Map(
    input.costSheets.map((s) => [s.menu_item_id, s])
  );

  const mappingsByMenuAndChannel = new Map<string, MenuItemChannelMapping>();
  for (const m of input.channelMappings ?? []) {
    mappingsByMenuAndChannel.set(`${m.menu_item_id}:${m.channel}`, m);
  }

  const unitBaseMemo = new Map<
    string,
    {
      baseComponentsCents: number;
      packagingCents: number;
      deliveryPackagingCents: number;
      components: ComputedCostComponentBreakdown[];
      warnings: string[];
      isConfigured: boolean;
    }
  >();
  const visiting = new Set<string>();

  function evaluateComponent(
    comp: NonNullable<MenuItemCostSheet['items']>[number],
    parentName: string
  ): { floatCents: number; breakdown: ComputedCostComponentBreakdown } {
    if (comp.component_type === 'ingredient' && comp.ingredient_id) {
      const ing = ingredientsById.get(comp.ingredient_id);
      if (!ing) {
        return {
          floatCents: 0,
          breakdown: {
            componentId: comp.id,
            componentType: 'ingredient',
            targetId: comp.ingredient_id,
            label: 'Insumo removido',
            quantity: comp.quantity,
            usageUnit: comp.usage_unit,
            costCents: 0,
            warning: `Insumo não encontrado em "${parentName}".`,
          },
        };
      }
      if (!areUnitsCompatible(ing.purchase_unit, comp.usage_unit)) {
        const warning = `Unidade incompatível em "${parentName}": "${ing.name}" (${ing.purchase_unit}) usado como ${comp.usage_unit}.`;
        return {
          floatCents: 0,
          breakdown: {
            componentId: comp.id,
            componentType: 'ingredient',
            targetId: ing.id,
            label: ing.name,
            quantity: comp.quantity,
            usageUnit: comp.usage_unit,
            costCents: 0,
            warning,
          },
        };
      }
      const canonicalQty = toCanonicalQuantity(comp.quantity, comp.usage_unit);
      const floatCents =
        canonicalQty * computeIngredientCostPerCanonicalUnitCents(ing);
      return {
        floatCents,
        breakdown: {
          componentId: comp.id,
          componentType: 'ingredient',
          targetId: ing.id,
          label: ing.name,
          quantity: comp.quantity,
          usageUnit: comp.usage_unit,
          costCents: Math.round(floatCents + Number.EPSILON),
        },
      };
    }

    if (comp.component_type === 'subrecipe' && comp.subrecipe_id) {
      const subRow = input.subrecipes.find((s) => s.id === comp.subrecipe_id);
      const resolved = resolvedSubrecipes.get(comp.subrecipe_id);
      if (!subRow || !resolved) {
        return {
          floatCents: 0,
          breakdown: {
            componentId: comp.id,
            componentType: 'subrecipe',
            targetId: comp.subrecipe_id,
            label: 'Sub-receita removida',
            quantity: comp.quantity,
            usageUnit: comp.usage_unit,
            costCents: 0,
            warning: `Sub-receita não encontrada em "${parentName}".`,
          },
        };
      }
      if (!areUnitsCompatible(subRow.yield_unit, comp.usage_unit)) {
        const warning = `Unidade incompatível em "${parentName}": sub-receita "${subRow.name}" rende em ${subRow.yield_unit}, usada em ${comp.usage_unit}.`;
        return {
          floatCents: 0,
          breakdown: {
            componentId: comp.id,
            componentType: 'subrecipe',
            targetId: subRow.id,
            label: subRow.name,
            quantity: comp.quantity,
            usageUnit: comp.usage_unit,
            costCents: 0,
            warning,
          },
        };
      }
      const canonicalQty = toCanonicalQuantity(comp.quantity, comp.usage_unit);
      const floatCents = canonicalQty * resolved.costPerCanonicalUnitCents;
      return {
        floatCents,
        breakdown: {
          componentId: comp.id,
          componentType: 'subrecipe',
          targetId: subRow.id,
          label: subRow.name,
          quantity: comp.quantity,
          usageUnit: comp.usage_unit,
          costCents: Math.round(floatCents + Number.EPSILON),
          ...(resolved.warnings[0] ? { warning: resolved.warnings[0] } : {}),
        },
      };
    }

    if (comp.component_type === 'child_menu_item' && comp.child_menu_item_id) {
      const child = menuById.get(comp.child_menu_item_id);
      if (!child) {
        return {
          floatCents: 0,
          breakdown: {
            componentId: comp.id,
            componentType: 'child_menu_item',
            targetId: comp.child_menu_item_id,
            label: 'Produto removido',
            quantity: comp.quantity,
            usageUnit: 'un',
            costCents: 0,
            warning: `Item filho não encontrado em "${parentName}".`,
          },
        };
      }
      const childResolved = resolveNonComboBase(child);
      const childUnitCmv =
        childResolved.baseComponentsCents + childResolved.packagingCents;
      const floatCents = Number(comp.quantity) * childUnitCmv;
      return {
        floatCents,
        breakdown: {
          componentId: comp.id,
          componentType: 'child_menu_item',
          targetId: child.id,
          label: child.name,
          quantity: comp.quantity,
          usageUnit: 'un',
          costCents: Math.round(floatCents + Number.EPSILON),
          ...(!childResolved.isConfigured
            ? {
                warning: `O item fixo "${child.name}" ainda não possui custo cadastrado.`,
              }
            : {}),
        },
      };
    }

    return {
      floatCents: 0,
      breakdown: {
        componentId: comp.id,
        componentType: comp.component_type,
        targetId: '',
        label: 'Componente inválido',
        quantity: comp.quantity,
        usageUnit: comp.usage_unit,
        costCents: 0,
        warning: 'Componente de ficha técnica incompleto.',
      },
    };
  }

  function resolveNonComboBase(menuItem: MenuItemForCosting) {
    const cached = unitBaseMemo.get(menuItem.id);
    if (cached) return cached;

    if (visiting.has(menuItem.id)) {
      return {
        baseComponentsCents: 0,
        packagingCents: 0,
        deliveryPackagingCents: 0,
        components: [],
        warnings: [
          `Referência circular detectada na ficha técnica de "${menuItem.name}".`,
        ],
        isConfigured: false,
      };
    }

    visiting.add(menuItem.id);
    const sheet = sheetByMenuId.get(menuItem.id);
    const warnings: string[] = [];
    const components: ComputedCostComponentBreakdown[] = [];

    if (!sheet) {
      visiting.delete(menuItem.id);
      const empty = {
        baseComponentsCents: 0,
        packagingCents: 0,
        deliveryPackagingCents: 0,
        components: [],
        warnings: ['Ficha técnica / custo ainda não cadastrado.'],
        isConfigured: false,
      };
      unitBaseMemo.set(menuItem.id, empty);
      return empty;
    }

    const packagingCents = Math.max(
      0,
      Math.round(sheet.packaging_cost_cents || 0)
    );
    const deliveryPackagingCents = Math.max(
      0,
      Math.round(sheet.delivery_packaging_cents || 0)
    );
    const manualFallbackCents = Math.max(
      0,
      Math.round(sheet.direct_cost_cents || 0)
    );

    if (sheet.cost_mode === 'direct_cost') {
      const isConfigured = manualFallbackCents > 0 || packagingCents > 0;
      if (!isConfigured) {
        warnings.push('Custo manual está zerado.');
      }
      const res = {
        baseComponentsCents: manualFallbackCents,
        packagingCents,
        deliveryPackagingCents,
        components,
        warnings,
        isConfigured,
      };
      visiting.delete(menuItem.id);
      unitBaseMemo.set(menuItem.id, res);
      return res;
    }

    // Ficha técnica com fallback automático para custo manual se ainda não tiver insumos!
    if (!sheet.items || sheet.items.length === 0) {
      if (manualFallbackCents > 0) {
        const res = {
          baseComponentsCents: manualFallbackCents,
          packagingCents,
          deliveryPackagingCents,
          components,
          warnings: [
            'Usando custo manual temporário enquanto a ficha técnica não possui insumos.',
          ],
          isConfigured: true,
        };
        visiting.delete(menuItem.id);
        unitBaseMemo.set(menuItem.id, res);
        return res;
      }
    }

    let floatSumCents = 0;
    for (const comp of sheet.items ?? []) {
      const evaluated = evaluateComponent(comp, menuItem.name);
      floatSumCents += evaluated.floatCents;
      components.push(evaluated.breakdown);
      if (evaluated.breakdown.warning) {
        warnings.push(evaluated.breakdown.warning);
      }
    }

    const baseComponentsCents = Math.round(floatSumCents + Number.EPSILON);
    const isConfigured =
      (sheet.items?.length ?? 0) > 0 &&
      (baseComponentsCents > 0 || packagingCents > 0);
    if (!isConfigured && warnings.length === 0) {
      warnings.push('Adicione insumos ou informe o custo manual de fallback.');
    }

    const res = {
      baseComponentsCents,
      packagingCents,
      deliveryPackagingCents,
      components,
      warnings,
      isConfigured,
    };
    visiting.delete(menuItem.id);
    unitBaseMemo.set(menuItem.id, res);
    return res;
  }

  for (const item of input.menuItems) {
    const sheet = sheetByMenuId.get(item.id);
    const effectiveMode: CostMode =
      sheet?.cost_mode ??
      ((item.combo_flavors_count ?? 0) > 0 ? 'combo' : 'technical_sheet');
    if (effectiveMode !== 'combo') {
      resolveNonComboBase(item);
    }
  }

  const eligibleEmpanadaCmvs: number[] = [];
  for (const item of input.menuItems) {
    if (!isEligibleActiveSingleEmpanada(item)) continue;
    const base = unitBaseMemo.get(item.id);
    if (base && base.isConfigured) {
      eligibleEmpanadaCmvs.push(base.baseComponentsCents + base.packagingCents);
    }
  }

  const activeConfiguredEmpanadasCount = eligibleEmpanadaCmvs.length;
  const activeEmpanadaSimpleAvgFloat =
    activeConfiguredEmpanadasCount > 0
      ? eligibleEmpanadaCmvs.reduce((acc, v) => acc + v, 0) /
        activeConfiguredEmpanadasCount
      : 0;
  const activeEmpanadaSimpleAvgCmvCents = Math.round(
    activeEmpanadaSimpleAvgFloat + Number.EPSILON
  );

  const items: ComputedMenuItemCost[] = [];
  const byMenuItemId = new Map<string, ComputedMenuItemCost>();

  for (const item of input.menuItems) {
    const sheet = sheetByMenuId.get(item.id);
    const comboFlavorsCount = Math.max(0, Number(item.combo_flavors_count) || 0);
    const costMode: CostMode =
      sheet?.cost_mode ?? (comboFlavorsCount > 0 ? 'combo' : 'technical_sheet');
    const priceCents = toCents(item.price);

    let baseComponentsCents = 0;
    let comboFlavorsAverageCents = 0;
    let packagingCents = 0;
    let deliveryPackagingCents = 0;
    let components: ComputedCostComponentBreakdown[] = [];
    let warnings: string[] = [];
    let isConfigured = false;

    if (costMode === 'combo') {
      packagingCents = Math.max(
        0,
        Math.round(sheet?.packaging_cost_cents || 0)
      );
      deliveryPackagingCents = Math.max(
        0,
        Math.round(sheet?.delivery_packaging_cents || 0)
      );

      let fixedFloatCents = 0;
      for (const comp of sheet?.items ?? []) {
        const evaluated = evaluateComponent(comp, item.name);
        fixedFloatCents += evaluated.floatCents;
        components.push(evaluated.breakdown);
        if (evaluated.breakdown.warning) {
          warnings.push(evaluated.breakdown.warning);
        }
      }
      baseComponentsCents = Math.round(fixedFloatCents + Number.EPSILON);

      if (comboFlavorsCount > 0) {
        comboFlavorsAverageCents = Math.round(
          comboFlavorsCount * activeEmpanadaSimpleAvgFloat + Number.EPSILON
        );
        if (activeConfiguredEmpanadasCount === 0) {
          warnings.push(
            'Cadastre o custo de pelo menos 1 empanada unitária ativa para calcular a média simples do combo.'
          );
        }
      }

      isConfigured =
        (comboFlavorsCount > 0 && activeConfiguredEmpanadasCount > 0) ||
        baseComponentsCents > 0 ||
        packagingCents > 0;
    } else {
      const resolved = resolveNonComboBase(item);
      baseComponentsCents = resolved.baseComponentsCents;
      packagingCents = resolved.packagingCents;
      deliveryPackagingCents = resolved.deliveryPackagingCents;
      components = resolved.components;
      warnings = [...resolved.warnings];
      isConfigured = resolved.isConfigured;
    }

    const unitCmvCents =
      baseComponentsCents + comboFlavorsAverageCents + packagingCents;
    const unitCmvDeliveryCents = unitCmvCents + deliveryPackagingCents;

    const cmvPct = safePercentage(unitCmvCents, priceCents);
    const cmvDeliveryPct = safePercentage(unitCmvDeliveryCents, priceCents);
    const currentMarkup = computeCurrentMarkup(priceCents, unitCmvCents);
    const isBelowMinMarkup =
      isConfigured &&
      currentMarkup !== null &&
      currentMarkup < cfg.min_healthy_markup;

    const unitTaxCents = applyPercentageCents(priceCents, cfg.default_tax_pct);
    const unitPaymentFeeCents = applyPercentageCents(
      priceCents,
      cfg.default_payment_fee_pct
    );

    const unitContributionMarginCents =
      priceCents - unitCmvCents - unitTaxCents - unitPaymentFeeCents;
    const unitContributionMarginPct =
      priceCents > 0
        ? Math.round(
            ((unitContributionMarginCents / priceCents) * 100 +
              Number.EPSILON) *
              100
          ) / 100
        : 0;

    const unitDeliveryContributionMarginCents =
      priceCents - unitCmvDeliveryCents - unitTaxCents - unitPaymentFeeCents;

    const targetProfitPct =
      sheet?.target_profit_pct !== null &&
      sheet?.target_profit_pct !== undefined
        ? Number(sheet.target_profit_pct)
        : cfg.target_profit_pct;

    const markup = simulateMarkupPricing({
      unitCmvCents,
      taxPct: cfg.default_tax_pct,
      paymentFeePct: cfg.default_payment_fee_pct,
      fixedCostAllocationPct: cfg.fixed_cost_allocation_pct,
      targetProfitPct,
    });

    // Calcula Simulador / Rentabilidade por Canal (Cardápio Próprio, WhatsApp, iFood, Keeta, 99Food)
    const byChannel = {} as Record<SalesChannel, ComputedProductChannelMargin>;
    let hasAnyChannelNegativeMargin = false;

    for (const ch of ALL_SALES_CHANNELS) {
      const chCfg = cfg.channel_configs[ch] ?? DEFAULT_CHANNEL_CONFIGS[ch];
      const mapping = mappingsByMenuAndChannel.get(`${item.id}:${ch}`);
      const isCustomPrice =
        mapping?.channel_price_cents !== null &&
        mapping?.channel_price_cents !== undefined &&
        mapping.channel_price_cents > 0;
      const chPriceCents = isCustomPrice
        ? mapping!.channel_price_cents!
        : priceCents;

      const chCmvCents =
        ch === 'IFOOD' || ch === 'KEETA' || ch === '99FOOD'
          ? unitCmvDeliveryCents
          : unitCmvCents;

      const chCmvPct = safePercentage(chCmvCents, chPriceCents);
      const chMarkup = computeCurrentMarkup(chPriceCents, chCmvCents);
      const commissionCents = applyPercentageCents(
        chPriceCents,
        chCfg.commission_pct
      );
      const paymentFeeCents = applyPercentageCents(
        chPriceCents,
        chCfg.payment_fee_pct
      );
      const taxCents = applyPercentageCents(chPriceCents, chCfg.tax_pct);
      const fixedFeeCents = Math.max(0, Math.round(chCfg.fixed_fee_cents || 0));

      const mcCents =
        chPriceCents -
        chCmvCents -
        commissionCents -
        paymentFeeCents -
        taxCents -
        fixedFeeCents;
      const mcPct =
        chPriceCents > 0
          ? Math.round(
              ((mcCents / chPriceCents) * 100 + Number.EPSILON) * 100
            ) / 100
          : 0;

      const isNeg = isConfigured && mcCents < 0;
      if (isNeg) hasAnyChannelNegativeMargin = true;

      const chSuggested = simulateMarkupPricing({
        unitCmvCents: chCmvCents + fixedFeeCents,
        commissionPct: chCfg.commission_pct,
        paymentFeePct: chCfg.payment_fee_pct,
        taxPct: chCfg.tax_pct,
        fixedCostAllocationPct: cfg.fixed_cost_allocation_pct,
        targetProfitPct,
      });

      byChannel[ch] = {
        channel: ch,
        externalSku:
          mapping?.external_sku ??
          (ch === 'CARDAPIO_PROPRIO' || ch === 'WHATSAPP'
            ? (item.sku ?? null)
            : null),
        priceCents: chPriceCents,
        isCustomChannelPrice: isCustomPrice,
        cmvCents: chCmvCents,
        cmvPct: chCmvPct,
        markup: chMarkup,
        commissionCents,
        paymentFeeCents,
        taxCents,
        fixedFeeCents,
        contributionMarginCents: mcCents,
        contributionMarginPct: mcPct,
        isNegativeMargin: isNeg,
        isBelowMinMarkup:
          isConfigured &&
          chMarkup !== null &&
          chMarkup < cfg.min_healthy_markup,
        suggestedPriceCents: chSuggested.suggestedPriceCents,
      };
    }

    const computed: ComputedMenuItemCost = {
      menuItemId: item.id,
      sku: item.sku ?? null,
      name: item.name,
      category: item.category,
      isAvailable: item.is_available,
      comboFlavorsCount,
      priceCents,
      costMode,
      isConfigured,
      baseComponentsCents,
      comboFlavorsAverageCents,
      packagingCents,
      deliveryPackagingCents,
      unitCmvCents,
      unitCmvDeliveryCents,
      cmvPct,
      cmvDeliveryPct,
      currentMarkup,
      isBelowMinMarkup,
      hasAnyChannelNegativeMargin,
      unitTaxCents,
      unitPaymentFeeCents,
      unitContributionMarginCents,
      unitContributionMarginPct,
      unitDeliveryContributionMarginCents,
      byChannel,
      markup,
      components,
      warnings,
    };

    items.push(computed);
    byMenuItemId.set(item.id, computed);
  }

  return {
    items,
    byMenuItemId,
    subrecipes: resolvedSubrecipes,
    activeEmpanadaSimpleAvgCmvCents,
    activeConfiguredEmpanadasCount,
  };
}
