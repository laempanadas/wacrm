// ============================================================
// GET & PUT /api/reviews/ifood — Painel, Configurações e Credenciais Próprias (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  encryptChannelSecret,
  sanitizeCredentialInput,
} from '@/lib/integrations/channels/ifood-financial-connector';
import {
  IFOOD_DEVELOPER_REVIEW_DOCS_URL,
  IFOOD_OFFICIAL_REVIEW_POLICY_URL,
} from '@/lib/integrations/channels/ifood-review-connector';
import {
  buildDefaultReviewSettingsView,
  buildKitchenReviewsDigest,
  isIfoodReviewsMigrationMissingError,
  loadReviewSettingsAndCredentials,
  reviewsMigrationPendingResponse,
  type IfoodReviewRowView,
  type ReviewAutomationMode,
} from '@/lib/integrations/channels/ifood-review-service';

const VALID_MODES: readonly ReviewAutomationMode[] = [
  'full_autopilot',
  'grace_period_autopilot',
  'manual_negative',
] as const;

export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin');

    let settings = buildDefaultReviewSettingsView(accountId);
    try {
      const loaded = await loadReviewSettingsAndCredentials(
        supabase,
        accountId
      );
      settings = loaded.settings;
    } catch (err) {
      if (isIfoodReviewsMigrationMissingError(err)) {
        return NextResponse.json({
          settings,
          reviews: [],
          digest: buildKitchenReviewsDigest([]),
          policyUrl: IFOOD_OFFICIAL_REVIEW_POLICY_URL,
          docsUrl: IFOOD_DEVELOPER_REVIEW_DOCS_URL,
          migrationPending: true,
        });
      }
      throw err;
    }

    const { data: rows, error: revErr } = await supabase
      .from('ifood_reviews')
      .select(
        'id, account_id, merchant_id, external_review_id, external_order_id, short_order_number, customer_name, score, comment, has_comment, visibility, ifood_status, questions, replies, order_items_summary, review_created_at, reply_deadline_at, attention_tags, reply_status, ai_draft_reply, published_reply_text, scheduled_auto_send_at, replied_at, last_reply_error'
      )
      .eq('account_id', accountId)
      .order('review_created_at', { ascending: false })
      .limit(150);

    if (revErr) {
      if (isIfoodReviewsMigrationMissingError(revErr)) {
        return NextResponse.json({
          settings,
          reviews: [],
          digest: buildKitchenReviewsDigest([]),
          policyUrl: IFOOD_OFFICIAL_REVIEW_POLICY_URL,
          docsUrl: IFOOD_DEVELOPER_REVIEW_DOCS_URL,
          migrationPending: true,
        });
      }
      throw revErr;
    }

    const reviews = ((rows ?? []) as Record<string, unknown>[]).map(
      (r): IfoodReviewRowView => ({
        id: String(r.id),
        account_id: String(r.account_id),
        merchant_id: String(r.merchant_id),
        external_review_id: String(r.external_review_id),
        external_order_id:
          typeof r.external_order_id === 'string' ? r.external_order_id : null,
        short_order_number:
          typeof r.short_order_number === 'string'
            ? r.short_order_number
            : null,
        customer_name:
          typeof r.customer_name === 'string' ? r.customer_name : null,
        score: Number(r.score) || 5,
        comment: typeof r.comment === 'string' ? r.comment : null,
        has_comment: Boolean(r.has_comment),
        visibility: r.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC',
        ifood_status: String(r.ifood_status ?? 'NOT_REPLIED'),
        questions: Array.isArray(r.questions)
          ? (r.questions as IfoodReviewRowView['questions'])
          : [],
        replies: Array.isArray(r.replies)
          ? (r.replies as IfoodReviewRowView['replies'])
          : [],
        order_items_summary:
          typeof r.order_items_summary === 'string'
            ? r.order_items_summary
            : null,
        review_created_at: String(r.review_created_at),
        reply_deadline_at: String(r.reply_deadline_at),
        attention_tags: Array.isArray(r.attention_tags)
          ? (r.attention_tags as string[])
          : [],
        reply_status: r.reply_status as IfoodReviewRowView['reply_status'],
        ai_draft_reply:
          typeof r.ai_draft_reply === 'string' ? r.ai_draft_reply : null,
        published_reply_text:
          typeof r.published_reply_text === 'string'
            ? r.published_reply_text
            : null,
        scheduled_auto_send_at:
          typeof r.scheduled_auto_send_at === 'string'
            ? r.scheduled_auto_send_at
            : null,
        replied_at: typeof r.replied_at === 'string' ? r.replied_at : null,
        last_reply_error:
          typeof r.last_reply_error === 'string' ? r.last_reply_error : null,
      })
    );

    return NextResponse.json({
      settings,
      reviews,
      digest: buildKitchenReviewsDigest(reviews),
      policyUrl: IFOOD_OFFICIAL_REVIEW_POLICY_URL,
      docsUrl: IFOOD_DEVELOPER_REVIEW_DOCS_URL,
      migrationPending: false,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body) {
      return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 });
    }

    const existing = await supabase
      .from('ifood_review_settings')
      .select('client_id, client_secret_encrypted, merchant_id, connection_status')
      .eq('account_id', accountId)
      .maybeSingle();

    if (existing.error) {
      if (isIfoodReviewsMigrationMissingError(existing.error)) {
        return reviewsMigrationPendingResponse();
      }
      throw existing.error;
    }

    const patch: Record<string, unknown> = { account_id: accountId };

    if (typeof body.automation_mode === 'string') {
      if (!(VALID_MODES as readonly string[]).includes(body.automation_mode)) {
        return NextResponse.json(
          { error: 'Modo de automação inválido.' },
          { status: 400 }
        );
      }
      patch.automation_mode = body.automation_mode;
    }

    if (body.grace_period_hours !== undefined) {
      const hours = Math.trunc(Number(body.grace_period_hours));
      if (!Number.isFinite(hours) || hours < 1 || hours > 96) {
        return NextResponse.json(
          { error: 'A janela de carência deve estar entre 1 e 96 horas.' },
          { status: 400 }
        );
      }
      patch.grace_period_hours = hours;
    }

    if (typeof body.is_enabled === 'boolean') {
      patch.is_enabled = body.is_enabled;
    }

    if (typeof body.homologation_mode === 'boolean') {
      patch.homologation_mode = body.homologation_mode;
    }

    if (typeof body.brand_signature === 'string') {
      const sig = body.brand_signature.trim().slice(0, 60);
      if (sig) patch.brand_signature = sig;
    }

    if (body.clear_dedicated_credentials === true) {
      patch.client_id = null;
      patch.client_secret_encrypted = null;
      patch.access_token_encrypted = null;
      patch.refresh_token_encrypted = null;
      patch.token_expires_at = null;
      patch.connection_status = 'not_configured';
      patch.last_error = null;
    } else if (
      body.merchant_id !== undefined ||
      body.client_id !== undefined ||
      body.client_secret !== undefined
    ) {
      const rawMerchant =
        typeof body.merchant_id === 'string'
          ? sanitizeCredentialInput(body.merchant_id)
          : (existing.data?.merchant_id ?? '');
      const rawClient =
        typeof body.client_id === 'string'
          ? sanitizeCredentialInput(body.client_id)
          : (existing.data?.client_id ?? '');
      const rawSecret =
        typeof body.client_secret === 'string'
          ? sanitizeCredentialInput(body.client_secret)
          : '';

      const nextClientId = rawClient || null;
      const nextSecretEnc = rawSecret
        ? encryptChannelSecret(rawSecret)
        : ((existing.data?.client_secret_encrypted as string | undefined) ??
          null);

      const rotated =
        Boolean(rawSecret) ||
        (nextClientId !== null && nextClientId !== existing.data?.client_id);

      patch.merchant_id = rawMerchant || null;
      patch.client_id = nextClientId;
      patch.client_secret_encrypted = nextSecretEnc;
      patch.last_error = null;
      patch.connection_status =
        nextClientId && nextSecretEnc
          ? rotated
            ? 'configured_pending_activation'
            : (existing.data?.connection_status ??
              'configured_pending_activation')
          : 'not_configured';

      if (rotated) {
        patch.access_token_encrypted = null;
        patch.refresh_token_encrypted = null;
        patch.token_expires_at = null;
      }
    }

    const { error: upErr } = await supabase
      .from('ifood_review_settings')
      .upsert(patch, { onConflict: 'account_id' });

    if (upErr) {
      if (isIfoodReviewsMigrationMissingError(upErr)) {
        return reviewsMigrationPendingResponse();
      }
      throw upErr;
    }

    const refreshed = await loadReviewSettingsAndCredentials(
      supabase,
      accountId
    );
    return NextResponse.json({ ok: true, settings: refreshed.settings });
  } catch (err) {
    if (isIfoodReviewsMigrationMissingError(err)) {
      return reviewsMigrationPendingResponse();
    }
    return toErrorResponse(err);
  }
}
