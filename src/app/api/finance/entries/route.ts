// ============================================================
// /api/finance/entries — Contas a Pagar, Contas a Receber e Compras de Insumos (Admin+)
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  ensureAccountFinancialSeeded,
  isFinancialMigrationMissingError,
  isValidIsoDate,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';
import type {
  FinancialEntryStatus,
  FinancialRecurrence,
} from '@/lib/finance/types';

const VALID_STATUSES: readonly FinancialEntryStatus[] = [
  'pending',
  'paid',
  'cancelled',
] as const;

const VALID_RECURRENCES: readonly FinancialRecurrence[] = [
  'none',
  'weekly',
  'monthly',
] as const;

export async function GET(request: NextRequest) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);

    if (seedState.migrationPending) {
      return NextResponse.json({ entries: [], migrationPending: true });
    }

    const sp = request.nextUrl.searchParams;
    const start = sp.get('start');
    const end = sp.get('end');
    const status = sp.get('status');
    const direction = sp.get('direction');

    let query = supabase
      .from('financial_entries')
      .select('*')
      .eq('account_id', accountId)
      .order('due_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(500);

    if (start && isValidIsoDate(start)) {
      query = query.gte('competence_date', start);
    }
    if (end && isValidIsoDate(end)) {
      query = query.lte('competence_date', end);
    }
    if (status && (VALID_STATUSES as readonly string[]).includes(status)) {
      query = query.eq('status', status);
    }
    if (direction === 'inflow' || direction === 'outflow') {
      query = query.eq('direction', direction);
    }

    const { data, error } = await query;
    if (error) {
      if (isFinancialMigrationMissingError(error)) {
        return NextResponse.json({ entries: [], migrationPending: true });
      }
      throw error;
    }

    return NextResponse.json({
      entries: data ?? [],
      migrationPending: false,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);
    if (seedState.migrationPending) {
      return migrationPendingResponse();
    }

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    const categoryId =
      typeof body?.category_id === 'string' ? body.category_id.trim() : '';
    const description =
      typeof body?.description === 'string' ? body.description.trim() : '';
    const amountCents = Math.round(Number(body?.amount_cents));
    const competenceDate =
      typeof body?.competence_date === 'string'
        ? body.competence_date.trim()
        : '';
    const dueDate =
      typeof body?.due_date === 'string'
        ? body.due_date.trim()
        : competenceDate;
    const status: FinancialEntryStatus =
      body?.status &&
      (VALID_STATUSES as readonly string[]).includes(String(body.status))
        ? (body.status as FinancialEntryStatus)
        : 'pending';
    const recurrence: FinancialRecurrence =
      body?.recurrence &&
      (VALID_RECURRENCES as readonly string[]).includes(
        String(body.recurrence)
      )
        ? (body.recurrence as FinancialRecurrence)
        : 'none';

    if (!categoryId || !description) {
      return NextResponse.json(
        { error: 'Informe a categoria do plano de contas e a descrição.' },
        { status: 400 }
      );
    }
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      return NextResponse.json(
        { error: 'O valor do lançamento deve ser maior que zero.' },
        { status: 400 }
      );
    }
    if (!isValidIsoDate(competenceDate) || !isValidIsoDate(dueDate)) {
      return NextResponse.json(
        { error: 'Informe datas válidas no formato YYYY-MM-DD.' },
        { status: 400 }
      );
    }

    const rawPaidDate =
      typeof body?.paid_date === 'string' && body.paid_date.trim()
        ? body.paid_date.trim()
        : null;
    const paidDate =
      status === 'paid'
        ? rawPaidDate && isValidIsoDate(rawPaidDate)
          ? rawPaidDate
          : dueDate
        : null;

    // Verifica categoria na conta e herda a direção (inflow / outflow)
    const catRes = await supabase
      .from('financial_categories')
      .select('id, direction')
      .eq('account_id', accountId)
      .eq('id', categoryId)
      .maybeSingle();

    if (catRes.error) throw catRes.error;
    if (!catRes.data) {
      return NextResponse.json(
        { error: 'Categoria financeira não encontrada na conta.' },
        { status: 400 }
      );
    }

    const direction =
      body?.direction === 'inflow' || body?.direction === 'outflow'
        ? body.direction
        : (catRes.data.direction as 'inflow' | 'outflow');

    const { data, error } = await supabase
      .from('financial_entries')
      .insert({
        account_id: accountId,
        category_id: categoryId,
        direction,
        status,
        description,
        counterparty:
          typeof body?.counterparty === 'string' && body.counterparty.trim()
            ? body.counterparty.trim()
            : null,
        amount_cents: amountCents,
        competence_date: competenceDate,
        due_date: dueDate,
        paid_date: paidDate,
        payment_method:
          typeof body?.payment_method === 'string' && body.payment_method.trim()
            ? body.payment_method.trim()
            : null,
        recurrence,
        notes:
          typeof body?.notes === 'string' && body.notes.trim()
            ? body.notes.trim()
            : null,
        created_by: userId,
      })
      .select('*')
      .single();

    if (error) {
      if (isFinancialMigrationMissingError(error)) {
        return migrationPendingResponse();
      }
      throw error;
    }

    return NextResponse.json({ entry: data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
