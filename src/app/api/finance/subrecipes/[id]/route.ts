// ============================================================
// /api/finance/subrecipes/[id] — Atualização completa e Arquivamento de Sub-receita
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  isFinancialMigrationMissingError,
  isValidMeasurementUnit,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';
import type { MeasurementUnit } from '@/lib/finance/types';

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { supabase, accountId } = await requireRole('admin');

    const existing = await supabase
      .from('financial_subrecipes')
      .select('id')
      .eq('account_id', accountId)
      .eq('id', id)
      .maybeSingle();

    if (existing.error) {
      if (isFinancialMigrationMissingError(existing.error)) {
        return migrationPendingResponse();
      }
      throw existing.error;
    }
    if (!existing.data) {
      return NextResponse.json(
        { error: 'Sub-receita não encontrada.' },
        { status: 404 }
      );
    }

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const yieldQty = Number(body?.yield_qty);
    const yieldUnit = body?.yield_unit;
    const rawItems = Array.isArray(body?.items) ? body.items : [];

    if (!name || !Number.isFinite(yieldQty) || yieldQty <= 0 || !isValidMeasurementUnit(yieldUnit)) {
      return NextResponse.json(
        { error: 'Preencha nome, rendimento e unidade válidos.' },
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
          { error: 'Componente inválido na sub-receita.' },
          { status: 400 }
        );
      }
      parsedItems.push({
        ingredient_id: ingredientId,
        quantity: qty,
        usage_unit: unit,
      });
    }

    if (parsedItems.length > 0) {
      const ids = Array.from(new Set(parsedItems.map((i) => i.ingredient_id)));
      const owned = await supabase
        .from('financial_ingredients')
        .select('id')
        .eq('account_id', accountId)
        .in('id', ids);
      if (owned.error) throw owned.error;
      if ((owned.data ?? []).length !== ids.length) {
        return NextResponse.json(
          { error: 'Insumo não pertence à conta atual.' },
          { status: 400 }
        );
      }
    }

    const { data: updated, error: updErr } = await supabase
      .from('financial_subrecipes')
      .update({
        name,
        yield_qty: yieldQty,
        yield_unit: yieldUnit,
        notes:
          typeof body?.notes === 'string' && body.notes.trim()
            ? body.notes.trim()
            : null,
      })
      .eq('account_id', accountId)
      .eq('id', id)
      .select('*')
      .single();

    if (updErr) throw updErr;

    const delItems = await supabase
      .from('financial_subrecipe_items')
      .delete()
      .eq('account_id', accountId)
      .eq('subrecipe_id', id);
    if (delItems.error) throw delItems.error;

    if (parsedItems.length > 0) {
      const insItems = await supabase.from('financial_subrecipe_items').insert(
        parsedItems.map((i) => ({
          account_id: accountId,
          subrecipe_id: id,
          ingredient_id: i.ingredient_id,
          quantity: i.quantity,
          usage_unit: i.usage_unit,
        }))
      );
      if (insItems.error) throw insItems.error;
    }

    return NextResponse.json({ subrecipe: updated });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { supabase, accountId } = await requireRole('admin');

    const del = await supabase
      .from('financial_subrecipes')
      .delete()
      .eq('account_id', accountId)
      .eq('id', id);

    if (del.error) {
      if (isFinancialMigrationMissingError(del.error)) {
        return migrationPendingResponse();
      }
      if (del.error.code === '23503') {
        const archived = await supabase
          .from('financial_subrecipes')
          .update({ archived_at: new Date().toISOString() })
          .eq('account_id', accountId)
          .eq('id', id);
        if (archived.error) throw archived.error;
        return NextResponse.json({ ok: true, archived: true });
      }
      throw del.error;
    }

    return NextResponse.json({ ok: true, archived: false });
  } catch (err) {
    return toErrorResponse(err);
  }
}
