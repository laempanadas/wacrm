// ============================================================
// POST /api/reviews/ifood/sync — Sincroniza e Responde Avaliações iFood Review v2.0 (Admin+)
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
  syncAndAutoReplyIfoodReviews,
} from '@/lib/integrations/channels/ifood-review-service';

export async function POST(request: Request) {
  let connector: IfoodReviewConnector | null = null;
  try {
    const { supabase, accountId } = await requireRole('admin');
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    const { settings } = await loadReviewSettingsAndCredentials(
      supabase,
      accountId,
      { requireCredentials: true }
    );

    const homologationMode =
      typeof body?.homologation_mode === 'boolean'
        ? body.homologation_mode
        : settings.homologation_mode;
    const maxPages =
      typeof body?.max_pages === 'number' ? body.max_pages : undefined;
    const skipAutoReply =
      typeof body?.skip_auto_reply === 'boolean'
        ? body.skip_auto_reply
        : false;
    const page =
      typeof body?.page === 'number' && Number.isFinite(body.page)
        ? body.page
        : undefined;
    const pageSize =
      typeof body?.page_size === 'number' && Number.isFinite(body.page_size)
        ? body.page_size
        : undefined;
    const dateFrom =
      typeof body?.date_from === 'string' && body.date_from.trim()
        ? body.date_from.trim()
        : undefined;
    const dateTo =
      typeof body?.date_to === 'string' && body.date_to.trim()
        ? body.date_to.trim()
        : undefined;
    const sort =
      body?.sort === 'ASC' || body?.sort === 'DESC' ? body.sort : undefined;
    const status =
      typeof body?.status === 'string' && body.status.trim()
        ? body.status.trim()
        : undefined;

    connector = new IfoodReviewConnector({ homologationMode });

    const summary = await syncAndAutoReplyIfoodReviews(supabase, {
      accountId,
      maxPages,
      homologationMode,
      skipAutoReply,
      page,
      pageSize,
      dateFrom,
      dateTo,
      sort,
      status,
      connector,
    });

    return NextResponse.json({
      ok: true,
      summary,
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
          requestLogs: connector?.getRequestLogs() ?? [],
        },
        { status: err.status >= 400 && err.status < 500 ? 400 : 502 }
      );
    }
    return toErrorResponse(err);
  }
}
