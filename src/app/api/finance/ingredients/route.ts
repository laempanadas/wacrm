// ============================================================
// /api/finance/ingredients — Catálogo de Insumos, Embalagens e Revenda (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { computeIngredientCostPerCanonicalUnitCents } from '@/lib/finance/cost-engine';
import { getCanonicalUnit } from '@/lib/finance/money';
import {
  isFinancialMigrationMissingError,
  isValidMeasurementUnit,
  migrationPendingResponse,
  VALID_INGREDIENT_KINDS,
} from '@/lib/finance/server-helpers';
import type { FinancialIngredient, IngredientKind } from '@/lib/finance/types';

export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin');

    const { data, error } = await supabase
      .from('financial_ingredients')
      .select('*')
      .eq('account_id', accountId)
      .is('archived_at', null)
      .order('kind', { ascending: true })
      .order('name', { ascending: true });

    if (error) {
      if (isFinancialMigrationMissingError(error)) {
        return NextResponse.json({ ingredients: [], migrationPending: true });
      }
      throw error;
    }

    const ingredients = (data ?? []).map((row: Record<string, unknown>) => {
      const ing: FinancialIngredient = {
        id: String(row.id),
        account_id: String(row.account_id),
        name: String(row.name),
        kind: (row.kind as IngredientKind) ?? 'ingredient',
        purchase_unit: row.purchase_unit as FinancialIngredient['purchase_unit'],
        purchase_qty: Number(row.purchase_qty),
        purchase_cost_cents: Number(row.purchase_cost_cents),
        yield_pct: Number(row.yield_pct),
        supplier: typeof row.supplier === 'string' ? row.supplier : null,
        notes: typeof row.notes === 'string' ? row.notes : null,
        created_at: String(row.created_at ?? ''),
        updated_at: String(row.updated_at ?? ''),
      };
      return {
        ...ing,
        canonical_unit: getCanonicalUnit(ing.purchase_unit),
        net_cost_per_canonical_unit_cents:
          computeIngredientCostPerCanonicalUnitCents(ing),
      };
    });

    return NextResponse.json({ ingredients, migrationPending: false });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const kind = (body?.kind as IngredientKind) ?? 'ingredient';
    const purchaseUnit = body?.purchase_unit;
    const purchaseQty = Number(body?.purchase_qty);
    const purchaseCostCents = Math.round(Number(body?.purchase_cost_cents));
    const yieldPct =
      body?.yield_pct !== undefined ? Number(body.yield_pct) : 100;

    if (!name) {
      return NextResponse.json(
        { error: 'Informe o nome do insumo ou embalagem.' },
        { status: 400 }
      );
    }
    if (!(VALID_INGREDIENT_KINDS as readonly string[]).includes(kind)) {
      return NextResponse.json(
        { error: 'Tipo deve ser "ingredient", "packaging" ou "resale".' },
        { status: 400 }
      );
    }
    if (!isValidMeasurementUnit(purchaseUnit)) {
      return NextResponse.json(
        { error: 'Unidade de compra inválida (use kg, g, l, ml ou un).' },
        { status: 400 }
      );
    }
    if (!Number.isFinite(purchaseQty) || purchaseQty <= 0) {
      return NextResponse.json(
        { error: 'Quantidade da embalagem comprada deve ser maior que zero.' },
        { status: 400 }
      );
    }
    if (!Number.isFinite(purchaseCostCents) || purchaseCostCents < 0) {
      return NextResponse.json(
        { error: 'Custo de compra inválido.' },
        { status: 400 }
      );
    }
    if (!Number.isFinite(yieldPct) || yieldPct <= 0 || yieldPct > 100) {
      return NextResponse.json(
        { error: 'Aproveitamento (%) deve estar entre 1% e 100%.' },
        { status: 400 }
      );
    }

    const { data, error } = await supabase
      .from('financial_ingredients')
      .insert({
        account_id: accountId,
        name,
        kind,
        purchase_unit: purchaseUnit,
        purchase_qty: purchaseQty,
        purchase_cost_cents: purchaseCostCents,
        yield_pct: yieldPct,
        supplier:
          typeof body?.supplier === 'string' && body.supplier.trim()
            ? body.supplier.trim()
            : null,
        notes:
          typeof body?.notes === 'string' && body.notes.trim()
            ? body.notes.trim()
            : null,
      })
      .select('*')
      .single();

    if (error) {
      if (isFinancialMigrationMissingError(error)) {
        return migrationPendingResponse();
      }
      throw error;
    }

    // Registra histórico inicial de preço
    await supabase.from('financial_ingredient_price_history').insert({
      account_id: accountId,
      ingredient_id: data.id,
      previous_cost_cents: purchaseCostCents,
      new_cost_cents: purchaseCostCents,
      purchase_qty: purchaseQty,
      purchase_unit: purchaseUnit,
      changed_by: userId,
    });

    return NextResponse.json({ ingredient: data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
