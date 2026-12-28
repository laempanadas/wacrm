import { describe, expect, it } from 'vitest';
import { computeCatalogCosts } from './cost-engine';
import {
  buildLaEmpanadasPreviewCatalog,
  LA_EMPANADAS_COST_TEMPLATES,
  OFF_MENU_PERSONAL_INGREDIENT_KEYS,
} from './la-empanadas-cost-bootstrap';
import type { MenuItemForCosting } from './types';

const OFFICIAL_27_MENU_ITEMS: MenuItemForCosting[] = [
  { id: 'm1', sku: 'emp_romeu', name: 'Empanada Romeu e Julieta', price: 14.5, category: 'Empanadas Doces', is_available: true, combo_flavors_count: 0 },
  { id: 'm2', sku: 'emp_queijo_tomate', name: 'Empanada de Queijo, Tomate, Manjericão e Orégano', price: 14.0, category: 'Empanadas Salgadas', is_available: true, combo_flavors_count: 0 },
  { id: 'm3', sku: 'emp_queijo_cebola', name: 'Empanada de Queijo com Cebola Caramelizada', price: 14.0, category: 'Empanadas Salgadas', is_available: true, combo_flavors_count: 0 },
  { id: 'm4', sku: 'emp_palmito', name: 'Empanada de Palmito', price: 14.0, category: 'Empanadas Salgadas', is_available: true, combo_flavors_count: 0 },
  { id: 'm5', sku: 'emp_carne', name: 'Empanada de Carne com Ovos', price: 14.0, category: 'Empanadas Salgadas', is_available: true, combo_flavors_count: 0 },
  { id: 'm6', sku: 'emp_ Frango com Espinafre e Cheddar', name: 'Empanada de Frango com Espinafre e Cheddar', price: 14.0, category: 'Empanadas Salgadas', is_available: true, combo_flavors_count: 0 },
  { id: 'm7', sku: 'emp_Espinafre com Ricota e Tomate Seco', name: 'Empanada de Espinafre com Ricota e Tomate Seco', price: 14.0, category: 'Empanadas Salgadas', is_available: true, combo_flavors_count: 0 },
  { id: 'm8', sku: 'emp_Escarola com Queijo', name: 'Empanada de Escarola com Queijo', price: 14.0, category: 'Empanadas Salgadas', is_available: true, combo_flavors_count: 0 },
  { id: 'm9', sku: 'emp_Bacon Cheeseburger', name: 'Empanada Bacon Cheeseburger', price: 14.0, category: 'Empanadas Salgadas', is_available: true, combo_flavors_count: 0 },
  { id: 'm10', sku: 'emp_hamburguer', name: 'Empanada Hamburguer', price: 14.0, category: 'Empanadas Salgadas', is_available: true, combo_flavors_count: 0 },
  { id: 'm11', sku: 'empcalabresa', name: 'Empanada de Calabresa com Cream Cheese', price: 14.0, category: 'Empanadas Salgadas', is_available: true, combo_flavors_count: 0 },
  { id: 'm12', sku: 'empchocolate', name: 'Empanada de Chocolate ao Leite com Morango', price: 16.9, category: 'Empanadas Doces', is_available: false, combo_flavors_count: 0 },
  { id: 'm13', sku: 'emp_Atum', name: 'Empanada de Atum com Queijo', price: 14.0, category: 'Empanadas Salgadas', is_available: true, combo_flavors_count: 0 },
  { id: 'm14', sku: 'combo_coca', name: 'Combo Coca-Cola', price: 62.9, category: 'Combos', is_available: true, combo_flavors_count: 4 },
  { id: 'm15', sku: 'combo_familia', name: 'Combo Família (8 Empanadas Assadas)', price: 102.0, category: 'Combos', is_available: true, combo_flavors_count: 8 },
  { id: 'm16', sku: 'combo_quatro', name: 'Combo 4 Empanadas', price: 52.9, category: 'Combos', is_available: true, combo_flavors_count: 4 },
  { id: 'm17', sku: 'combo_quatro_ovomaltine', name: 'Combo 4 Empanadas + Tortinha de Ovomaltine', price: 69.0, category: 'Combos', is_available: false, combo_flavors_count: 4 },
  { id: 'm18', sku: 'combo_quatro_cheesecake', name: 'Combo 4 Empanadas + Cheesecake de Frutas Vermelhas', price: 69.0, category: 'Combos', is_available: false, combo_flavors_count: 4 },
  { id: 'm19', sku: 'beb_coca_original_350', name: 'Coca-Cola Original 350ml', price: 8.5, category: 'Bebidas', is_available: true, combo_flavors_count: 0 },
  { id: 'm20', sku: 'beb_coca_zero_350', name: 'Coca-Cola sem Açúcar 350ml', price: 8.5, category: 'Bebidas', is_available: true, combo_flavors_count: 0 },
  { id: 'm21', sku: 'beb_coca_600', name: 'Coca-Cola Original 600ml', price: 15.0, category: 'Bebidas', is_available: true, combo_flavors_count: 0 },
  { id: 'm22', sku: 'beb_coca_zero_600', name: 'Coca-Cola Zero 600ml', price: 15.0, category: 'Bebidas', is_available: true, combo_flavors_count: 0 },
  { id: 'm23', sku: 'beb_coca_2l', name: 'Coca-Cola 2L', price: 25.0, category: 'Bebidas', is_available: true, combo_flavors_count: 0 },
  { id: 'm24', sku: 'beb_coca_zero_2l', name: 'Coca-Cola zero 2L', price: 25.0, category: 'Bebidas', is_available: true, combo_flavors_count: 0 },
  { id: 'm25', sku: 'vin_la_plata', name: 'Vinho La Plata Branco Argentino 750ml', price: 55.9, category: 'Vinhos', is_available: true, combo_flavors_count: 0 },
  { id: 'm26', sku: 'vin_san_telmo', name: 'Vinho Tinto Argentino San Telmo Malbec 750ml', price: 79.9, category: 'Vinhos', is_available: false, combo_flavors_count: 0 },
  { id: 'm27', sku: 'vin_cavic', name: 'Vinho Tinto Seco Argentino Cavic 750ml', price: 40.0, category: 'Vinhos', is_available: false, combo_flavors_count: 0 },
];

describe('La Empanadas — Estrutura Completa das 27 Fichas Técnicas', () => {
  it('cobre 100% dos 27 SKUs oficiais sem avisos de unidade incompatível e com CMV > 0', () => {
    expect(LA_EMPANADAS_COST_TEMPLATES).toHaveLength(27);

    const preview = buildLaEmpanadasPreviewCatalog(
      'acc-test',
      OFFICIAL_27_MENU_ITEMS
    );
    const computed = computeCatalogCosts({
      menuItems: OFFICIAL_27_MENU_ITEMS,
      costSheets: preview.costSheets,
      ingredients: preview.ingredients,
      subrecipes: preview.subrecipes,
    });

    expect(computed.items).toHaveLength(27);
    expect(computed.activeConfiguredEmpanadasCount).toBe(12);
    expect(computed.activeEmpanadaSimpleAvgCmvCents).toBeGreaterThan(200);
    expect(computed.activeEmpanadaSimpleAvgCmvCents).toBeLessThan(550);

    for (const item of computed.items) {
      expect(item.isConfigured, `Item sem ficha: ${item.name}`).toBe(true);
      expect(item.unitCmvCents, `CMV zerado em: ${item.name}`).toBeGreaterThan(
        0
      );
      expect(
        item.warnings,
        `Avisos inesperados em ${item.name}: ${item.warnings.join('; ')}`
      ).toEqual([]);
    }

    // Combo Coca-Cola deve somar 4x média das empanadas + Coca 600ml + caixa
    const comboCoca = computed.items.find((i) => i.sku === 'combo_coca');
    const coca600 = computed.items.find((i) => i.sku === 'beb_coca_600');
    expect(comboCoca).toBeDefined();
    expect(coca600).toBeDefined();
    expect(comboCoca!.comboFlavorsAverageCents).toBeGreaterThan(
      computed.activeEmpanadaSimpleAvgCmvCents * 3
    );
    expect(comboCoca!.unitCmvCents).toBeGreaterThan(
      comboCoca!.comboFlavorsAverageCents + coca600!.unitCmvCents
    );
  });

  it('identifica itens avulsos de mercado fora de ficha técnica para arquivamento seguro', () => {
    expect(OFF_MENU_PERSONAL_INGREDIENT_KEYS.has('monster')).toBe(true);
    expect(OFF_MENU_PERSONAL_INGREDIENT_KEYS.has('carvao')).toBe(true);
    expect(OFF_MENU_PERSONAL_INGREDIENT_KEYS.has('cerveja amstel 269ml')).toBe(
      true
    );
    expect(OFF_MENU_PERSONAL_INGREDIENT_KEYS.has('mussarela')).toBe(false);
  });
});
