// ============================================================
// /api/finance/entries/[id] — Baixa de Pagamento, Edição e Exclusão de Lançamento
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  isFinancialMigrationMissingError,
  isValidIsoDate,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { supabase, accountId } = await requireRole('admin');

    const existing = await supabase
      .from('financial_entries')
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
        { error: 'Lançamento financeiro não encontrado.' },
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

    if (body.description !== undefined) {
      const desc =
        typeof body.description === 'string' ? body.description.trim() : '';
      if (!desc) {
        return NextResponse.json(
          { error: 'Descrição inválida.' },
          { status: 400 }
        );
      }
      patch.description = desc;
    }

    if (body.amount_cents !== undefined) {
      const amt = Math.round(Number(body.amount_cents));
      if (!Number.isFinite(amt) || amt <= 0) {
        return NextResponse.json({ error: 'Valor inválido.' }, { status: 400 });
      }
      patch.amount_cents = amt;
    }

    if (body.category_id !== undefined) {
      const catId =
        typeof body.category_id === 'string' ? body.category_id.trim() : '';
      const cat = await supabase
        .from('financial_categories')
        .select('id, direction')
        .eq('account_id', accountId)
        .eq('id', catId)
        .maybeSingle();
      if (cat.error) throw cat.error;
      if (!cat.data) {
        return NextResponse.json(
          { error: 'Categoria inválida.' },
          { status: 400 }
        );
      }
      patch.category_id = catId;
      patch.direction = cat.data.direction;
    }

    if (body.competence_date !== undefined) {
      if (!isValidIsoDate(body.competence_date)) {
        return NextResponse.json(
          { error: 'Data de competência inválida.' },
          { status: 400 }
        );
      }
      patch.competence_date = body.competence_date.trim();
    }

    if (body.due_date !== undefined) {
      if (!isValidIsoDate(body.due_date)) {
        return NextResponse.json(
          { error: 'Data de vencimento inválida.' },
          { status: 400 }
        );
      }
      patch.due_date = body.due_date.trim();
    }

    if (body.counterparty !== undefined) {
      patch.counterparty =
        typeof body.counterparty === 'string' && body.counterparty.trim()
          ? body.counterparty.trim()
          : null;
    }

    if (body.payment_method !== undefined) {
      patch.payment_method =
        typeof body.payment_method === 'string' && body.payment_method.trim()
          ? body.payment_method.trim()
          : null;
    }

    if (body.recurrence !== undefined) {
      if (!['none', 'weekly', 'monthly'].includes(String(body.recurrence))) {
        return NextResponse.json(
          { error: 'Recorrência inválida.' },
          { status: 400 }
        );
      }
      patch.recurrence = body.recurrence;
    }

    if (body.notes !== undefined) {
      patch.notes =
        typeof body.notes === 'string' && body.notes.trim()
          ? body.notes.trim()
          : null;
    }

    if (body.status !== undefined) {
      if (!['pending', 'paid', 'cancelled'].includes(String(body.status))) {
        return NextResponse.json(
          { error: 'Status inválido.' },
          { status: 400 }
        );
      }
      patch.status = body.status;
      if (body.status === 'paid') {
        const providedPaid =
          typeof body.paid_date === 'string' && isValidIsoDate(body.paid_date)
            ? body.paid_date.trim()
            : typeof existing.data.paid_date === 'string' &&
                isValidIsoDate(existing.data.paid_date)
              ? existing.data.paid_date
              : new Date().toISOString().slice(0, 10);
        patch.paid_date = providedPaid;
      } else {
        patch.paid_date = null;
      }
    } else if (body.paid_date !== undefined) {
      if (body.paid_date === null || body.paid_date === '') {
        if (existing.data.status === 'paid') {
          return NextResponse.json(
            { error: 'Lançamentos pagos exigem data de pagamento.' },
            { status: 400 }
          );
        }
        patch.paid_date = null;
      } else if (isValidIsoDate(body.paid_date)) {
        patch.paid_date = body.paid_date.trim();
      } else {
        return NextResponse.json(
          { error: 'Data de pagamento inválida.' },
          { status: 400 }
        );
      }
    }

    const { data, error } = await supabase
      .from('financial_entries')
      .update(patch)
      .eq('account_id', accountId)
      .eq('id', id)
      .select('*')
      .single();

    if (error) throw error;

    return NextResponse.json({ entry: data });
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

    const { error } = await supabase
      .from('financial_entries')
      .delete()
      .eq('account_id', accountId)
      .eq('id', id);

    if (error) {
      if (isFinancialMigrationMissingError(error)) {
        return migrationPendingResponse();
      }
      throw error;
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
