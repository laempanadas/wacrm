// ============================================================
// /api/finance/subrecipes — Sub-receitas / Bases de Produção (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { resolveAllSubrecipes } from '@/lib/finance/cost-engine';
import {
  isFinancialMigrationMissingError,
  isValidMeasurementUnit,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';
import type {
  FinancialIngredient,
  FinancialSubrecipe,
  FinancialSubrecipeItem,
  MeasurementUnit,
} from '@/lib/finance/types';

export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin');

    const [subRes, itemsRes, ingRes] = await Promise.all([
      supabase
        .from('financial_subrecipes')
        .select('*')
        .eq('account_id', accountId)
        .is('archived_at', null)
        .order('name', { ascending: true }),
      supabase
        .from('financial_subrecipe_items')
        .select('*')
        .eq('account_id', accountId),
      supabase
        .from('financial_ingredients')
        .select('*')
        .eq('account_id', accountId),
    ]);

    if (subRes.error) {
      if (isFinancialMigrationMissingError(subRes.error)) {
        return NextResponse.json({ subrecipes: [], migrationPending: true });
      }
      throw subRes.error;
    }
    if (itemsRes.error) throw itemsRes.error;
    if (ingRes.error) throw ingRes.error;

    const ingredientsById = new Map<string, FinancialIngredient>();
    for (const row of (ingRes.data ?? []) as Record<string, unknown>[]) {
      ingredientsById.set(String(row.id), {
        id: String(row.id),
        account_id: String(row.account_id),
        name: String(row.name),
        kind: row.kind as FinancialIngredient['kind'],
        purchase_unit: row.purchase_unit as MeasurementUnit,
        purchase_qty: Number(row.purchase_qty),
        purchase_cost_cents: Number(row.purchase_cost_cents),
        yield_pct: Number(row.yield_pct),
      });
    }

    const itemsBySub = new Map<string, FinancialSubrecipeItem[]>();
    for (const row of (itemsRes.data ?? []) as Record<string, unknown>[]) {
      const sid = String(row.subrecipe_id);
      const list = itemsBySub.get(sid) ?? [];
      list.push({
        id: String(row.id),
        account_id: String(row.account_id),
        subrecipe_id: sid,
        ingredient_id: String(row.ingredient_id),
        quantity: Number(row.quantity),
        usage_unit: row.usage_unit as MeasurementUnit,
      });
      itemsBySub.set(sid, list);
    }

    const subrecipes: FinancialSubrecipe[] = (subRes.data ?? []).map(
      (row: Record<string, unknown>) => ({
        id: String(row.id),
        account_id: String(row.account_id),
        name: String(row.name),
        yield_qty: Number(row.yield_qty),
        yield_unit: row.yield_unit as MeasurementUnit,
        notes: typeof row.notes === 'string' ? row.notes : null,
        items: itemsBySub.get(String(row.id)) ?? [],
      })
    );

    const resolvedMap = resolveAllSubrecipes(subrecipes, ingredientsById);

    const enriched = subrecipes.map((s) => {
      const resolved = resolvedMap.get(s.id);
      return {
        ...s,
        batch_total_cost_cents: resolved?.batchTotalCostCents ?? 0,
        canonical_unit: resolved?.canonicalUnit ?? 'g',
        canonical_yield_qty: resolved?.canonicalYieldQty ?? 0,
        cost_per_canonical_unit_cents:
          resolved?.costPerCanonicalUnitCents ?? 0,
        warnings: resolved?.warnings ?? [],
      };
    });

    return NextResponse.json({ subrecipes: enriched, migrationPending: false });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin');

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const yieldQty = Number(body?.yield_qty);
    const yieldUnit = body?.yield_unit;
    const rawItems = Array.isArray(body?.items) ? body.items : [];

    if (!name) {
      return NextResponse.json(
        { error: 'Informe o nome da sub-receita.' },
        { status: 400 }
      );
    }
    if (!Number.isFinite(yieldQty) || yieldQty <= 0) {
      return NextResponse.json(
        { error: 'Rendimento da batelada deve ser maior que zero.' },
        { status: 400 }
      );
    }
    if (!isValidMeasurementUnit(yieldUnit)) {
      return NextResponse.json(
        { error: 'Unidade de rendimento inválida.' },
        { status: 400 }
      );
    }

    const parsedItems: Array<{
      ingredient_id: string;
      quantity: number;
      usage_unit: MeasurementUnit;
    }> = [];

    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const ingredientId =
        typeof item.ingredient_id === 'string' ? item.ingredient_id.trim() : '';
      const qty = Number(item.quantity);
      const unit = item.usage_unit;
      if (
        !ingredientId ||
        !Number.isFinite(qty) ||
        qty <= 0 ||
        !isValidMeasurementUnit(unit)
      ) {
        return NextResponse.json(
          { error: 'Um ou mais insumos da sub-receita são inválidos.' },
          { status: 400 }
        );
      }
      parsedItems.push({
        ingredient_id: ingredientId,
        quantity: qty,
        usage_unit: unit,
      });
    }

    // Valida propriedade dos insumos na mesma conta
    if (parsedItems.length > 0) {
      const ids = Array.from(new Set(parsedItems.map((i) => i.ingredient_id)));
      const owned = await supabase
        .from('financial_ingredients')
        .select('id')
        .eq('account_id', accountId)
        .in('id', ids);
      if (owned.error) {
        if (isFinancialMigrationMissingError(owned.error)) {
          return migrationPendingResponse();
        }
        throw owned.error;
      }
      if ((owned.data ?? []).length !== ids.length) {
        return NextResponse.json(
          { error: 'Insumo informado não pertence à conta atual.' },
          { status: 400 }
        );
      }
    }

    const { data: created, error: createErr } = await supabase
      .from('financial_subrecipes')
      .insert({
        account_id: accountId,
        name,
        yield_qty: yieldQty,
        yield_unit: yieldUnit,
        notes:
          typeof body?.notes === 'string' && body.notes.trim()
            ? body.notes.trim()
            : null,
      })
      .select('*')
      .single();

    if (createErr) {
      if (isFinancialMigrationMissingError(createErr)) {
        return migrationPendingResponse();
      }
      throw createErr;
    }

    if (parsedItems.length > 0) {
      const { error: itemsErr } = await supabase
        .from('financial_subrecipe_items')
        .insert(
          parsedItems.map((i) => ({
            account_id: accountId,
            subrecipe_id: created.id,
            ingredient_id: i.ingredient_id,
            quantity: i.quantity,
            usage_unit: i.usage_unit,
          }))
        );
      if (itemsErr) throw itemsErr;
    }

    return NextResponse.json({ subrecipe: created }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
