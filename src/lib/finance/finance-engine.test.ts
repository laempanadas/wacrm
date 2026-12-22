import { describe, expect, it } from 'vitest';
import {
  computeCatalogCosts,
  computeCurrentMarkup,
  computeIngredientCostPerCanonicalUnitCents,
  DEFAULT_CHANNEL_CONFIGS,
  simulateMarkupPricing,
} from './cost-engine';
import { DREService } from './dre-engine';
import {
  buildMenuEngineeringReport,
  simulateIngredientPriceImpact,
} from './menu-engineering';
import { applyPercentageCents, toCanonicalQuantity, toCents } from './money';
import { buildOrderFinancialSnapshot } from './order-snapshot';
import {
  decryptChannelSecret,
  encryptChannelSecret,
  IfoodFinancialConnector,
  resolveIfoodOrderCmvFromCatalog,
  splitDateRangeIntoIfoodWindows,
  validateIfood33DayWindow,
} from '@/lib/integrations/channels/ifood-financial-connector';
import {
  buildLedgerEventsFromManualClosing,
  parseChannelFinancialCsv,
} from '@/lib/integrations/channels/manual-csv-importer';
import type {
  FinancialCategory,
  FinancialEntry,
  FinancialIngredient,
  FinancialSubrecipe,
  MenuItemChannelMapping,
  MenuItemCostSheet,
  MenuItemForCosting,
} from './types';

const ACC = '00000000-0000-0000-0000-000000000001';

describe('Multi-Channel Finance, CMV/Markup, DREService & iFood Financial v3.0 Engine', () => {
  it('computes CMV, Markup (Price / CMV), Combos and Multi-Channel Contribution Margins with external_sku', () => {
    expect(toCents(14.5)).toBe(1450);
    expect(applyPercentageCents(2800, 6)).toBe(168);
    expect(toCanonicalQuantity(2.5, 'kg')).toBe(2500);
    expect(computeCurrentMarkup(1400, 350)).toBe(4);

    const ingredients: FinancialIngredient[] = [
      {
        id: 'ing-farinha',
        account_id: ACC,
        name: 'Farinha Trigo',
        kind: 'ingredient',
        purchase_unit: 'kg',
        purchase_qty: 25,
        purchase_cost_cents: 12500, // 0.5c/g
        yield_pct: 100,
      },
      {
        id: 'ing-carne',
        account_id: ACC,
        name: 'Acém Bovino',
        kind: 'ingredient',
        purchase_unit: 'kg',
        purchase_qty: 1,
        purchase_cost_cents: 3400, // 85% aproveitamento -> 4.0c/g
        yield_pct: 85,
      },
      {
        id: 'ing-queijo',
        account_id: ACC,
        name: 'Queijo Mussarela',
        kind: 'ingredient',
        purchase_unit: 'kg',
        purchase_qty: 1,
        purchase_cost_cents: 4000, // 4.0c/g
        yield_pct: 100,
      },
    ];

    expect(
      computeIngredientCostPerCanonicalUnitCents(ingredients[1])
    ).toBeCloseTo(4.0, 5);

    const subrecipes: FinancialSubrecipe[] = [
      {
        id: 'sub-massa',
        account_id: ACC,
        name: 'Disco de Massa (50 un)',
        yield_qty: 50,
        yield_unit: 'un',
        items: [
          {
            id: 'si-1',
            subrecipe_id: 'sub-massa',
            ingredient_id: 'ing-farinha',
            quantity: 3, // 3kg -> 1500c -> 30c/disco
            usage_unit: 'kg',
          },
        ],
      },
    ];

    const menuItems: MenuItemForCosting[] = [
      {
        id: 'mi-carne',
        sku: 'emp_carne',
        name: 'Empanada de Carne com Ovos',
        price: 14.0,
        category: 'Empanadas Salgadas',
        is_available: true,
        combo_flavors_count: 0,
      },
      {
        id: 'mi-queijo',
        sku: 'emp_queijo_tomate',
        name: 'Empanada de Queijo',
        price: 14.0,
        category: 'Empanadas Salgadas',
        is_available: true,
        combo_flavors_count: 0,
      },
      {
        id: 'mi-coca',
        sku: 'beb_coca_600',
        name: 'Coca-Cola 600ml',
        price: 15.0,
        category: 'Bebidas',
        is_available: true,
        combo_flavors_count: 0,
      },
      {
        id: 'mi-combo',
        sku: 'combo_coca',
        name: 'Combo Coca-Cola',
        price: 62.9,
        category: 'Combos',
        is_available: true,
        combo_flavors_count: 4,
      },
    ];

    const costSheets: MenuItemCostSheet[] = [
      {
        id: 'cs-carne',
        account_id: ACC,
        menu_item_id: 'mi-carne',
        cost_mode: 'technical_sheet',
        direct_cost_cents: 0,
        packaging_cost_cents: 30,
        delivery_packaging_cents: 20,
        items: [
          {
            id: 'ci-1',
            cost_sheet_id: 'cs-carne',
            component_type: 'subrecipe',
            subrecipe_id: 'sub-massa',
            quantity: 1,
            usage_unit: 'un',
          },
          {
            id: 'ci-2',
            cost_sheet_id: 'cs-carne',
            component_type: 'ingredient',
            ingredient_id: 'ing-carne',
            quantity: 80,
            usage_unit: 'g',
          },
        ], // 30 + 320 + 30 = 380c
      },
      {
        id: 'cs-queijo',
        account_id: ACC,
        menu_item_id: 'mi-queijo',
        cost_mode: 'technical_sheet',
        direct_cost_cents: 0,
        packaging_cost_cents: 30,
        delivery_packaging_cents: 20,
        items: [
          {
            id: 'ci-3',
            cost_sheet_id: 'cs-queijo',
            component_type: 'subrecipe',
            subrecipe_id: 'sub-massa',
            quantity: 1,
            usage_unit: 'un',
          },
          {
            id: 'ci-4',
            cost_sheet_id: 'cs-queijo',
            component_type: 'ingredient',
            ingredient_id: 'ing-queijo',
            quantity: 90,
            usage_unit: 'g',
          },
        ], // 30 + 360 + 30 = 420c
      },
      {
        // Testa fallback automático para custo manual quando technical_sheet ainda não tem itens
        id: 'cs-coca',
        account_id: ACC,
        menu_item_id: 'mi-coca',
        cost_mode: 'technical_sheet',
        direct_cost_cents: 550,
        packaging_cost_cents: 0,
        delivery_packaging_cents: 0,
        items: [],
      },
      {
        id: 'cs-combo',
        account_id: ACC,
        menu_item_id: 'mi-combo',
        cost_mode: 'combo',
        direct_cost_cents: 0,
        packaging_cost_cents: 180,
        delivery_packaging_cents: 50,
        items: [
          {
            id: 'ci-5',
            cost_sheet_id: 'cs-combo',
            component_type: 'child_menu_item',
            child_menu_item_id: 'mi-coca',
            quantity: 1,
            usage_unit: 'un',
          },
        ],
      },
    ];

    const channelMappings: MenuItemChannelMapping[] = [
      {
        account_id: ACC,
        menu_item_id: 'mi-carne',
        channel: 'IFOOD',
        external_sku: 'IFOOD-CARNE-01',
        channel_price_cents: 1790, // R$ 17,90 no iFood vs R$ 14,00 no WhatsApp
        is_active: true,
      },
    ];

    const out = computeCatalogCosts({
      menuItems,
      costSheets,
      ingredients,
      subrecipes,
      channelMappings,
      settings: {
        min_healthy_markup: 3.0,
        channel_configs: {
          ...DEFAULT_CHANNEL_CONFIGS,
          IFOOD: {
            commission_pct: 23,
            payment_fee_pct: 3.2,
            tax_pct: 6,
            fixed_fee_cents: 0,
          },
        },
      },
    });

    expect(out.activeEmpanadaSimpleAvgCmvCents).toBe(400);

    const carne = out.byMenuItemId.get('mi-carne')!;
    expect(carne.unitCmvCents).toBe(380);
    expect(carne.currentMarkup).toBe(3.68); // 1400 / 380 = 3.68x
    expect(carne.isBelowMinMarkup).toBe(false);
    expect(carne.byChannel.IFOOD.externalSku).toBe('IFOOD-CARNE-01');
    expect(carne.byChannel.IFOOD.priceCents).toBe(1790);
    expect(carne.byChannel.IFOOD.cmvCents).toBe(400); // inclui delivery_packaging_cents (20c)

    const coca = out.byMenuItemId.get('mi-coca')!;
    expect(coca.unitCmvCents).toBe(550);
    expect(coca.currentMarkup).toBe(2.73); // 1500 / 550 = 2.73x < 3.0x -> alerta de markup baixo!
    expect(coca.isBelowMinMarkup).toBe(true);

    const combo = out.byMenuItemId.get('mi-combo')!;
    expect(combo.unitCmvCents).toBe(1600 + 550 + 180); // 2330c

    // Valida resolução de pedido da Order API v1.0 do iFood pelo external_sku mapeado
    const resolvedIfoodOrder = resolveIfoodOrderCmvFromCatalog({
      orderDetails: {
        id: 'ifood-ord-1',
        createdAt: '2026-12-20T20:00:00Z',
        items: [
          {
            id: 'line-1',
            externalCode: 'IFOOD-CARNE-01',
            name: 'Empanada Carne',
            quantity: 3,
            unitPrice: 17.9,
            totalPrice: 53.7,
          },
        ],
      },
      computedCatalogCosts: out.items,
      channelMappings,
    });
    expect(resolvedIfoodOrder.matchedItemsCount).toBe(1);
    expect(resolvedIfoodOrder.totalCmvCents).toBe(3 * 400); // 1200c

    const impact = simulateIngredientPriceImpact(
      { menuItems, costSheets, ingredients, subrecipes },
      'ing-queijo',
      5000
    );
    expect(impact).toHaveLength(2);
  });

  it('guards Markup simulator against >= 95% impossible deduction rates and builds Matrix', () => {
    const impossible = simulateMarkupPricing({
      unitCmvCents: 400,
      taxPct: 15,
      paymentFeePct: 10,
      commissionPct: 25,
      fixedCostAllocationPct: 30,
      targetProfitPct: 16,
    });
    expect(impossible.isViable).toBe(false);

    const catalog = computeCatalogCosts({
      menuItems: [
        {
          id: '1',
          name: 'Item A',
          price: 20,
          category: 'Empanadas',
          is_available: true,
        },
        {
          id: '2',
          name: 'Item B',
          price: 10,
          category: 'Bebidas',
          is_available: true,
        },
      ],
      costSheets: [
        {
          id: 's1',
          account_id: ACC,
          menu_item_id: '1',
          cost_mode: 'direct_cost',
          direct_cost_cents: 500,
          packaging_cost_cents: 0,
          delivery_packaging_cents: 0,
        },
        {
          id: 's2',
          account_id: ACC,
          menu_item_id: '2',
          cost_mode: 'direct_cost',
          direct_cost_cents: 600,
          packaging_cost_cents: 0,
          delivery_packaging_cents: 0,
        },
      ],
      ingredients: [],
      subrecipes: [],
    });

    const matrix = buildMenuEngineeringReport({
      computedCosts: catalog.items,
      sales: [
        { menuItemId: '1', name: 'Item A', unitsSold: 80, grossRevenueCents: 160000 },
        { menuItemId: '2', name: 'Item B', unitsSold: 10, grossRevenueCents: 10000 },
      ],
    });
    expect(matrix.counts.star).toBe(1);
    expect(matrix.counts.dog).toBe(1);
  });

  it('computes 12-line multi-channel DRE consolidating CRM orders, iFood Financial v3.0 ledger events and fixed expenses', () => {
    const categories: FinancialCategory[] = [
      {
        id: 'c-pay',
        account_id: ACC,
        code: '5.01',
        name: 'Folha',
        direction: 'outflow',
        dre_group: 'fixed_payroll',
        is_system: true,
        sort_order: 410,
      },
      {
        id: 'c-rent',
        account_id: ACC,
        code: '5.02',
        name: 'Aluguel',
        direction: 'outflow',
        dre_group: 'fixed_occupancy',
        is_system: true,
        sort_order: 420,
      },
    ];

    // 1. Venda automática do Cardápio Próprio (Site) de R$ 100,00 no Pix
    const siteSnap = buildOrderFinancialSnapshot({
      order: {
        id: 'ord-site-1',
        account_id: ACC,
        total: 100,
        delivery_kind: 'delivery',
        payment_method: 'pix',
        external_reference: 'SITE-001',
        created_at: '2026-12-15T19:00:00Z',
        items: [
          {
            id: 'emp_carne',
            title: 'Empanada Carne',
            quantity: 5,
            unitPrice: 20,
          },
        ],
      },
      computedCatalogCosts: computeCatalogCosts({
        menuItems: [
          {
            id: 'mi-1',
            sku: 'emp_carne',
            name: 'Empanada Carne',
            price: 20,
            category: 'Empanadas Salgadas',
            is_available: true,
          },
        ],
        costSheets: [
          {
            id: 'cs-1',
            account_id: ACC,
            menu_item_id: 'mi-1',
            cost_mode: 'direct_cost',
            direct_cost_cents: 500,
            packaging_cost_cents: 40,
            delivery_packaging_cents: 20,
          },
        ],
        ingredients: [],
        subrecipes: [],
      }).items,
    });
    expect(siteSnap.channel).toBe('CARDAPIO_PROPRIO');

    // 2. Fechamento / Eventos do iFood (R$ 200,00 bruto, R$ 10,00 cancelamento, R$ 24,00 comissão, R$ 6,40 taxa pagto, R$ 5,00 antecipação, R$ 60,00 CMV)
    const ifoodClosing = buildLedgerEventsFromManualClosing({
      accountId: ACC,
      channel: 'IFOOD',
      competenceDate: '2026-12-18',
      expectedSettlementDate: '2026-12-26',
      referenceLabel: 'Semana 3 Dez',
      grossSalesCents: 20000,
      cancellationsAndDiscountsCents: 1000,
      commissionCents: 2400,
      paymentFeeCents: 640,
      anticipationFeeCents: 500,
      cmvCents: 6000,
      createSettlement: true,
    });

    expect(ifoodClosing.settlement?.amount_cents).toBe(
      20000 - 1000 - 2400 - 640 - 500
    );

    const entries: FinancialEntry[] = [
      {
        id: 'e-pay',
        account_id: ACC,
        category_id: 'c-pay',
        direction: 'outflow',
        status: 'paid',
        description: 'Folha Cozinha',
        amount_cents: 3000,
        competence_date: '2026-12-25',
        due_date: '2027-01-05',
        paid_date: '2027-01-05',
        recurrence: 'monthly',
      },
      {
        id: 'e-rent',
        account_id: ACC,
        category_id: 'c-rent',
        direction: 'outflow',
        status: 'paid',
        description: 'Aluguel',
        amount_cents: 2000,
        competence_date: '2026-12-05',
        due_date: '2026-12-05',
        paid_date: '2026-12-05',
        recurrence: 'monthly',
      },
    ];

    // DRE Consolidado (TODOS os canais, Competência)
    const dreAll = DREService.buildReport({
      regime: 'competence',
      cmvBasis: 'theoretical',
      channelFilter: 'TODOS',
      defaultTaxPct: 6,
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      orderSnapshots: [siteSnap],
      ledgerEvents: ifoodClosing.events.map((e, i) => ({
        ...e,
        id: `le-${i}`,
      })),
      entries,
      categories,
    });

    expect(dreAll.lines).toHaveLength(12);
    expect(dreAll.grossRevenueCents).toBe(30000); // 10000 Site + 20000 iFood
    expect(dreAll.cancellationsAndDiscountsCents).toBe(1000);
    expect(dreAll.netRevenueCents).toBe(29000);
    expect(dreAll.taxesOnSalesCents).toBe(600 + 1200); // 6% Site + 6% iFood
    expect(dreAll.selectedCmvCents).toBe(2800 + 6000); // 2800 Site + 6000 iFood
    expect(dreAll.financialExpensesCents).toBe(500); // Antecipação iFood
    expect(
      dreAll.channelComparison.CARDAPIO_PROPRIO.grossRevenueCents
    ).toBe(10000);
    expect(dreAll.channelComparison.IFOOD.grossRevenueCents).toBe(20000);

    // DRE Filtrado apenas por IFOOD
    const dreIfood = DREService.buildReport({
      regime: 'competence',
      cmvBasis: 'theoretical',
      channelFilter: 'IFOOD',
      defaultTaxPct: 6,
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      orderSnapshots: [siteSnap],
      ledgerEvents: ifoodClosing.events.map((e, i) => ({
        ...e,
        id: `le-${i}`,
      })),
      entries,
      categories,
    });
    expect(dreIfood.grossRevenueCents).toBe(20000);
    expect(dreIfood.fixedExpensesCents).toBe(0); // Despesas fixas gerais da loja não distorcem filtro de canal isolado
  });

  it('enforces iFood Financial v3.0 33-day window rule, normalizes v3.0 events, encrypts credentials and parses CSV', () => {
    // 1. Janela de 33 dias do iFood Financial v3.0
    expect(() =>
      validateIfood33DayWindow({
        beginDate: '2026-12-01',
        endDate: '2026-12-31',
      })
    ).not.toThrow();

    expect(() =>
      validateIfood33DayWindow({
        beginDate: '2026-10-01',
        endDate: '2026-12-31',
      })
    ).toThrow('33 dias');

    const windows = splitDateRangeIntoIfoodWindows('2026-10-01', '2026-12-31');
    expect(windows).toHaveLength(3);
    for (const w of windows) {
      expect(() => validateIfood33DayWindow(w)).not.toThrow();
    }

    // 2. Criptografia AES-256-GCM das credenciais por loja
    const cipher = encryptChannelSecret('super-secret-ifood-key');
    expect(cipher).not.toContain('super-secret-ifood-key');
    expect(decryptChannelSecret(cipher)).toBe('super-secret-ifood-key');

    // 3. Normalização de eventos iFood Financial v3.0
    const connector = new IfoodFinancialConnector();
    const ledger = connector.normalizeToLedgerEvents(ACC, [
      {
        eventId: 'ifood-evt-1',
        merchantId: 'm-1',
        orderId: 'ord-abc',
        eventType: 'ORDER_PAYMENT',
        amount: 62.9,
        competenceDate: '2026-12-20',
        expectedSettlementDate: '2026-12-27',
        hasSettlementImpact: true,
      },
      {
        eventId: 'ifood-evt-2',
        merchantId: 'm-1',
        orderId: 'ord-abc',
        eventType: 'COMMISSION',
        amount: -7.55,
        competenceDate: '2026-12-20',
        expectedSettlementDate: '2026-12-27',
        hasSettlementImpact: true,
      },
    ]);
    expect(ledger[0]).toMatchObject({
      channel: 'IFOOD',
      external_event_id: 'ifood-evt-1',
      event_type: 'SALE',
      direction: 'CREDIT',
      amount_cents: 6290,
    });
    expect(ledger[1]).toMatchObject({
      event_type: 'COMMISSION',
      direction: 'DEBIT',
      amount_cents: 755,
    });

    // 4. Parser CSV Multi-canal
    const csvParsed = parseChannelFinancialCsv({
      accountId: ACC,
      defaultChannel: 'KEETA',
      csvText: [
        'data_competencia;canal;pedido_id;tipo_evento;valor;sku_externo;quantidade;data_repasse;descricao',
        '2026-12-20;KEETA;G-100;VENDA;52,90;combo_quatro;1;2026-12-22;Combo 4 Keeta',
        '2026-12-20;KEETA;G-100;COMISSAO;2,64;;;2026-12-22;Taxa Keeta',
      ].join('\n'),
    });
    expect(csvParsed.errors).toEqual([]);
    expect(csvParsed.events).toHaveLength(2);
    expect(csvParsed.events[0].amount_cents).toBe(5290);
    expect(csvParsed.events[1].event_type).toBe('COMMISSION');
  });
});
