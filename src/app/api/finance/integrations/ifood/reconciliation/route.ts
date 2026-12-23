// ============================================================
// /api/finance/integrations/ifood/reconciliation — Conciliação On-Demand v3.0 (Admin+)
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  ensureAccountFinancialSeeded,
  isFinancialMigrationMissingError,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';
import { IfoodApiError } from '@/lib/integrations/channels/ifood-financial-connector';
import {
  checkIfoodOnDemandReconciliation,
  IfoodCredentialsMissingError,
  triggerIfoodOnDemandReconciliation,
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
    const competenceMonth =
      typeof body?.competence_month === 'string'
        ? body.competence_month.trim()
        : '';
    const homologationMode = body?.homologation_mode === true;

    if (!/^\d{4}-\d{2}$/.test(competenceMonth)) {
      return NextResponse.json(
        { error: 'Informe competence_month no formato YYYY-MM (ex: 2026-12).' },
        { status: 400 }
      );
    }

    const reconciliation = await triggerIfoodOnDemandReconciliation(
      supabase,
      accountId,
      competenceMonth,
      { homologationMode }
    );

    return NextResponse.json({ reconciliation });
  } catch (err) {
    if (isFinancialMigrationMissingError(err)) {
      return migrationPendingResponse();
    }
    if (err instanceof IfoodCredentialsMissingError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof IfoodApiError) {
      return NextResponse.json(
        { error: err.message, upstreamStatus: err.status },
        { status: 502 }
      );
    }
    return toErrorResponse(err);
  }
}

export async function GET(request: NextRequest) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);
    if (seedState.migrationPending) {
      return migrationPendingResponse();
    }

    const requestId =
      request.nextUrl.searchParams.get('requestId')?.trim() ?? '';
    const homologationMode =
      request.nextUrl.searchParams.get('homologation') === 'true';
    if (!requestId) {
      return NextResponse.json(
        { error: 'Informe o parâmetro requestId.' },
        { status: 400 }
      );
    }

    const reconciliation = await checkIfoodOnDemandReconciliation(
      supabase,
      accountId,
      requestId,
      { homologationMode }
    );

    return NextResponse.json({ reconciliation });
  } catch (err) {
    if (isFinancialMigrationMissingError(err)) {
      return migrationPendingResponse();
    }
    if (err instanceof IfoodCredentialsMissingError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof IfoodApiError) {
      return NextResponse.json(
        { error: err.message, upstreamStatus: err.status },
        { status: 502 }
      );
    }
    return toErrorResponse(err);
  }
}
