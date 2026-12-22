// ============================================================
// Types & Contracts — Gestão Financeira Multi-Canal, CMV/Markup, Ledger iFood v3.0 e DRE
// ============================================================

export type MeasurementUnit = 'kg' | 'g' | 'l' | 'ml' | 'un';
export type MeasurementDimension = 'mass' | 'volume' | 'unit';
export type CanonicalUnit = 'g' | 'ml' | 'un';

export type IngredientKind = 'ingredient' | 'packaging' | 'resale';
export type CostMode = 'technical_sheet' | 'direct_cost' | 'combo';
export type CostComponentType = 'ingredient' | 'subrecipe' | 'child_menu_item';

export type SalesChannel =
  | 'CARDAPIO_PROPRIO'
  | 'WHATSAPP'
  | 'IFOOD'
  | 'KEETA'
  | '99FOOD';

export type ExternalMarketplaceChannel = 'IFOOD' | 'KEETA' | '99FOOD';
export type DreChannelFilter = 'TODOS' | SalesChannel;

export const ALL_SALES_CHANNELS: readonly SalesChannel[] = [
  'CARDAPIO_PROPRIO',
  'WHATSAPP',
  'IFOOD',
  'KEETA',
  '99FOOD',
] as const;

export const SALES_CHANNEL_LABELS: Record<SalesChannel, string> = {
  CARDAPIO_PROPRIO: 'Cardápio Próprio (Site)',
  WHATSAPP: 'WhatsApp / CRM',
  IFOOD: 'iFood',
  KEETA: 'Keeta',
  '99FOOD': '99Food',
};

export interface ChannelFeeConfig {
  commission_pct: number;
  payment_fee_pct: number;
  tax_pct: number;
  fixed_fee_cents: number;
}

export type ChannelConfigsMap = Record<SalesChannel, ChannelFeeConfig>;

export type DreGroup =
  | 'gross_revenue'
  | 'sales_deductions'
  | 'taxes_on_sales'
  | 'cogs_purchases'
  | 'variable_selling'
  | 'fixed_payroll'
  | 'fixed_occupancy'
  | 'fixed_utilities'
  | 'fixed_marketing'
  | 'fixed_packaging_extra'
  | 'fixed_admin'
  | 'financial_expenses'
  | 'non_operating';

export type FinancialDirection = 'inflow' | 'outflow';
export type FinancialEntryStatus = 'pending' | 'paid' | 'cancelled';
export type FinancialRecurrence = 'none' | 'weekly' | 'monthly';

export type LedgerEventType =
  | 'SALE'
  | 'COMMISSION'
  | 'PAYMENT_FEE'
  | 'ANTICIPATION_FEE'
  | 'REFUND'
  | 'ADJUSTMENT'
  | 'DELIVERY_FEE'
  | 'SUBSIDY'
  | 'TAX'
  | 'MERCHANT_DISCOUNT';

export type LedgerDirection = 'CREDIT' | 'DEBIT';

export type SettlementType =
  | 'REPASSE'
  | 'REGISTRO_RECEBIVEIS'
  | 'BOLETO'
  | 'MANUAL';

export type SettlementStatus = 'SCHEDULED' | 'PAID' | 'FAILED';

export interface PaymentFeeRule {
  pct: number;
  fixed_cents: number;
}

export type PaymentFeeRulesMap = Record<string, PaymentFeeRule>;

export interface FinancialSettings {
  account_id: string;
  default_tax_pct: number;
  default_delivery_rider_cost_cents: number;
  target_cmv_pct: number;
  min_healthy_markup: number;
  target_profit_pct: number;
  fixed_cost_allocation_pct: number;
  default_payment_fee_pct: number;
  payment_fee_rules: PaymentFeeRulesMap;
  channel_configs: ChannelConfigsMap;
  created_at?: string;
  updated_at?: string;
}

export interface FinancialCategory {
  id: string;
  account_id: string;
  code: string;
  name: string;
  direction: FinancialDirection;
  dre_group: DreGroup;
  is_system: boolean;
  sort_order: number;
  archived_at?: string | null;
}

export interface FinancialIngredient {
  id: string;
  account_id: string;
  name: string;
  kind: IngredientKind;
  purchase_unit: MeasurementUnit;
  purchase_qty: number;
  purchase_cost_cents: number;
  /** Aproveitamento líquido após perda/limpeza (ex: 85 = 85%, perda = 15%). */
  yield_pct: number;
  supplier?: string | null;
  notes?: string | null;
  archived_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface FinancialSubrecipeItem {
  id: string;
  account_id?: string;
  subrecipe_id: string;
  ingredient_id: string;
  quantity: number;
  usage_unit: MeasurementUnit;
}

export interface FinancialSubrecipe {
  id: string;
  account_id: string;
  name: string;
  yield_qty: number;
  yield_unit: MeasurementUnit;
  notes?: string | null;
  archived_at?: string | null;
  items?: FinancialSubrecipeItem[];
}

export interface MenuItemCostItem {
  id: string;
  account_id?: string;
  cost_sheet_id: string;
  component_type: CostComponentType;
  ingredient_id?: string | null;
  subrecipe_id?: string | null;
  child_menu_item_id?: string | null;
  quantity: number;
  usage_unit: MeasurementUnit;
}

export interface MenuItemCostSheet {
  id: string;
  account_id: string;
  menu_item_id: string;
  cost_mode: CostMode;
  direct_cost_cents: number;
  packaging_cost_cents: number;
  delivery_packaging_cents: number;
  target_profit_pct?: number | null;
  notes?: string | null;
  items?: MenuItemCostItem[];
}

export interface MenuItemChannelMapping {
  id?: string;
  account_id: string;
  menu_item_id: string;
  channel: SalesChannel;
  external_sku: string | null;
  channel_price_cents: number | null;
  is_active: boolean;
}

export interface MenuItemForCosting {
  id: string;
  sku?: string | null;
  name: string;
  price: number;
  category: string;
  is_available: boolean;
  combo_flavors_count?: number;
}

export interface ComputedCostComponentBreakdown {
  componentId: string;
  componentType: CostComponentType;
  targetId: string;
  label: string;
  quantity: number;
  usageUnit: MeasurementUnit;
  costCents: number;
  warning?: string;
}

export interface MarkupSimulationResult {
  isViable: boolean;
  totalDeductionsPct: number;
  markupDivisor: number | null;
  markupMultiplier: number | null;
  suggestedPriceCents: number | null;
  minimumFloorPriceCents: number | null;
  warning?: string;
}

export interface ComputedProductChannelMargin {
  channel: SalesChannel;
  externalSku: string | null;
  priceCents: number;
  isCustomChannelPrice: boolean;
  cmvCents: number;
  cmvPct: number;
  /** Markup praticado no canal: Preço de Venda / CMV. */
  markup: number | null;
  commissionCents: number;
  paymentFeeCents: number;
  taxCents: number;
  fixedFeeCents: number;
  contributionMarginCents: number;
  contributionMarginPct: number;
  isNegativeMargin: boolean;
  isBelowMinMarkup: boolean;
  suggestedPriceCents: number | null;
}

export interface ComputedMenuItemCost {
  menuItemId: string;
  sku: string | null;
  name: string;
  category: string;
  isAvailable: boolean;
  comboFlavorsCount: number;
  priceCents: number;
  costMode: CostMode;
  isConfigured: boolean;
  baseComponentsCents: number;
  comboFlavorsAverageCents: number;
  packagingCents: number;
  deliveryPackagingCents: number;
  /** cmv_valor em centavos (base + sabores combo + embalagem padrão). */
  unitCmvCents: number;
  unitCmvDeliveryCents: number;
  /** cmv_percentual: (CMV / Preço de Venda) * 100. */
  cmvPct: number;
  cmvDeliveryPct: number;
  /** markup: Preço de Venda / CMV. */
  currentMarkup: number | null;
  isBelowMinMarkup: boolean;
  hasAnyChannelNegativeMargin: boolean;
  unitTaxCents: number;
  unitPaymentFeeCents: number;
  unitContributionMarginCents: number;
  unitContributionMarginPct: number;
  unitDeliveryContributionMarginCents: number;
  byChannel: Record<SalesChannel, ComputedProductChannelMargin>;
  markup: MarkupSimulationResult;
  components: ComputedCostComponentBreakdown[];
  warnings: string[];
}

export type MenuEngineeringQuadrant = 'star' | 'plowhorse' | 'puzzle' | 'dog';

export interface ItemSalesAggregate {
  menuItemId?: string | null;
  sku?: string | null;
  name: string;
  unitsSold: number;
  grossRevenueCents: number;
}

export interface MenuEngineeringMatrixItem {
  menuItemId: string;
  sku: string | null;
  name: string;
  category: string;
  priceCents: number;
  unitCmvCents: number;
  cmvPct: number;
  currentMarkup: number | null;
  unitContributionMarginCents: number;
  unitsSold: number;
  salesMixPct: number;
  totalRevenueCents: number;
  totalCmvCents: number;
  totalContributionMarginCents: number;
  quadrant: MenuEngineeringQuadrant;
  recommendation: string;
  isConfigured: boolean;
}

export interface MenuEngineeringReport {
  totalUnitsSold: number;
  totalRevenueCents: number;
  totalCmvCents: number;
  totalContributionMarginCents: number;
  popularityThresholdPct: number;
  marginThresholdCents: number;
  activeEmpanadaAvgCmvCents: number;
  counts: Record<MenuEngineeringQuadrant, number>;
  items: MenuEngineeringMatrixItem[];
}

export interface OrderSnapshotItemBreakdown {
  menu_item_id: string | null;
  sku: string | null;
  name: string;
  quantity: number;
  unit_price_cents: number;
  unit_cmv_cents: number;
  unit_packaging_cents: number;
  total_revenue_cents: number;
  total_cmv_cents: number;
}

export interface OrderFinancialSnapshot {
  id?: string;
  account_id: string;
  order_id: string;
  settled_at: string;
  competence_date: string;
  channel: SalesChannel;
  delivery_kind: 'delivery' | 'retirada';
  payment_method: string;
  gross_revenue_cents: number;
  merchant_discount_cents?: number;
  platform_subsidy_cents?: number;
  tax_cents: number;
  commission_cents?: number;
  payment_fee_cents: number;
  delivery_rider_cost_cents: number;
  packaging_cost_cents: number;
  theoretical_cmv_cents: number;
  contribution_margin_cents: number;
  items_breakdown: OrderSnapshotItemBreakdown[];
}

export interface FinancialLedgerEvent {
  id: string;
  account_id: string;
  channel: SalesChannel;
  external_event_id: string;
  order_id?: string | null;
  external_order_id?: string | null;
  event_type: LedgerEventType;
  trigger_event?: string | null;
  direction: LedgerDirection;
  amount_cents: number;
  competence_date: string;
  expected_settlement_date?: string | null;
  settled_date?: string | null;
  has_settlement_impact: boolean;
  cancellation_code?: string | null;
  cancellation_description?: string | null;
  description?: string | null;
  cmv_cents?: number;
  raw_payload?: Record<string, unknown>;
  created_at?: string;
}

export interface FinancialSettlement {
  id: string;
  account_id: string;
  channel: SalesChannel;
  external_settlement_id: string;
  settlement_type: SettlementType;
  amount_cents: number;
  original_payment_date: string;
  payment_date?: string | null;
  status: SettlementStatus;
  notes?: string | null;
  raw_payload?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
}

export interface FinancialEntry {
  id: string;
  account_id: string;
  category_id: string;
  channel?: SalesChannel | null;
  direction: FinancialDirection;
  status: FinancialEntryStatus;
  description: string;
  counterparty?: string | null;
  amount_cents: number;
  competence_date: string;
  due_date: string;
  paid_date?: string | null;
  payment_method?: string | null;
  recurrence: FinancialRecurrence;
  notes?: string | null;
  created_by?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface ChannelCredentialStatusView {
  channel: ExternalMarketplaceChannel;
  merchant_id: string | null;
  client_id: string | null;
  has_client_secret: boolean;
  is_enabled: boolean;
  status:
    | 'not_configured'
    | 'configured_pending_activation'
    | 'connected'
    | 'error';
  last_sync_at: string | null;
  last_error: string | null;
}

export type DreRegime = 'competence' | 'cash';
export type DreCmvBasis = 'theoretical' | 'purchases';

export interface DreChannelComparisonItem {
  channel: SalesChannel;
  label: string;
  ordersCount: number;
  grossRevenueCents: number;
  cancellationsAndDiscountsCents: number;
  netRevenueCents: number;
  taxesCents: number;
  cmvCents: number;
  grossMarginCents: number;
  grossMarginPct: number;
  variableChannelCostsCents: number;
  commissionsCents: number;
  paymentFeesCents: number;
  logisticsCents: number;
  contributionMarginCents: number;
  contributionMarginPct: number;
  financialExpensesCents: number;
}

export interface DreSubLine {
  code: string;
  label: string;
  amountCents: number;
  pctOfGrossRevenue: number;
  pctOfNetRevenue: number;
  source: 'crm_orders' | 'ledger_events' | 'manual_entries' | 'computed';
}

export interface DreStatementLine {
  key: string;
  label: string;
  kind: 'revenue' | 'deduction' | 'subtotal' | 'expense' | 'result';
  amountCents: number;
  pctOfGrossRevenue: number;
  pctOfNetRevenue: number;
  previousAmountCents?: number | null;
  horizontalChangePct?: number | null;
  subLines?: DreSubLine[];
}

export interface DreReport {
  regime: DreRegime;
  cmvBasis: DreCmvBasis;
  channelFilter: DreChannelFilter;
  periodStart: string;
  periodEnd: string;
  ordersCount: number;
  deliveryOrdersCount: number;
  pickupOrdersCount: number;
  averageTicketCents: number;
  /** 1. (+) Receita Bruta de Vendas */
  grossRevenueCents: number;
  /** 2. (-) Cancelamentos / Estornos / Descontos da Loja */
  cancellationsAndDiscountsCents: number;
  /** 3. (=) Receita Líquida Operacional */
  netRevenueCents: number;
  /** 4. (-) Impostos sobre Venda */
  taxesOnSalesCents: number;
  /** 5. (-) CMV Total */
  selectedCmvCents: number;
  theoreticalCmvCents: number;
  purchasesCmvCents: number;
  cmvGapCents: number;
  cmvGapPctOfNetRevenue: number;
  /** 6. (=) Margem Bruta */
  grossProfitCents: number;
  grossProfitPctOfNetRevenue: number;
  /** 7. (-) Custos Variáveis de Canal */
  variableSellingExpensesCents: number;
  /** 8. (=) Margem de Contribuição */
  contributionMarginCents: number;
  contributionMarginPctOfNetRevenue: number;
  /** 9. (-) Despesas Fixas Operacionais */
  fixedExpensesCents: number;
  fixedBreakdown: {
    payrollCents: number;
    occupancyCents: number;
    utilitiesCents: number;
    marketingCents: number;
    packagingExtraCents: number;
    adminCents: number;
  };
  /** 10. (=) Resultado Operacional (EBITDA) */
  ebitdaCents: number;
  ebitdaPctOfNetRevenue: number;
  /** 11. (-) Despesas Financeiras (Antecipação e juros) */
  financialExpensesCents: number;
  /** 12. (=) Lucro Líquido do Período */
  netIncomeCents: number;
  netIncomePctOfNetRevenue: number;
  breakEvenRevenueCents: number | null;
  breakEvenOrdersCount: number | null;
  primeCostCents: number;
  primeCostPctOfNetRevenue: number;
  primeCostStatus: 'healthy' | 'warning' | 'critical';
  channelComparison: Record<SalesChannel, DreChannelComparisonItem>;
  lines: DreStatementLine[];
}
