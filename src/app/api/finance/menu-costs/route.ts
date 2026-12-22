// ============================================================
// /api/finance/menu-costs — Fichas Técnicas, Markup e Mapeamento `external_sku` por Canal (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  computeCatalogCosts,
  DEFAULT_FINANCIAL_SETTINGS,
} from '@/lib/finance/cost-engine';
import { loadAccountComputedCatalog } from '@/lib/finance/order-snapshot';
import {
  ensureAccountFinancialSeeded,
  isFinancialMigrationMissingError,
  isValidMeasurementUnit,
  isValidSalesChannel,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';
import type {
  CostComponentType,
  CostMode,
  MeasurementUnit,
  MenuItemForCosting,
  SalesChannel,
} from '@/lib/finance/types';

const VALID_COST_MODES: readonly CostMode[] = [
  'technical_sheet',
  'direct_cost',
  'combo',
] as const;

const VALID_COMPONENT_TYPES: readonly CostComponentType[] = [
  'ingredient',
  'subrecipe',
  'child_menu_item',
] as const;

export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);

    if (seedState.migrationPending) {
      const menuRes = await supabase
        .from('menu_items')
        .select(
          'id, sku, name, price, category, is_available, combo_flavors_count, archived_at'
        )
        .eq('account_id', accountId);

      if (menuRes.error) throw menuRes.error;

      const menuItems: MenuItemForCosting[] = (menuRes.data ?? [])
        .filter((row: Record<string, unknown>) => !row.archived_at)
        .map((row: Record<string, unknown>) => ({
          id: String(row.id),
          sku: typeof row.sku === 'string' ? row.sku : null,
          name: String(row.name ?? ''),
          price: Number(row.price) || 0,
          category: String(row.category ?? 'Outros'),
          is_available: row.is_available !== false,
          combo_flavors_count: Number(row.combo_flavors_count) || 0,
        }));

      const settings = {
        account_id: accountId,
        ...DEFAULT_FINANCIAL_SETTINGS,
      };
      const computed = computeCatalogCosts({
        menuItems,
        costSheets: [],
        ingredients: [],
        subrecipes: [],
        channelMappings: [],
        settings,
      });

      return NextResponse.json({
        settings,
        computedCosts: computed.items,
        activeEmpanadaSimpleAvgCmvCents:
          computed.activeEmpanadaSimpleAvgCmvCents,
        costSheets: [],
        channelMappings: [],
        ingredients: [],
        subrecipes: [],
        migrationPending: true,
      });
    }

    const catalog = await loadAccountComputedCatalog(supabase, accountId);

    return NextResponse.json({
      settings: catalog.settings,
      computedCosts: catalog.computedCosts,
      activeEmpanadaSimpleAvgCmvCents: catalog.activeEmpanadaSimpleAvgCmvCents,
      costSheets: catalog.costSheets,
      channelMappings: catalog.channelMappings,
      ingredients: catalog.ingredients,
      subrecipes: catalog.subrecipes,
      migrationPending: false,
    });
  } catch (err) {
    if (isFinancialMigrationMissingError(err)) {
      return migrationPendingResponse();
    }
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

    const menuItemId =
      typeof body?.menu_item_id === 'string' ? body.menu_item_id.trim() : '';
    const costMode = body?.cost_mode as CostMode;
    const directCostCents = Math.max(
      0,
      Math.round(Number(body?.direct_cost_cents) || 0)
    );
    const packagingCostCents = Math.max(
      0,
      Math.round(Number(body?.packaging_cost_cents) || 0)
    );
    const deliveryPackagingCents = Math.max(
      0,
      Math.round(Number(body?.delivery_packaging_cents) || 0)
    );
    const targetProfitPct =
      body?.target_profit_pct !== null &&
      body?.target_profit_pct !== undefined &&
      body?.target_profit_pct !== ''
        ? Number(body.target_profit_pct)
        : null;

    if (!menuItemId) {
      return NextResponse.json(
        { error: 'Informe o menu_item_id do produto.' },
        { status: 400 }
      );
    }
    if (!(VALID_COST_MODES as readonly string[]).includes(costMode)) {
      return NextResponse.json(
        { error: 'Modo de custo inválido.' },
        { status: 400 }
      );
    }
    if (
      targetProfitPct !== null &&
      (!Number.isFinite(targetProfitPct) ||
        targetProfitPct < 0 ||
        targetProfitPct >= 90)
    ) {
      return NextResponse.json(
        { error: 'Meta de lucro específica deve estar entre 0% e 89%.' },
        { status: 400 }
      );
    }

    const ownedMenu = await supabase
      .from('menu_items')
      .select('id')
      .eq('account_id', accountId)
      .eq('id', menuItemId)
      .maybeSingle();

    if (ownedMenu.error) throw ownedMenu.error;
    if (!ownedMenu.data) {
      return NextResponse.json(
        { error: 'Produto do cardápio não pertence à conta atual.' },
        { status: 404 }
      );
    }

    const rawItems = Array.isArray(body?.items) ? body.items : [];
    const parsedComponents: Array<{
      component_type: CostComponentType;
      ingredient_id: string | null;
      subrecipe_id: string | null;
      child_menu_item_id: string | null;
      quantity: number;
      usage_unit: MeasurementUnit;
    }> = [];

    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const comp = raw as Record<string, unknown>;
      const cType = comp.component_type as CostComponentType;
      const qty = Number(comp.quantity);
      const unit: MeasurementUnit = isValidMeasurementUnit(comp.usage_unit)
        ? comp.usage_unit
        : 'un';

      if (
        !(VALID_COMPONENT_TYPES as readonly string[]).includes(cType) ||
        !Number.isFinite(qty) ||
        qty <= 0
      ) {
        return NextResponse.json(
          { error: 'Componente da ficha técnica inválido.' },
          { status: 400 }
        );
      }

      if (cType === 'ingredient') {
        const id =
          typeof comp.ingredient_id === 'string'
            ? comp.ingredient_id.trim()
            : '';
        if (!id) {
          return NextResponse.json(
            { error: 'Informe o insumo do componente.' },
            { status: 400 }
          );
        }
        parsedComponents.push({
          component_type: 'ingredient',
          ingredient_id: id,
          subrecipe_id: null,
          child_menu_item_id: null,
          quantity: qty,
          usage_unit: unit,
        });
      } else if (cType === 'subrecipe') {
        const id =
          typeof comp.subrecipe_id === 'string' ? comp.subrecipe_id.trim() : '';
        if (!id) {
          return NextResponse.json(
            { error: 'Informe a sub-receita do componente.' },
            { status: 400 }
          );
        }
        parsedComponents.push({
          component_type: 'subrecipe',
          ingredient_id: null,
          subrecipe_id: id,
          child_menu_item_id: null,
          quantity: qty,
          usage_unit: unit,
        });
      } else if (cType === 'child_menu_item') {
        const id =
          typeof comp.child_menu_item_id === 'string'
            ? comp.child_menu_item_id.trim()
            : '';
        if (!id || id === menuItemId) {
          return NextResponse.json(
            {
              error:
                'Um produto não pode referenciar a si mesmo como item fixo.',
            },
            { status: 400 }
          );
        }
        parsedComponents.push({
          component_type: 'child_menu_item',
          ingredient_id: null,
          subrecipe_id: null,
          child_menu_item_id: id,
          quantity: qty,
          usage_unit: 'un',
        });
      }
    }

    const ingIds = Array.from(
      new Set(
        parsedComponents
          .map((c) => c.ingredient_id)
          .filter((v): v is string => Boolean(v))
      )
    );
    const subIds = Array.from(
      new Set(
        parsedComponents
          .map((c) => c.subrecipe_id)
          .filter((v): v is string => Boolean(v))
      )
    );
    const childIds = Array.from(
      new Set(
        parsedComponents
          .map((c) => c.child_menu_item_id)
          .filter((v): v is string => Boolean(v))
      )
    );

    if (ingIds.length > 0) {
      const r = await supabase
        .from('financial_ingredients')
        .select('id')
        .eq('account_id', accountId)
        .in('id', ingIds);
      if (r.error) throw r.error;
      if ((r.data ?? []).length !== ingIds.length) {
        return NextResponse.json(
          { error: 'Insumo informado não pertence à conta.' },
          { status: 400 }
        );
      }
    }
    if (subIds.length > 0) {
      const r = await supabase
        .from('financial_subrecipes')
        .select('id')
        .eq('account_id', accountId)
        .in('id', subIds);
      if (r.error) throw r.error;
      if ((r.data ?? []).length !== subIds.length) {
        return NextResponse.json(
          { error: 'Sub-receita informada não pertence à conta.' },
          { status: 400 }
        );
      }
    }
    if (childIds.length > 0) {
      const r = await supabase
        .from('menu_items')
        .select('id')
        .eq('account_id', accountId)
        .in('id', childIds);
      if (r.error) throw r.error;
      if ((r.data ?? []).length !== childIds.length) {
        return NextResponse.json(
          { error: 'Item filho informado não pertence à conta.' },
          { status: 400 }
        );
      }
    }

    const { data: sheet, error: sheetErr } = await supabase
      .from('menu_item_cost_sheets')
      .upsert(
        {
          account_id: accountId,
          menu_item_id: menuItemId,
          cost_mode: costMode,
          direct_cost_cents: directCostCents,
          packaging_cost_cents: packagingCostCents,
          delivery_packaging_cents: deliveryPackagingCents,
          target_profit_pct: targetProfitPct,
          notes:
            typeof body?.notes === 'string' && body.notes.trim()
              ? body.notes.trim()
              : null,
        },
        { onConflict: 'account_id,menu_item_id' }
      )
      .select('*')
      .single();

    if (sheetErr) throw sheetErr;

    const delOld = await supabase
      .from('menu_item_cost_items')
      .delete()
      .eq('account_id', accountId)
      .eq('cost_sheet_id', sheet.id);
    if (delOld.error) throw delOld.error;

    if (costMode !== 'direct_cost' && parsedComponents.length > 0) {
      const insNew = await supabase.from('menu_item_cost_items').insert(
        parsedComponents.map((c) => ({
          account_id: accountId,
          cost_sheet_id: sheet.id,
          component_type: c.component_type,
          ingredient_id: c.ingredient_id,
          subrecipe_id: c.subrecipe_id,
          child_menu_item_id: c.child_menu_item_id,
          quantity: c.quantity,
          usage_unit: c.usage_unit,
        }))
      );
      if (insNew.error) throw insNew.error;
    }

    // Salva mapeamentos de external_sku e preço específico por canal (Etapa 2 Ready)
    if (Array.isArray(body?.channel_mappings)) {
      const upserts: Array<{
        account_id: string;
        menu_item_id: string;
        channel: SalesChannel;
        external_sku: string | null;
        channel_price_cents: number | null;
        is_active: boolean;
      }> = [];

      for (const rawMap of body.channel_mappings) {
        if (!rawMap || typeof rawMap !== 'object') continue;
        const m = rawMap as Record<string, unknown>;
        if (!isValidSalesChannel(m.channel)) continue;
        const extSku =
          typeof m.external_sku === 'string' && m.external_sku.trim()
            ? m.external_sku.trim()
            : null;
        const priceCents =
          m.channel_price_cents !== null &&
          m.channel_price_cents !== undefined &&
          Number(m.channel_price_cents) > 0
            ? Math.round(Number(m.channel_price_cents))
            : null;
        upserts.push({
          account_id: accountId,
          menu_item_id: menuItemId,
          channel: m.channel,
          external_sku: extSku,
          channel_price_cents: priceCents,
          is_active: true,
        });
      }

      if (upserts.length > 0) {
        const mapRes = await supabase
          .from('menu_item_channel_mappings')
          .upsert(upserts, { onConflict: 'account_id,menu_item_id,channel' });
        if (mapRes.error) {
          if (mapRes.error.code === '23505') {
            return NextResponse.json(
              {
                error:
                  'Este external_sku já está vinculado a outro produto neste mesmo canal.',
              },
              { status: 409 }
            );
          }
          throw mapRes.error;
        }
      }
    }

    const updatedCatalog = await loadAccountComputedCatalog(
      supabase,
      accountId
    );

    return NextResponse.json({
      sheet,
      computedCosts: updatedCatalog.computedCosts,
      channelMappings: updatedCatalog.channelMappings,
      activeEmpanadaSimpleAvgCmvCents:
        updatedCatalog.activeEmpanadaSimpleAvgCmvCents,
    });
  } catch (err) {
    if (isFinancialMigrationMissingError(err)) {
      return migrationPendingResponse();
    }
    return toErrorResponse(err);
  }
}
