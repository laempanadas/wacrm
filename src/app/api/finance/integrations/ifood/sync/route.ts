// ============================================================
// POST /api/finance/integrations/ifood/sync — Sincroniza iFood Financial v3.0 + CMV Order v1.0 (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  ensureAccountFinancialSeeded,
  isFinancialMigrationMissingError,
  isValidIsoDate,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';
import { IfoodApiError } from '@/lib/integrations/channels/ifood-financial-connector';
import {
  IfoodCredentialsMissingError,
  syncIfoodAccountPeriod,
} from '@/lib/integrations/channels/ifood-sync-service';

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

    const beginDate =
      typeof body?.begin_date === 'string' ? body.begin_date.trim() : '';
    const endDate =
      typeof body?.end_date === 'string' ? body.end_date.trim() : '';
    const enrichCmv = body?.enrich_cmv !== false;
    const homologationMode = body?.homologation_mode === true;

    if (!isValidIsoDate(beginDate) || !isValidIsoDate(endDate)) {
      return NextResponse.json(
        { error: 'Informe begin_date e end_date válidos (YYYY-MM-DD).' },
        { status: 400 }
      );
    }
    if (endDate < beginDate) {
      return NextResponse.json(
        { error: 'A data final não pode ser anterior à data inicial.' },
        { status: 400 }
      );
    }

    const summary = await syncIfoodAccountPeriod(supabase, {
      accountId,
      beginDate,
      endDate,
      enrichOrderItemsCmv: enrichCmv,
      homologationMode,
    });

    return NextResponse.json({ ok: true, summary });
  } catch (err) {
    if (isFinancialMigrationMissingError(err)) {
      return migrationPendingResponse();
    }
    if (err instanceof IfoodCredentialsMissingError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof IfoodApiError) {
      return NextResponse.json(
        {
          error: err.message,
          upstreamStatus: err.status,
          diagnosticCode: err.diagnosticCode,
        },
        { status: err.status >= 400 && err.status < 500 ? 400 : 502 }
      );
    }
    return toErrorResponse(err);
  }
}
