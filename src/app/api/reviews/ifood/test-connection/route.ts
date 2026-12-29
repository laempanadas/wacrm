// ============================================================
// POST /api/reviews/ifood/test-connection — Testa OAuth2 + /summary do App Review v2.0 (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { IfoodApiError } from '@/lib/integrations/channels/ifood-financial-connector';
import { IfoodReviewConnector } from '@/lib/integrations/channels/ifood-review-connector';
import {
  IfoodReviewCredentialsMissingError,
  isIfoodReviewsMigrationMissingError,
  loadReviewSettingsAndCredentials,
  reviewsMigrationPendingResponse,
  testIfoodReviewConnection,
} from '@/lib/integrations/channels/ifood-review-service';

export async function POST() {
  let connector: IfoodReviewConnector | null = null;
  try {
    const { supabase, accountId } = await requireRole('admin');
    const { settings } = await loadReviewSettingsAndCredentials(
      supabase,
      accountId,
      { allowMissingMerchantId: true, requireCredentials: true }
    );
    connector = new IfoodReviewConnector({
      homologationMode: settings.homologation_mode,
    });
    const result = await testIfoodReviewConnection(
      supabase,
      accountId,
      connector
    );
    return NextResponse.json({
      ...result,
      serverRegion: process.env.VERCEL_REGION ?? 'local',
      requestLogs: connector.getRequestLogs(),
    });
  } catch (err) {
    if (isIfoodReviewsMigrationMissingError(err)) {
      return reviewsMigrationPendingResponse();
    }
    if (err instanceof IfoodReviewCredentialsMissingError) {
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
          requestLogs: connector?.getRequestLogs() ?? [],
        },
        { status: err.status === 401 || err.status === 403 ? 400 : 502 }
      );
    }
    return toErrorResponse(err);
  }
}
