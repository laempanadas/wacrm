// ============================================================
// /api/finance/settings — Configurações Fiscais, Taxas por Canal, Markup Mínimo e Plano de Contas (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  DEFAULT_CHANNEL_CONFIGS,
  DEFAULT_FINANCIAL_SETTINGS,
} from '@/lib/finance/cost-engine';
import { DEFAULT_PAYMENT_FEE_RULES } from '@/lib/finance/money';
import {
  buildFallbackSystemCategories,
  ensureAccountFinancialSeeded,
  isFinancialMigrationMissingError,
  migrationPendingResponse,
  VALID_DRE_GROUPS,
} from '@/lib/finance/server-helpers';
import {
  ALL_SALES_CHANNELS,
  type ChannelConfigsMap,
  type DreGroup,
  type FinancialCategory,
  type FinancialDirection,
  type FinancialSettings,
  type PaymentFeeRulesMap,
} from '@/lib/finance/types';

function clampNumber(
  val: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizePaymentFeeRules(raw: unknown): PaymentFeeRulesMap {
  const base: PaymentFeeRulesMap = { ...DEFAULT_PAYMENT_FEE_RULES };
  if (!raw || typeof raw !== 'object') return base;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object') continue;
    const rule = val as Record<string, unknown>;
    const normalizedKey = key.trim().toLowerCase().replace(/\s+/g, '_');
    if (!normalizedKey) continue;
    base[normalizedKey] = {
      pct: clampNumber(rule.pct, 0, 50, 0),
      fixed_cents: Math.round(clampNumber(rule.fixed_cents, 0, 50000, 0)),
    };
  }
  return base;
}

function sanitizeChannelConfigs(raw: unknown): ChannelConfigsMap {
  const base: ChannelConfigsMap = structuredClone(DEFAULT_CHANNEL_CONFIGS);
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;
  for (const ch of ALL_SALES_CHANNELS) {
    const item = obj[ch];
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    base[ch] = {
      commission_pct: clampNumber(
        r.commission_pct,
        0,
        50,
        DEFAULT_CHANNEL_CONFIGS[ch].commission_pct
      ),
      payment_fee_pct: clampNumber(
        r.payment_fee_pct,
        0,
        30,
        DEFAULT_CHANNEL_CONFIGS[ch].payment_fee_pct
      ),
      tax_pct: clampNumber(
        r.tax_pct,
        0,
        40,
        DEFAULT_CHANNEL_CONFIGS[ch].tax_pct
      ),
      fixed_fee_cents: Math.round(
        clampNumber(
          r.fixed_fee_cents,
          0,
          50000,
          DEFAULT_CHANNEL_CONFIGS[ch].fixed_fee_cents
        )
      ),
    };
  }
  return base;
}

export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);

    if (seedState.migrationPending) {
      const settings: FinancialSettings = {
        account_id: accountId,
        ...DEFAULT_FINANCIAL_SETTINGS,
      };
      return NextResponse.json({
        settings,
        categories: buildFallbackSystemCategories(accountId),
        migrationPending: true,
      });
    }

    const [settingsRes, categoriesRes] = await Promise.all([
      supabase
        .from('financial_settings')
        .select('*')
        .eq('account_id', accountId)
        .maybeSingle(),
      supabase
        .from('financial_categories')
        .select('*')
        .eq('account_id', accountId)
        .is('archived_at', null)
        .order('sort_order', { ascending: true })
        .order('code', { ascending: true }),
    ]);

    if (settingsRes.error) {
      if (isFinancialMigrationMissingError(settingsRes.error)) {
        return NextResponse.json({
          settings: { account_id: accountId, ...DEFAULT_FINANCIAL_SETTINGS },
          categories: buildFallbackSystemCategories(accountId),
          migrationPending: true,
        });
      }
      throw settingsRes.error;
    }
    if (categoriesRes.error) throw categoriesRes.error;

    const settings: FinancialSettings = settingsRes.data
      ? {
          account_id: accountId,
          default_tax_pct: Number(settingsRes.data.default_tax_pct),
          default_delivery_rider_cost_cents: Number(
            settingsRes.data.default_delivery_rider_cost_cents
          ),
          target_cmv_pct: Number(settingsRes.data.target_cmv_pct),
          min_healthy_markup:
            Number(settingsRes.data.min_healthy_markup) ||
            DEFAULT_FINANCIAL_SETTINGS.min_healthy_markup,
          target_profit_pct: Number(settingsRes.data.target_profit_pct),
          fixed_cost_allocation_pct: Number(
            settingsRes.data.fixed_cost_allocation_pct
          ),
          default_payment_fee_pct: Number(
            settingsRes.data.default_payment_fee_pct
          ),
          payment_fee_rules: sanitizePaymentFeeRules(
            settingsRes.data.payment_fee_rules
          ),
          channel_configs: sanitizeChannelConfigs(
            settingsRes.data.channel_configs
          ),
        }
      : {
          account_id: accountId,
          ...DEFAULT_FINANCIAL_SETTINGS,
        };

    const categories: FinancialCategory[] = (categoriesRes.data ?? []).map(
      (row: Record<string, unknown>) => ({
        id: String(row.id),
        account_id: String(row.account_id),
        code: String(row.code),
        name: String(row.name),
        direction: row.direction as FinancialDirection,
        dre_group: row.dre_group as DreGroup,
        is_system: Boolean(row.is_system),
        sort_order: Number(row.sort_order) || 0,
      })
    );

    return NextResponse.json({
      settings,
      categories,
      migrationPending: false,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);
    if (seedState.migrationPending) {
      return migrationPendingResponse();
    }

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body) {
      return NextResponse.json({ error: 'Payload inválido.' }, { status: 400 });
    }

    const payload = {
      account_id: accountId,
      default_tax_pct: clampNumber(
        body.default_tax_pct,
        0,
        60,
        DEFAULT_FINANCIAL_SETTINGS.default_tax_pct
      ),
      default_delivery_rider_cost_cents: Math.round(
        clampNumber(
          body.default_delivery_rider_cost_cents,
          0,
          100000,
          DEFAULT_FINANCIAL_SETTINGS.default_delivery_rider_cost_cents
        )
      ),
      target_cmv_pct: clampNumber(
        body.target_cmv_pct,
        1,
        99,
        DEFAULT_FINANCIAL_SETTINGS.target_cmv_pct
      ),
      min_healthy_markup: clampNumber(
        body.min_healthy_markup,
        1,
        20,
        DEFAULT_FINANCIAL_SETTINGS.min_healthy_markup
      ),
      target_profit_pct: clampNumber(
        body.target_profit_pct,
        0,
        89,
        DEFAULT_FINANCIAL_SETTINGS.target_profit_pct
      ),
      fixed_cost_allocation_pct: clampNumber(
        body.fixed_cost_allocation_pct,
        0,
        89,
        DEFAULT_FINANCIAL_SETTINGS.fixed_cost_allocation_pct
      ),
      default_payment_fee_pct: clampNumber(
        body.default_payment_fee_pct,
        0,
        50,
        DEFAULT_FINANCIAL_SETTINGS.default_payment_fee_pct
      ),
      payment_fee_rules: sanitizePaymentFeeRules(body.payment_fee_rules),
      channel_configs: sanitizeChannelConfigs(body.channel_configs),
    };

    const { data, error } = await supabase
      .from('financial_settings')
      .upsert(payload, { onConflict: 'account_id' })
      .select('*')
      .single();

    if (error) {
      if (isFinancialMigrationMissingError(error)) {
        return migrationPendingResponse();
      }
      throw error;
    }

    return NextResponse.json({ settings: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);
    if (seedState.migrationPending) {
      return migrationPendingResponse();
    }

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const direction = body?.direction as FinancialDirection;
    const dreGroup = body?.dre_group as DreGroup;

    if (!code || !name) {
      return NextResponse.json(
        { error: 'Informe código e nome para a categoria do plano de contas.' },
        { status: 400 }
      );
    }
    if (direction !== 'inflow' && direction !== 'outflow') {
      return NextResponse.json(
        { error: 'Direção deve ser "inflow" ou "outflow".' },
        { status: 400 }
      );
    }
    if (!(VALID_DRE_GROUPS as readonly string[]).includes(dreGroup)) {
      return NextResponse.json(
        { error: 'Grupo do DRE inválido.' },
        { status: 400 }
      );
    }

    const { data, error } = await supabase
      .from('financial_categories')
      .insert({
        account_id: accountId,
        code,
        name,
        direction,
        dre_group: dreGroup,
        is_system: false,
        sort_order: Math.round(Number(body?.sort_order) || 900),
      })
      .select('*')
      .single();

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json(
          { error: 'Já existe uma categoria ativa com este código.' },
          { status: 409 }
        );
      }
      throw error;
    }

    return NextResponse.json({ category: data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
