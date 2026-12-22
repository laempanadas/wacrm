// ============================================================
// Server Helpers — Seed Idempotente, Detecção de Migration Pendente e Validações
// ============================================================

import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ALL_SALES_CHANNELS,
  type DreGroup,
  type FinancialCategory,
  type FinancialDirection,
  type IngredientKind,
  type MeasurementUnit,
  type SalesChannel,
} from './types';

export const VALID_UNITS: readonly MeasurementUnit[] = [
  'kg',
  'g',
  'l',
  'ml',
  'un',
] as const;

export const VALID_INGREDIENT_KINDS: readonly IngredientKind[] = [
  'ingredient',
  'packaging',
  'resale',
] as const;

export const VALID_DRE_GROUPS: readonly DreGroup[] = [
  'gross_revenue',
  'sales_deductions',
  'taxes_on_sales',
  'cogs_purchases',
  'variable_selling',
  'fixed_payroll',
  'fixed_occupancy',
  'fixed_utilities',
  'fixed_marketing',
  'fixed_packaging_extra',
  'fixed_admin',
  'financial_expenses',
  'non_operating',
] as const;

export const DEFAULT_FOOD_SERVICE_CATEGORIES: Array<{
  code: string;
  name: string;
  direction: FinancialDirection;
  dre_group: DreGroup;
  sort_order: number;
}> = [
  {
    code: '1.01',
    name: 'Vendas Delivery & Balcão',
    direction: 'inflow',
    dre_group: 'gross_revenue',
    sort_order: 10,
  },
  {
    code: '1.02',
    name: 'Outras Receitas Operacionais (Eventos / Encomendas)',
    direction: 'inflow',
    dre_group: 'gross_revenue',
    sort_order: 20,
  },
  {
    code: '2.01',
    name: 'Cancelamentos, Estornos e Descontos da Loja',
    direction: 'outflow',
    dre_group: 'sales_deductions',
    sort_order: 110,
  },
  {
    code: '2.02',
    name: 'Impostos sobre Vendas (DAS / Simples Nacional)',
    direction: 'outflow',
    dre_group: 'taxes_on_sales',
    sort_order: 120,
  },
  {
    code: '3.01',
    name: 'Compra de Insumos e Matéria-Prima (Cozinha)',
    direction: 'outflow',
    dre_group: 'cogs_purchases',
    sort_order: 210,
  },
  {
    code: '3.02',
    name: 'Compra de Bebidas e Vinhos para Revenda',
    direction: 'outflow',
    dre_group: 'cogs_purchases',
    sort_order: 220,
  },
  {
    code: '4.01',
    name: 'Comissões Marketplace e Taxas de Pagamento (Pix/Cartão/Gateway)',
    direction: 'outflow',
    dre_group: 'variable_selling',
    sort_order: 310,
  },
  {
    code: '4.02',
    name: 'Logística e Entregadores / Motoboys',
    direction: 'outflow',
    dre_group: 'variable_selling',
    sort_order: 320,
  },
  {
    code: '5.01',
    name: 'Folha de Pagamento, Encargos, Diárias e Pró-labore',
    direction: 'outflow',
    dre_group: 'fixed_payroll',
    sort_order: 410,
  },
  {
    code: '5.02',
    name: 'Aluguel, Condomínio e IPTU (Ocupação)',
    direction: 'outflow',
    dre_group: 'fixed_occupancy',
    sort_order: 420,
  },
  {
    code: '5.03',
    name: 'Energia, Gás, Água e Internet (Utilidades)',
    direction: 'outflow',
    dre_group: 'fixed_utilities',
    sort_order: 430,
  },
  {
    code: '5.04',
    name: 'Marketing, Tráfego Pago e Campanhas',
    direction: 'outflow',
    dre_group: 'fixed_marketing',
    sort_order: 440,
  },
  {
    code: '5.05',
    name: 'Embalagens Extras e Descartáveis Operacionais',
    direction: 'outflow',
    dre_group: 'fixed_packaging_extra',
    sort_order: 450,
  },
  {
    code: '5.06',
    name: 'Sistemas, Contabilidade e Taxas Fixas Administrativas',
    direction: 'outflow',
    dre_group: 'fixed_admin',
    sort_order: 460,
  },
  {
    code: '6.01',
    name: 'Despesas Financeiras (Taxas de Antecipação, Juros e Tarifas Bancárias)',
    direction: 'outflow',
    dre_group: 'financial_expenses',
    sort_order: 510,
  },
];

export function isFinancialMigrationMissingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string; details?: string };
  const code = String(e.code ?? '');
  const msg = `${e.message ?? ''} ${e.details ?? ''}`;
  if (code === '42P01' || code === 'PGRST205' || code === 'PGRST202') {
    return /financial_|menu_item_cost_|menu_item_channel_mappings|order_financial_snapshots|seed_account_financial_defaults/i.test(
      msg
    );
  }
  return (
    /relation\s+["']?(?:public\.)?(?:financial_|menu_item_cost_|menu_item_channel_mappings|order_financial_snapshots)/i.test(
      msg
    ) ||
    /Could not find the table ['"]public\.(?:financial_|menu_item_cost_|menu_item_channel_mappings|order_financial_snapshots)/i.test(
      msg
    )
  );
}

export function migrationPendingResponse(): NextResponse {
  return NextResponse.json(
    {
      error:
        'As tabelas financeiras ainda não foram criadas no banco Supabase. Aplique supabase/migrations/054_financial_and_menu_engineering.sql para habilitar gravações.',
      code: 'MIGRATION_PENDING',
    },
    { status: 503 }
  );
}

export function buildFallbackSystemCategories(
  accountId: string
): FinancialCategory[] {
  return DEFAULT_FOOD_SERVICE_CATEGORIES.map((c) => ({
    id: `fallback-${c.code}`,
    account_id: accountId,
    code: c.code,
    name: c.name,
    direction: c.direction,
    dre_group: c.dre_group,
    is_system: true,
    sort_order: c.sort_order,
  }));
}

export async function ensureAccountFinancialSeeded(
  db: SupabaseClient,
  accountId: string
): Promise<{ migrationPending: boolean }> {
  const check = await db
    .from('financial_categories')
    .select('id')
    .eq('account_id', accountId)
    .limit(1);

  if (check.error) {
    if (isFinancialMigrationMissingError(check.error)) {
      return { migrationPending: true };
    }
    throw check.error;
  }

  if ((check.data ?? []).length > 0) {
    return { migrationPending: false };
  }

  const rpcRes = await db.rpc('seed_account_financial_defaults', {
    p_account_id: accountId,
  });

  if (rpcRes.error) {
    if (isFinancialMigrationMissingError(rpcRes.error)) {
      await db
        .from('financial_settings')
        .insert({ account_id: accountId })
        .select('account_id')
        .maybeSingle();

      await db.from('financial_categories').insert(
        DEFAULT_FOOD_SERVICE_CATEGORIES.map((c) => ({
          account_id: accountId,
          code: c.code,
          name: c.name,
          direction: c.direction,
          dre_group: c.dre_group,
          is_system: true,
          sort_order: c.sort_order,
        }))
      );
    }
  }

  return { migrationPending: false };
}

export function isValidMeasurementUnit(val: unknown): val is MeasurementUnit {
  return (
    typeof val === 'string' && (VALID_UNITS as readonly string[]).includes(val)
  );
}

export function isValidIsoDate(val: unknown): val is string {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim());
}

export function isValidSalesChannel(val: unknown): val is SalesChannel {
  return (
    typeof val === 'string' &&
    (ALL_SALES_CHANNELS as readonly string[]).includes(val)
  );
}
