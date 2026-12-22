// ============================================================
// POST /api/finance/integrations/ifood/test-connection — Valida OAuth2 iFood (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  ensureAccountFinancialSeeded,
  isFinancialMigrationMissingError,
  migrationPendingResponse,
} from '@/lib/finance/server-helpers';
import { IfoodApiError } from '@/lib/integrations/channels/ifood-financial-connector';
import {
  IfoodCredentialsMissingError,
  testIfoodConnection,
} from '@/lib/integrations/channels/ifood-sync-service';

export async function POST() {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);
    if (seedState.migrationPending) {
      return migrationPendingResponse();
    }

    const result = await testIfoodConnection(supabase, accountId);
    return NextResponse.json({
      ...result,
      serverRegion: process.env.VERCEL_REGION ?? 'local',
    });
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
          referenceId: err.referenceId,
          serverRegion: process.env.VERCEL_REGION ?? 'local',
        },
        { status: err.status === 401 || err.status === 403 ? 400 : 502 }
      );
    }
    return toErrorResponse(err);
  }
}
