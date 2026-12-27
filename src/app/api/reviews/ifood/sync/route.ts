// ============================================================
// POST /api/reviews/ifood/sync — Sincroniza e Responde Avaliações iFood Review v2.0 (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { IfoodApiError } from '@/lib/integrations/channels/ifood-financial-connector';
import {
  IfoodReviewCredentialsMissingError,
  isIfoodReviewsMigrationMissingError,
  reviewsMigrationPendingResponse,
  syncAndAutoReplyIfoodReviews,
} from '@/lib/integrations/channels/ifood-review-service';

export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    const homologationMode =
      typeof body?.homologation_mode === 'boolean'
        ? body.homologation_mode
        : undefined;
    const maxPages =
      typeof body?.max_pages === 'number' ? body.max_pages : undefined;

    const summary = await syncAndAutoReplyIfoodReviews(supabase, {
      accountId,
      maxPages,
      homologationMode,
    });

    return NextResponse.json({ ok: true, summary });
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
        },
        { status: err.status >= 400 && err.status < 500 ? 400 : 502 }
      );
    }
    return toErrorResponse(err);
  }
}
