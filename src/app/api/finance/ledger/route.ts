// ============================================================
// /api/finance/ledger — Eventos do Ledger Multi-Canal + Fechamento Manual & Importação CSV (Admin+)
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { loadAccountComputedCatalog } from '@/lib/finance/order-snapshot';
import {
  ensureAccountFinancialSeeded,
  isFinancialMigrationMissingError,
  isValidIsoDate,
  isValidSalesChannel,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';
import {
  buildLedgerEventsFromManualClosing,
  parseChannelFinancialCsv,
} from '@/lib/integrations/channels/manual-csv-importer';

export async function GET(request: NextRequest) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);

    if (seedState.migrationPending) {
      return NextResponse.json({ events: [], migrationPending: true });
    }

    const sp = request.nextUrl.searchParams;
    const start = sp.get('start');
    const end = sp.get('end');
    const channel = sp.get('channel');

    let query = supabase
      .from('financial_ledger_events')
      .select('*')
      .eq('account_id', accountId)
      .order('competence_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(400);

    if (start && isValidIsoDate(start)) {
      query = query.gte('competence_date', start);
    }
    if (end && isValidIsoDate(end)) {
      query = query.lte('competence_date', end);
    }
    if (channel && isValidSalesChannel(channel)) {
      query = query.eq('channel', channel);
    }

    const { data, error } = await query;
    if (error) {
      if (isFinancialMigrationMissingError(error)) {
        return NextResponse.json({ events: [], migrationPending: true });
      }
      throw error;
    }

    return NextResponse.json({
      events: data ?? [],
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

    if (!body) {
      return NextResponse.json({ error: 'Payload inválido.' }, { status: 400 });
    }

    const mode = body.mode === 'csv' ? 'csv' : 'manual_closing';

    if (mode === 'csv') {
      const csvText = typeof body.csv_text === 'string' ? body.csv_text : '';
      const defaultChannel = isValidSalesChannel(body.channel)
        ? body.channel
        : 'IFOOD';

      if (!csvText.trim()) {
        return NextResponse.json(
          { error: 'Cole ou selecione um arquivo CSV válido.' },
          { status: 400 }
        );
      }

      const catalog = await loadAccountComputedCatalog(supabase, accountId);
      const parsed = parseChannelFinancialCsv({
        accountId,
        defaultChannel,
        csvText,
        computedCatalogCosts: catalog.computedCosts,
        channelMappings: catalog.channelMappings,
      });

      if (parsed.events.length === 0) {
        return NextResponse.json(
          {
            error:
              parsed.errors[0] ||
              'Nenhum evento válido encontrado nas linhas do CSV.',
            details: parsed.errors,
          },
          { status: 400 }
        );
      }

      const ins = await supabase
        .from('financial_ledger_events')
        .upsert(parsed.events, {
          onConflict: 'account_id,channel,external_event_id',
        });

      if (ins.error) {
        if (isFinancialMigrationMissingError(ins.error)) {
          return migrationPendingResponse();
        }
        throw ins.error;
      }

      return NextResponse.json(
        {
          importedEventsCount: parsed.events.length,
          warnings: parsed.errors,
        },
        { status: 201 }
      );
    }

    // Modo Fechamento Manual consolidado de Canal (iFood / Keeta / 99Food / outros)
    const channel = body.channel;
    const competenceDate =
      typeof body.competence_date === 'string'
        ? body.competence_date.trim()
        : '';
    const grossSalesCents = Math.round(Number(body.gross_sales_cents) || 0);

    if (!isValidSalesChannel(channel)) {
      return NextResponse.json({ error: 'Canal inválido.' }, { status: 400 });
    }
    if (!isValidIsoDate(competenceDate)) {
      return NextResponse.json(
        { error: 'Data de competência inválida.' },
        { status: 400 }
      );
    }
    if (grossSalesCents <= 0) {
      return NextResponse.json(
        { error: 'O faturamento bruto do fechamento deve ser maior que zero.' },
        { status: 400 }
      );
    }

    const expectedSettlementDate =
      typeof body.expected_settlement_date === 'string' &&
      isValidIsoDate(body.expected_settlement_date)
        ? body.expected_settlement_date.trim()
        : competenceDate;

    const built = buildLedgerEventsFromManualClosing({
      accountId,
      channel,
      competenceDate,
      expectedSettlementDate,
      referenceLabel:
        typeof body.reference_label === 'string' && body.reference_label.trim()
          ? body.reference_label.trim()
          : undefined,
      grossSalesCents,
      cancellationsAndDiscountsCents: Math.max(
        0,
        Math.round(Number(body.cancellations_cents) || 0)
      ),
      commissionCents: Math.max(
        0,
        Math.round(Number(body.commission_cents) || 0)
      ),
      paymentFeeCents: Math.max(
        0,
        Math.round(Number(body.payment_fee_cents) || 0)
      ),
      deliveryFeeCents: Math.max(
        0,
        Math.round(Number(body.delivery_fee_cents) || 0)
      ),
      anticipationFeeCents: Math.max(
        0,
        Math.round(Number(body.anticipation_fee_cents) || 0)
      ),
      cmvCents: Math.max(0, Math.round(Number(body.cmv_cents) || 0)),
      createSettlement: body.create_settlement !== false,
      settlementStatus: body.settlement_status === 'PAID' ? 'PAID' : 'SCHEDULED',
    });

    const insEvents = await supabase
      .from('financial_ledger_events')
      .upsert(built.events, {
        onConflict: 'account_id,channel,external_event_id',
      });
    if (insEvents.error) throw insEvents.error;

    if (built.settlement) {
      const insSettle = await supabase
        .from('financial_settlements')
        .upsert(built.settlement, {
          onConflict: 'account_id,channel,external_settlement_id',
        });
      if (insSettle.error) throw insSettle.error;
    }

    return NextResponse.json(
      {
        createdEventsCount: built.events.length,
        settlementCreated: Boolean(built.settlement),
      },
      { status: 201 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
