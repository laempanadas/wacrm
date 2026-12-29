// ============================================================
// GET & POST /api/reviews/ifood/reply — Consulta detalhe V2 (/reviews/{id}) e Publica/Regera Resposta (Admin+)
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { IfoodApiError } from '@/lib/integrations/channels/ifood-financial-connector';
import { IfoodReviewConnector } from '@/lib/integrations/channels/ifood-review-connector';
import {
  IfoodReviewCredentialsMissingError,
  isIfoodReviewsMigrationMissingError,
  loadReviewSettingsAndCredentials,
  publishManualIfoodReviewReply,
  regenerateIfoodReviewDraft,
  reviewsMigrationPendingResponse,
} from '@/lib/integrations/channels/ifood-review-service';

export async function GET(request: NextRequest) {
  let connector: IfoodReviewConnector | null = null;
  try {
    const { supabase, accountId } = await requireRole('admin');
    const reviewId = request.nextUrl.searchParams.get('reviewId')?.trim() ?? '';
    if (!reviewId) {
      return NextResponse.json(
        { error: 'Informe o parâmetro reviewId.' },
        { status: 400 }
      );
    }

    const { settings, credentials } = await loadReviewSettingsAndCredentials(
      supabase,
      accountId,
      { requireCredentials: true }
    );
    connector = new IfoodReviewConnector({
      homologationMode: settings.homologation_mode,
    });
    const detail = await connector.fetchReviewById(credentials!, reviewId);
    if (!detail) {
      return NextResponse.json(
        {
          error: 'Avaliação não encontrada no iFood (HTTP 404).',
          requestLogs: connector.getRequestLogs(),
        },
        { status: 404 }
      );
    }

    return NextResponse.json({
      review: detail,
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
          requestLogs: connector?.getRequestLogs() ?? [],
        },
        { status: err.status >= 400 && err.status < 500 ? err.status : 502 }
      );
    }
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  let connector: IfoodReviewConnector | null = null;
  try {
    const { supabase, accountId } = await requireRole('admin');
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    const action =
      typeof body?.action === 'string' ? body.action.trim() : 'publish';
    const externalReviewId =
      typeof body?.external_review_id === 'string'
        ? body.external_review_id.trim()
        : '';

    if (!externalReviewId) {
      return NextResponse.json(
        { error: 'Informe external_review_id.' },
        { status: 400 }
      );
    }

    if (action === 'regenerate') {
      const res = await regenerateIfoodReviewDraft(supabase, {
        accountId,
        externalReviewId,
      });
      return NextResponse.json({ ok: true, draftText: res.draftText });
    }

    const { settings, credentials } = await loadReviewSettingsAndCredentials(
      supabase,
      accountId,
      { requireCredentials: true }
    );
    const homologationMode =
      typeof body?.homologation_mode === 'boolean'
        ? body.homologation_mode
        : settings.homologation_mode;
    connector = new IfoodReviewConnector({ homologationMode });

    if (action === 'homologation_raw_answer') {
      const rawText = typeof body?.text === 'string' ? body.text.trim() : '';
      const sent = await connector.postReviewAnswer(
        credentials!,
        externalReviewId,
        rawText,
        { bypassLocalLengthGuard: true }
      );

      await supabase
        .from('ifood_reviews')
        .update({
          reply_status: 'manual_replied',
          ifood_status: 'PUBLISHED',
          published_reply_text: sent.text,
          scheduled_auto_send_at: null,
          replied_at: sent.createdAt,
          last_reply_error: null,
        })
        .eq('account_id', accountId)
        .eq('external_review_id', externalReviewId);

      return NextResponse.json(
        {
          ok: true,
          publishedText: sent.text,
          repliedAt: sent.createdAt,
          requestLogs: connector.getRequestLogs(),
        },
        { status: 201 }
      );
    }

    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    const published = await publishManualIfoodReviewReply(supabase, {
      accountId,
      externalReviewId,
      text,
      homologationMode,
      connector,
    });

    return NextResponse.json(
      {
        ok: true,
        ...published,
        requestLogs: connector.getRequestLogs(),
      },
      { status: 201 }
    );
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
          requestLogs: connector?.getRequestLogs() ?? [],
        },
        { status: err.status >= 400 && err.status < 500 ? err.status : 502 }
      );
    }
    return toErrorResponse(err);
  }
}
