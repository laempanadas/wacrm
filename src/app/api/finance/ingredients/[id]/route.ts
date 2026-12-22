// ============================================================
// /api/finance/ingredients/[id] — Atualização (com histórico de preço) e Arquivamento
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  isFinancialMigrationMissingError,
  isValidMeasurementUnit,
  migrationPendingResponse,
  VALID_INGREDIENT_KINDS,
} from '@/lib/finance/server-helpers';
import type { IngredientKind } from '@/lib/finance/types';

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { supabase, accountId, userId } = await requireRole('admin');

    const existing = await supabase
      .from('financial_ingredients')
      .select('*')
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
        { error: 'Insumo não encontrado.' },
        { status: 404 }
      );
    }

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body) {
      return NextResponse.json({ error: 'Payload inválido.' }, { status: 400 });
    }

    const patch: Record<string, unknown> = {};

    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) {
        return NextResponse.json({ error: 'Nome inválido.' }, { status: 400 });
      }
      patch.name = name;
    }

    if (body.kind !== undefined) {
      if (!(VALID_INGREDIENT_KINDS as readonly string[]).includes(String(body.kind))) {
        return NextResponse.json({ error: 'Tipo inválido.' }, { status: 400 });
      }
      patch.kind = body.kind as IngredientKind;
    }

    if (body.purchase_unit !== undefined) {
      if (!isValidMeasurementUnit(body.purchase_unit)) {
        return NextResponse.json(
          { error: 'Unidade inválida.' },
          { status: 400 }
        );
      }
      patch.purchase_unit = body.purchase_unit;
    }

    if (body.purchase_qty !== undefined) {
      const q = Number(body.purchase_qty);
      if (!Number.isFinite(q) || q <= 0) {
        return NextResponse.json(
          { error: 'Quantidade deve ser maior que zero.' },
          { status: 400 }
        );
      }
      patch.purchase_qty = q;
    }

    if (body.purchase_cost_cents !== undefined) {
      const c = Math.round(Number(body.purchase_cost_cents));
      if (!Number.isFinite(c) || c < 0) {
        return NextResponse.json(
          { error: 'Custo inválido.' },
          { status: 400 }
        );
      }
      patch.purchase_cost_cents = c;
    }

    if (body.yield_pct !== undefined) {
      const y = Number(body.yield_pct);
      if (!Number.isFinite(y) || y <= 0 || y > 100) {
        return NextResponse.json(
          { error: 'Aproveitamento deve estar entre 1% e 100%.' },
          { status: 400 }
        );
      }
      patch.yield_pct = y;
    }

    if (body.supplier !== undefined) {
      patch.supplier =
        typeof body.supplier === 'string' && body.supplier.trim()
          ? body.supplier.trim()
          : null;
    }

    if (body.notes !== undefined) {
      patch.notes =
        typeof body.notes === 'string' && body.notes.trim()
          ? body.notes.trim()
          : null;
    }

    const { data, error } = await supabase
      .from('financial_ingredients')
      .update(patch)
      .eq('account_id', accountId)
      .eq('id', id)
      .select('*')
      .single();

    if (error) throw error;

    const prevCost = Number(existing.data.purchase_cost_cents);
    const newCost = Number(data.purchase_cost_cents);
    if (prevCost !== newCost) {
      await supabase.from('financial_ingredient_price_history').insert({
        account_id: accountId,
        ingredient_id: id,
        previous_cost_cents: prevCost,
        new_cost_cents: newCost,
        purchase_qty: Number(data.purchase_qty),
        purchase_unit: String(data.purchase_unit),
        changed_by: userId,
      });
    }

    return NextResponse.json({ ingredient: data });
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

    // Tenta remoção física; se estiver vinculado a sub-receita/ficha técnica (FK RESTRICT), arquiva
    const del = await supabase
      .from('financial_ingredients')
      .delete()
      .eq('account_id', accountId)
      .eq('id', id);

    if (del.error) {
      if (isFinancialMigrationMissingError(del.error)) {
        return migrationPendingResponse();
      }
      if (del.error.code === '23503') {
        const archived = await supabase
          .from('financial_ingredients')
          .update({ archived_at: new Date().toISOString() })
          .eq('account_id', accountId)
          .eq('id', id)
          .select('id')
          .maybeSingle();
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
