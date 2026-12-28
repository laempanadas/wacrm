// ============================================================
// POST /api/v1/finance/sync-channels — Sync Automático iFood Financeiro v3.0 + Avaliações v2.0
//
// Autenticação: `Authorization: Bearer wacrm_...` (escopo `finance:write`)
//
// Projetado para o Agente Hermes chamar antes do fechamento de segunda-feira às 08:00
// (e ao longo da semana para manter vendas, repasses, CMV e respostas IA de avaliações em dia).
// ============================================================

import { NextRequest } from 'next/server';
import { requireApiKey } from '@/lib/auth/api-context';
import { badRequest, ok, toApiErrorResponse } from '@/lib/api/v1/respond';
import {
  ensureAccountFinancialSeeded,
  isValidIsoDate,
} from '@/lib/finance/server-helpers';
import {
  syncAndAutoReplyIfoodReviews,
  type IfoodReviewSyncSummary,
} from '@/lib/integrations/channels/ifood-review-service';
import {
  syncIfoodAccountPeriod,
  type IfoodSyncSummary,
} from '@/lib/integrations/channels/ifood-sync-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function defaultLast7DaysRange(): { start: string; end: string } {
  const now = new Date();
  const end = now.toISOString().slice(0, 10);
  const start = new Date(now.getTime() - 6 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return { start, end };
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireApiKey(request, 'finance:write');
    await ensureAccountFinancialSeeded(ctx.supabase, ctx.accountId);

    const body = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    > | null;

    const def = defaultLast7DaysRange();
    const start =
      typeof body?.start === 'string' && body.start.trim()
        ? body.start.trim()
        : def.start;
    const end =
      typeof body?.end === 'string' && body.end.trim()
        ? body.end.trim()
        : def.end;

    if (!isValidIsoDate(start) || !isValidIsoDate(end) || end < start) {
      throw badRequest(
        'Parâmetros start e end devem ser datas YYYY-MM-DD válidas (end >= start).'
      );
    }

    const runFinance = body?.sync_ifood_finance !== false;
    const runReviews = body?.sync_ifood_reviews !== false;
    const enrichCmv = body?.enrich_cmv !== false;
    const maxReviewPages = Math.min(
      5,
      Math.max(1, Number(body?.max_review_pages) || 2)
    );

    let ifoodFinanceResult: {
      ok: boolean;
      skipped?: boolean;
      summary?: IfoodSyncSummary;
      error?: string;
    } = { ok: true, skipped: true };

    if (runFinance) {
      try {
        const summary = await syncIfoodAccountPeriod(ctx.supabase, {
          accountId: ctx.accountId,
          beginDate: start,
          endDate: end,
          enrichOrderItemsCmv: enrichCmv,
        });
        ifoodFinanceResult = { ok: true, summary };
      } catch (err) {
        ifoodFinanceResult = {
          ok: false,
          error:
            err instanceof Error
              ? err.message.slice(0, 280)
              : 'Falha ao sincronizar iFood Financial v3.0.',
        };
      }
    }

    let ifoodReviewsResult: {
      ok: boolean;
      skipped?: boolean;
      summary?: IfoodReviewSyncSummary;
      error?: string;
    } = { ok: true, skipped: true };

    if (runReviews) {
      try {
        const summary = await syncAndAutoReplyIfoodReviews(ctx.supabase, {
          accountId: ctx.accountId,
          maxPages: maxReviewPages,
        });
        ifoodReviewsResult = { ok: true, summary };
      } catch (err) {
        ifoodReviewsResult = {
          ok: false,
          error:
            err instanceof Error
              ? err.message.slice(0, 280)
              : 'Falha ao sincronizar iFood Review API v2.0.',
        };
      }
    }

    return ok({
      period: { start, end },
      ifood_finance: ifoodFinanceResult,
      ifood_reviews: ifoodReviewsResult,
    });
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
