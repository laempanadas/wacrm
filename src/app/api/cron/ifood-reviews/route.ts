// ============================================================
// GET /api/cron/ifood-reviews — Cronjob do Piloto Automático de Avaliações iFood
// Protegido por `x-cron-secret` == `AUTOMATION_CRON_SECRET` (mesmo padrão dos crons do CRM)
// ============================================================

import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  isIfoodReviewsMigrationMissingError,
  syncAndAutoReplyIfoodReviews,
} from '@/lib/integrations/channels/ifood-review-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

let _adminClient: SupabaseClient | null = null;
function supabaseAdmin(): SupabaseClient {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL || '',
      process.env.SUPABASE_SERVICE_ROLE_KEY || ''
    );
  }
  return _adminClient;
}

export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET;
  const bearerHeader = request.headers.get('authorization') ?? '';
  const bearerSecret = bearerHeader.startsWith('Bearer ')
    ? bearerHeader.slice(7).trim()
    : '';
  const headerSecret = request.headers.get('x-cron-secret') ?? bearerSecret;

  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 });
  }
  const supplied = Buffer.from(headerSecret);
  const expectedBuffer = Buffer.from(expected);
  if (
    supplied.length !== expectedBuffer.length ||
    !timingSafeEqual(supplied, expectedBuffer)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const db = supabaseAdmin();
    const { data: activeRows, error } = await db
      .from('ifood_review_settings')
      .select('account_id')
      .eq('is_enabled', true);

    if (error) {
      if (isIfoodReviewsMigrationMissingError(error)) {
        return NextResponse.json({
          ok: true,
          migrationPending: true,
          accountsProcessed: 0,
        });
      }
      throw error;
    }

    const results: Array<{
      accountId: string;
      ok: boolean;
      autoRepliedNow?: number;
      fetchedCount?: number;
      error?: string;
    }> = [];

    for (const row of (activeRows ?? []) as Array<{ account_id: string }>) {
      const accountId = String(row.account_id ?? '');
      if (!accountId) continue;
      try {
        const summary = await syncAndAutoReplyIfoodReviews(db, {
          accountId,
          maxPages: 2,
        });
        results.push({
          accountId,
          ok: true,
          autoRepliedNow: summary.autoRepliedNow,
          fetchedCount: summary.fetchedCount,
        });
      } catch (accErr) {
        results.push({
          accountId,
          ok: false,
          error:
            accErr instanceof Error
              ? accErr.message.slice(0, 200)
              : 'Erro desconhecido',
        });
      }
    }

    return NextResponse.json({
      ok: true,
      accountsProcessed: results.length,
      results,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao processar cron de avaliações iFood.',
      },
      { status: 500 }
    );
  }
}
