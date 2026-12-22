// ============================================================
// Menu Engineering Matrix (Kasavana & Smith) & Ingredient Impact Simulator
// ============================================================

import { computeCatalogCosts, type ComputeCatalogCostsInput } from './cost-engine';
import { safePercentage } from './money';
import type {
  ComputedMenuItemCost,
  ItemSalesAggregate,
  MenuEngineeringMatrixItem,
  MenuEngineeringQuadrant,
  MenuEngineeringReport,
} from './types';

function normalizeKey(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function buildRecommendation(
  quadrant: MenuEngineeringQuadrant,
  item: { name: string; cmvPct: number; isConfigured: boolean }
): string {
  if (!item.isConfigured) {
    return 'Cadastre a ficha técnica/custo deste item para destravar a classificação precisa de margem.';
  }
  switch (quadrant) {
    case 'star':
      return 'Estrela: alta venda e alta margem em R$. Mantenha rigor padrão na receita e destaque no topo do cardápio.';
    case 'plowhorse':
      return 'Cavalo de Batalha: campeão de giro com margem unitária abaixo da média. Audite porcionamento/perdas ou combine em combos com bebidas.';
    case 'puzzle':
      return 'Quebra-Cabeça: excelente margem em R$, mas pouco pedido. Impulsione em campanhas de WhatsApp (/broadcasts) e destaque foto/descrição.';
    case 'dog':
      return 'Cão (Abacaxi): baixo giro e margem unitária baixa. Avalie reformular receita/precificação ou simplificar o cardápio.';
  }
}

export function buildMenuEngineeringReport(params: {
  computedCosts: ComputedMenuItemCost[];
  sales: ItemSalesAggregate[];
  activeEmpanadaAvgCmvCents?: number;
}): MenuEngineeringReport {
  const { computedCosts, sales } = params;

  const byId = new Map<string, ComputedMenuItemCost>();
  const bySku = new Map<string, ComputedMenuItemCost>();
  const byName = new Map<string, ComputedMenuItemCost>();

  for (const item of computedCosts) {
    byId.set(item.menuItemId, item);
    if (item.sku) bySku.set(normalizeKey(item.sku), item);
    byName.set(normalizeKey(item.name), item);
  }

  const unitsByMenuId = new Map<string, { units: number; revenueCents: number }>();

  for (const row of sales) {
    if (!row || row.unitsSold <= 0) continue;
    const matched =
      (row.menuItemId ? byId.get(row.menuItemId) : undefined) ??
      (row.sku ? bySku.get(normalizeKey(row.sku)) : undefined) ??
      byName.get(normalizeKey(row.name));

    if (!matched) continue;
    const prev = unitsByMenuId.get(matched.menuItemId) ?? {
      units: 0,
      revenueCents: 0,
    };
    unitsByMenuId.set(matched.menuItemId, {
      units: prev.units + Math.round(row.unitsSold),
      revenueCents: prev.revenueCents + Math.round(row.grossRevenueCents),
    });
  }

  const totalUnitsSold = Array.from(unitsByMenuId.values()).reduce(
    (sum, v) => sum + v.units,
    0
  );

  const itemsCount = computedCosts.length;
  const popularityThresholdPct =
    itemsCount > 0
      ? Math.round(((100 / itemsCount) * 0.7 + Number.EPSILON) * 100) / 100
      : 0;

  let totalRevenueCents = 0;
  let totalCmvCents = 0;
  let totalContributionMarginCents = 0;

  for (const item of computedCosts) {
    const sold = unitsByMenuId.get(item.menuItemId);
    const units = sold?.units ?? 0;
    if (units <= 0) continue;
    const rev = sold?.revenueCents ?? units * item.priceCents;
    const cmv = units * item.unitCmvCents;
    const mc = units * item.unitContributionMarginCents;
    totalRevenueCents += rev;
    totalCmvCents += cmv;
    totalContributionMarginCents += mc;
  }

  const marginThresholdCents =
    totalUnitsSold > 0
      ? Math.round(totalContributionMarginCents / totalUnitsSold)
      : itemsCount > 0
        ? Math.round(
            computedCosts.reduce(
              (acc, i) => acc + i.unitContributionMarginCents,
              0
            ) / itemsCount
          )
        : 0;

  const counts: Record<MenuEngineeringQuadrant, number> = {
    star: 0,
    plowhorse: 0,
    puzzle: 0,
    dog: 0,
  };

  const matrixItems: MenuEngineeringMatrixItem[] = computedCosts.map((item) => {
    const sold = unitsByMenuId.get(item.menuItemId);
    const unitsSold = sold?.units ?? 0;
    const salesMixPct = safePercentage(unitsSold, totalUnitsSold);
    const itemRevenueCents = sold?.revenueCents ?? unitsSold * item.priceCents;
    const itemCmvCents = unitsSold * item.unitCmvCents;
    const itemMcCents = unitsSold * item.unitContributionMarginCents;

    const isHighPopularity =
      totalUnitsSold > 0 && salesMixPct >= popularityThresholdPct;
    const isHighMargin =
      item.unitContributionMarginCents >= marginThresholdCents;

    let quadrant: MenuEngineeringQuadrant;
    if (isHighPopularity && isHighMargin) {
      quadrant = 'star';
    } else if (isHighPopularity && !isHighMargin) {
      quadrant = 'plowhorse';
    } else if (!isHighPopularity && isHighMargin) {
      quadrant = 'puzzle';
    } else {
      quadrant = 'dog';
    }

    counts[quadrant] += 1;

    return {
      menuItemId: item.menuItemId,
      sku: item.sku,
      name: item.name,
      category: item.category,
      priceCents: item.priceCents,
      unitCmvCents: item.unitCmvCents,
      cmvPct: item.cmvPct,
      currentMarkup: item.currentMarkup,
      unitContributionMarginCents: item.unitContributionMarginCents,
      unitsSold,
      salesMixPct,
      totalRevenueCents: itemRevenueCents,
      totalCmvCents: itemCmvCents,
      totalContributionMarginCents: itemMcCents,
      quadrant,
      recommendation: buildRecommendation(quadrant, item),
      isConfigured: item.isConfigured,
    };
  });

  matrixItems.sort((a, b) => {
    if (b.totalContributionMarginCents !== a.totalContributionMarginCents) {
      return b.totalContributionMarginCents - a.totalContributionMarginCents;
    }
    return b.unitsSold - a.unitsSold;
  });

  return {
    totalUnitsSold,
    totalRevenueCents,
    totalCmvCents,
    totalContributionMarginCents,
    popularityThresholdPct,
    marginThresholdCents,
    activeEmpanadaAvgCmvCents: params.activeEmpanadaAvgCmvCents ?? 0,
    counts,
    items: matrixItems,
  };
}

export interface IngredientImpactItem {
  menuItemId: string;
  name: string;
  previousCmvCents: number;
  newCmvCents: number;
  deltaCmvCents: number;
  previousMarginPct: number;
  newMarginPct: number;
}

export function simulateIngredientPriceImpact(
  catalogInput: ComputeCatalogCostsInput,
  ingredientId: string,
  newPurchaseCostCents: number
): IngredientImpactItem[] {
  const before = computeCatalogCosts(catalogInput);
  const updatedIngredients = catalogInput.ingredients.map((ing) =>
    ing.id === ingredientId
      ? {
          ...ing,
          purchase_cost_cents: Math.max(0, Math.round(newPurchaseCostCents)),
        }
      : ing
  );
  const after = computeCatalogCosts({
    ...catalogInput,
    ingredients: updatedIngredients,
  });

  const impacted: IngredientImpactItem[] = [];
  for (const afterItem of after.items) {
    const beforeItem = before.byMenuItemId.get(afterItem.menuItemId);
    if (!beforeItem) continue;
    const delta = afterItem.unitCmvCents - beforeItem.unitCmvCents;
    if (delta !== 0) {
      impacted.push({
        menuItemId: afterItem.menuItemId,
        name: afterItem.name,
        previousCmvCents: beforeItem.unitCmvCents,
        newCmvCents: afterItem.unitCmvCents,
        deltaCmvCents: delta,
        previousMarginPct: beforeItem.unitContributionMarginPct,
        newMarginPct: afterItem.unitContributionMarginPct,
      });
    }
  }

  return impacted.sort(
    (a, b) => Math.abs(b.deltaCmvCents) - Math.abs(a.deltaCmvCents)
  );
}
