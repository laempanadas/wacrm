// ============================================================
// GET /api/v1/finance/reviews-summary — Resumo Executivo de Avaliações iFood p/ Agente Hermes (`finance:read`)
//
// Permite que o fechamento semanal de segunda-feira no Telegram inclua em 5 linhas:
//   - Nota média oficial da loja no iFood (`official_score`)
//   - Quantas avaliações a IA respondeu sozinha no período
//   - Principais elogios e eventuais alertas operacionais da cozinha
// ============================================================

import { NextRequest } from 'next/server';
import { requireApiKey } from '@/lib/auth/api-context';
import { badRequest, ok, toApiErrorResponse } from '@/lib/api/v1/respond';
import { isValidIsoDate } from '@/lib/finance/server-helpers';
import {
  buildDefaultReviewSettingsView,
  buildKitchenReviewsDigest,
  isIfoodReviewsMigrationMissingError,
  loadReviewSettingsAndCredentials,
  type IfoodReviewRowView,
} from '@/lib/integrations/channels/ifood-review-service';

function defaultLast7DaysRange(): { start: string; end: string } {
  const now = new Date();
  const end = now.toISOString().slice(0, 10);
  const start = new Date(now.getTime() - 6 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return { start, end };
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireApiKey(request, 'finance:read');
    const sp = request.nextUrl.searchParams;
    const def = defaultLast7DaysRange();
    const start = sp.get('start')?.trim() || def.start;
    const end = sp.get('end')?.trim() || def.end;

    if (!isValidIsoDate(start) || !isValidIsoDate(end) || end < start) {
      throw badRequest(
        'Parâmetros start e end devem ser datas YYYY-MM-DD válidas (end >= start).'
      );
    }

    let settings = buildDefaultReviewSettingsView(ctx.accountId);
    try {
      const loaded = await loadReviewSettingsAndCredentials(
        ctx.supabase,
        ctx.accountId
      );
      settings = loaded.settings;
    } catch (err) {
      if (isIfoodReviewsMigrationMissingError(err)) {
        return ok({
          period: { start, end },
          migration_pending: true,
          official_score: null,
          digest: buildKitchenReviewsDigest([]),
        });
      }
      throw err;
    }

    const { data: rows, error } = await ctx.supabase
      .from('ifood_reviews')
      .select(
        'id, account_id, merchant_id, external_review_id, external_order_id, short_order_number, customer_name, score, comment, has_comment, visibility, ifood_status, questions, replies, order_items_summary, review_created_at, reply_deadline_at, attention_tags, reply_status, ai_draft_reply, published_reply_text, scheduled_auto_send_at, replied_at, last_reply_error'
      )
      .eq('account_id', ctx.accountId)
      .gte('review_created_at', `${start}T00:00:00.000Z`)
      .lte('review_created_at', `${end}T23:59:59.999Z`)
      .order('review_created_at', { ascending: false });

    if (error) {
      if (isIfoodReviewsMigrationMissingError(error)) {
        return ok({
          period: { start, end },
          migration_pending: true,
          official_score: null,
          digest: buildKitchenReviewsDigest([]),
        });
      }
      throw error;
    }

    const typedRows = (rows ?? []) as unknown as IfoodReviewRowView[];
    const digest = buildKitchenReviewsDigest(typedRows);

    return ok({
      period: { start, end },
      automation_mode: settings.automation_mode,
      official_score: settings.cached_score,
      valid_reviews_count: settings.cached_valid_reviews_count,
      total_reviews_count: settings.cached_total_reviews_count,
      digest,
    });
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
