// ============================================================
// /api/finance/settlements — Repasses e Conciliação Bancária Multi-Canal (Admin+)
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  ensureAccountFinancialSeeded,
  isFinancialMigrationMissingError,
  isValidIsoDate,
  isValidSalesChannel,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';
import type { SettlementStatus, SettlementType } from '@/lib/finance/types';

const VALID_TYPES: readonly SettlementType[] = [
  'REPASSE',
  'REGISTRO_RECEBIVEIS',
  'BOLETO',
  'MANUAL',
] as const;

const VALID_STATUSES: readonly SettlementStatus[] = [
  'SCHEDULED',
  'PAID',
  'FAILED',
] as const;

export async function GET(request: NextRequest) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);

    if (seedState.migrationPending) {
      return NextResponse.json({ settlements: [], migrationPending: true });
    }

    const channel = request.nextUrl.searchParams.get('channel');

    let query = supabase
      .from('financial_settlements')
      .select('*')
      .eq('account_id', accountId)
      .order('original_payment_date', { ascending: false })
      .limit(200);

    if (channel && isValidSalesChannel(channel)) {
      query = query.eq('channel', channel);
    }

    const { data, error } = await query;
    if (error) {
      if (isFinancialMigrationMissingError(error)) {
        return NextResponse.json({ settlements: [], migrationPending: true });
      }
      throw error;
    }

    return NextResponse.json({
      settlements: data ?? [],
      migrationPending: false,
    });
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

    const channel = body?.channel;
    const settlementType = (body?.settlement_type as SettlementType) ?? 'REPASSE';
    const amountCents = Math.round(Number(body?.amount_cents) || 0);
    const originalDate =
      typeof body?.original_payment_date === 'string'
        ? body.original_payment_date.trim()
        : '';
    const status = (body?.status as SettlementStatus) ?? 'SCHEDULED';

    if (!isValidSalesChannel(channel)) {
      return NextResponse.json({ error: 'Canal inválido.' }, { status: 400 });
    }
    if (!(VALID_TYPES as readonly string[]).includes(settlementType)) {
      return NextResponse.json(
        { error: 'Tipo de repasse inválido.' },
        { status: 400 }
      );
    }
    if (!(VALID_STATUSES as readonly string[]).includes(status)) {
      return NextResponse.json({ error: 'Status inválido.' }, { status: 400 });
    }
    if (!isValidIsoDate(originalDate) || amountCents === 0) {
      return NextResponse.json(
        { error: 'Informe data prevista e valor válido do repasse.' },
        { status: 400 }
      );
    }

    const extId =
      typeof body?.external_settlement_id === 'string' &&
      body.external_settlement_id.trim()
        ? body.external_settlement_id.trim()
        : `MAN-${Date.now()}`;

    const paymentDate =
      status === 'PAID'
        ? typeof body?.payment_date === 'string' &&
          isValidIsoDate(body.payment_date)
          ? body.payment_date.trim()
          : originalDate
        : null;

    const { data, error } = await supabase
      .from('financial_settlements')
      .upsert(
        {
          account_id: accountId,
          channel,
          external_settlement_id: extId,
          settlement_type: settlementType,
          amount_cents: amountCents,
          original_payment_date: originalDate,
          payment_date: paymentDate,
          status,
          notes:
            typeof body?.notes === 'string' && body.notes.trim()
              ? body.notes.trim()
              : null,
        },
        { onConflict: 'account_id,channel,external_settlement_id' }
      )
      .select('*')
      .single();

    if (error) throw error;

    return NextResponse.json({ settlement: data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    const status = body?.status as SettlementStatus;

    if (!id || !(VALID_STATUSES as readonly string[]).includes(status)) {
      return NextResponse.json(
        { error: 'Informe id e status válido (SCHEDULED, PAID ou FAILED).' },
        { status: 400 }
      );
    }

    const paymentDate =
      status === 'PAID'
        ? typeof body?.payment_date === 'string' &&
          isValidIsoDate(body.payment_date)
          ? body.payment_date.trim()
          : new Date().toISOString().slice(0, 10)
        : null;

    const { data, error } = await supabase
      .from('financial_settlements')
      .update({ status, payment_date: paymentDate })
      .eq('account_id', accountId)
      .eq('id', id)
      .select('*')
      .maybeSingle();

    if (error) {
      if (isFinancialMigrationMissingError(error)) {
        return migrationPendingResponse();
      }
      throw error;
    }
    if (!data) {
      return NextResponse.json(
        { error: 'Repasse não encontrado.' },
        { status: 404 }
      );
    }

    return NextResponse.json({ settlement: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
