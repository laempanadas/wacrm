// ============================================================
// iFood Review Automation Orchestrator Service (Review API v2.0 + IA + Piloto Automático)
// ============================================================

import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadAiConfig } from '@/lib/ai/config';
import type { AiConfig } from '@/lib/ai/types';
import {
  decryptChannelSecret,
  encryptChannelSecret,
  IfoodApiError,
  sanitizeCredentialInput,
} from './ifood-financial-connector';
import {
  IFOOD_REVIEW_REPLY_WINDOW_DAYS,
  IfoodReviewConnector,
  type IfoodReviewQuestionV2Dto,
  type IfoodReviewReplyItemV2Dto,
  type IfoodReviewSummaryV2Dto,
} from './ifood-review-connector';
import {
  detectKitchenAttentionTags,
  generateSmartReviewReply,
  KITCHEN_TAG_LABELS,
  sanitizeAndValidateIfoodReply,
  type KitchenAttentionTag,
} from './ifood-review-responder';
import type {
  ChannelAuthResult,
  EncryptedChannelCredentialsRecord,
} from './types';

export type ReviewAutomationMode =
  | 'full_autopilot'
  | 'grace_period_autopilot'
  | 'manual_negative';

export type ReviewReplyStatus =
  | 'pending'
  | 'scheduled_auto'
  | 'needs_approval'
  | 'auto_replied'
  | 'manual_replied'
  | 'already_replied_ifood'
  | 'expired'
  | 'failed';

export type ReviewCredentialSource =
  | 'dedicated_review_app'
  | 'shared_financial_app'
  | 'none';

export interface IfoodReviewSettingsView {
  account_id: string;
  merchant_id: string | null;
  client_id: string | null;
  has_client_secret: boolean;
  credential_source: ReviewCredentialSource;
  connection_status:
    | 'not_configured'
    | 'configured_pending_activation'
    | 'connected'
    | 'error';
  homologation_mode: boolean;
  is_enabled: boolean;
  automation_mode: ReviewAutomationMode;
  grace_period_hours: number;
  brand_signature: string;
  cached_score: number | null;
  cached_valid_reviews_count: number | null;
  cached_total_reviews_count: number | null;
  summary_updated_at: string | null;
  last_sync_at: string | null;
  last_error: string | null;
}

export interface IfoodReviewRowView {
  id: string;
  account_id: string;
  merchant_id: string;
  external_review_id: string;
  external_order_id: string | null;
  short_order_number: string | null;
  customer_name: string | null;
  score: number;
  comment: string | null;
  has_comment: boolean;
  visibility: 'PUBLIC' | 'PRIVATE';
  ifood_status: string;
  questions: IfoodReviewQuestionV2Dto[];
  replies: IfoodReviewReplyItemV2Dto[];
  order_items_summary: string | null;
  review_created_at: string;
  reply_deadline_at: string;
  attention_tags: string[];
  reply_status: ReviewReplyStatus;
  ai_draft_reply: string | null;
  published_reply_text: string | null;
  scheduled_auto_send_at: string | null;
  replied_at: string | null;
  last_reply_error: string | null;
}

export interface KitchenReviewsDigest {
  totalReviewsStored: number;
  autoRepliedCount: number;
  manualRepliedCount: number;
  pendingActionCount: number;
  scheduledAutoCount: number;
  topPraises: Array<{ tag: string; label: string; count: number }>;
  topAlerts: Array<{ tag: string; label: string; count: number }>;
}

export interface IfoodReviewSyncPageInfo {
  page: number;
  pageSize: number;
  totalCount?: number;
  pageCount?: number;
  hasNextPage: boolean;
}

export interface IfoodReviewSyncSummary {
  fetchedCount: number;
  autoRepliedNow: number;
  scheduledForGraceCount: number;
  queuedForManualApprovalCount: number;
  alreadyRepliedCount: number;
  expiredCount: number;
  failedCount: number;
  officialScore: number | null;
  validReviewsCount: number | null;
  totalReviewsCount: number | null;
  pageInfo?: IfoodReviewSyncPageInfo;
}

export class IfoodReviewCredentialsMissingError extends Error {
  constructor(
    message = 'Configure o Client ID, Client Secret e Merchant ID do seu aplicativo iFood Review v2.0 antes de sincronizar.'
  ) {
    super(message);
    this.name = 'IfoodReviewCredentialsMissingError';
  }
}

export function isIfoodReviewsMigrationMissingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string; details?: string };
  const code = String(e.code ?? '');
  const msg = `${e.message ?? ''} ${e.details ?? ''}`;
  if (code === '42P01' || code === 'PGRST205' || code === 'PGRST202') {
    return /ifood_review_settings|ifood_reviews/i.test(msg);
  }
  return (
    /relation\s+["']?(?:public\.)?(?:ifood_review_settings|ifood_reviews)/i.test(
      msg
    ) ||
    /Could not find the table ['"]public\.(?:ifood_review_settings|ifood_reviews)/i.test(
      msg
    )
  );
}

export function reviewsMigrationPendingResponse(): NextResponse {
  return NextResponse.json(
    {
      error:
        'As tabelas de Avaliações iFood ainda não foram aplicadas no Supabase. Execute supabase/migrations/055_ifood_reviews_automation.sql no SQL Editor.',
      code: 'REVIEWS_MIGRATION_PENDING',
    },
    { status: 503 }
  );
}

export function buildDefaultReviewSettingsView(
  accountId: string
): IfoodReviewSettingsView {
  return {
    account_id: accountId,
    merchant_id: null,
    client_id: null,
    has_client_secret: false,
    credential_source: 'none',
    connection_status: 'not_configured',
    homologation_mode: false,
    is_enabled: true,
    automation_mode: 'full_autopilot',
    grace_period_hours: 12,
    brand_signature: 'Equipe La Empanadas',
    cached_score: null,
    cached_valid_reviews_count: null,
    cached_total_reviews_count: null,
    summary_updated_at: null,
    last_sync_at: null,
    last_error: null,
  };
}

export async function loadReviewSettingsAndCredentials(
  db: SupabaseClient,
  accountId: string,
  options?: { allowMissingMerchantId?: boolean; requireCredentials?: boolean }
): Promise<{
  settings: IfoodReviewSettingsView;
  credentials: EncryptedChannelCredentialsRecord | null;
}> {
  const { data: row, error } = await db
    .from('ifood_review_settings')
    .select('*')
    .eq('account_id', accountId)
    .maybeSingle();

  if (error) throw error;

  const hasDedicatedCreds = Boolean(
    row?.client_id && row?.client_secret_encrypted
  );

  let fallbackFinRow: Record<string, unknown> | null = null;
  if (!hasDedicatedCreds) {
    const finRes = await db
      .from('financial_channel_credentials')
      .select(
        'merchant_id, client_id, client_secret_encrypted, access_token_encrypted, refresh_token_encrypted, token_expires_at, status'
      )
      .eq('account_id', accountId)
      .eq('channel', 'IFOOD')
      .maybeSingle();
    if (!finRes.error && finRes.data) {
      fallbackFinRow = finRes.data as Record<string, unknown>;
    }
  }

  const hasSharedCreds = Boolean(
    !hasDedicatedCreds &&
      fallbackFinRow?.client_id &&
      fallbackFinRow?.client_secret_encrypted
  );

  const credentialSource: ReviewCredentialSource = hasDedicatedCreds
    ? 'dedicated_review_app'
    : hasSharedCreds
      ? 'shared_financial_app'
      : 'none';

  const effectiveMerchantId =
    (typeof row?.merchant_id === 'string' && row.merchant_id.trim()
      ? row.merchant_id.trim()
      : typeof fallbackFinRow?.merchant_id === 'string' &&
          fallbackFinRow.merchant_id.trim()
        ? fallbackFinRow.merchant_id.trim()
        : null);

  const settings: IfoodReviewSettingsView = {
    account_id: accountId,
    merchant_id: effectiveMerchantId,
    client_id: hasDedicatedCreds
      ? String(row!.client_id)
      : hasSharedCreds
        ? String(fallbackFinRow!.client_id)
        : (typeof row?.client_id === 'string' ? row.client_id : null),
    has_client_secret: hasDedicatedCreds || hasSharedCreds,
    credential_source: credentialSource,
    connection_status: hasDedicatedCreds
      ? ((row?.connection_status as IfoodReviewSettingsView['connection_status']) ??
        'configured_pending_activation')
      : hasSharedCreds
        ? ((fallbackFinRow?.status as IfoodReviewSettingsView['connection_status']) ??
          'configured_pending_activation')
        : 'not_configured',
    homologation_mode: Boolean(row?.homologation_mode ?? false),
    is_enabled: row?.is_enabled !== undefined ? Boolean(row.is_enabled) : true,
    automation_mode:
      row?.automation_mode === 'grace_period_autopilot' ||
      row?.automation_mode === 'manual_negative'
        ? row.automation_mode
        : 'full_autopilot',
    grace_period_hours:
      Number(row?.grace_period_hours) >= 1 &&
      Number(row?.grace_period_hours) <= 96
        ? Math.trunc(Number(row.grace_period_hours))
        : 12,
    brand_signature:
      typeof row?.brand_signature === 'string' && row.brand_signature.trim()
        ? row.brand_signature.trim()
        : 'Equipe La Empanadas',
    cached_score:
      row?.cached_score !== null && row?.cached_score !== undefined
        ? Number(row.cached_score)
        : null,
    cached_valid_reviews_count:
      row?.cached_valid_reviews_count !== null &&
      row?.cached_valid_reviews_count !== undefined
        ? Number(row.cached_valid_reviews_count)
        : null,
    cached_total_reviews_count:
      row?.cached_total_reviews_count !== null &&
      row?.cached_total_reviews_count !== undefined
        ? Number(row.cached_total_reviews_count)
        : null,
    summary_updated_at:
      typeof row?.summary_updated_at === 'string'
        ? row.summary_updated_at
        : null,
    last_sync_at:
      typeof row?.last_sync_at === 'string' ? row.last_sync_at : null,
    last_error: typeof row?.last_error === 'string' ? row.last_error : null,
  };

  let credentials: EncryptedChannelCredentialsRecord | null = null;
  if (hasDedicatedCreds) {
    credentials = {
      accountId,
      channel: 'IFOOD',
      merchantId: effectiveMerchantId ?? '',
      clientId: String(row!.client_id),
      clientSecretEncrypted: String(row!.client_secret_encrypted),
      accessTokenEncrypted:
        typeof row!.access_token_encrypted === 'string'
          ? row!.access_token_encrypted
          : null,
      refreshTokenEncrypted:
        typeof row!.refresh_token_encrypted === 'string'
          ? row!.refresh_token_encrypted
          : null,
      tokenExpiresAt:
        typeof row!.token_expires_at === 'string'
          ? row!.token_expires_at
          : null,
    };
  } else if (hasSharedCreds && fallbackFinRow) {
    credentials = {
      accountId,
      channel: 'IFOOD',
      merchantId: effectiveMerchantId ?? '',
      clientId: String(fallbackFinRow.client_id),
      clientSecretEncrypted: String(fallbackFinRow.client_secret_encrypted),
      accessTokenEncrypted:
        typeof fallbackFinRow.access_token_encrypted === 'string'
          ? fallbackFinRow.access_token_encrypted
          : null,
      refreshTokenEncrypted:
        typeof fallbackFinRow.refresh_token_encrypted === 'string'
          ? fallbackFinRow.refresh_token_encrypted
          : null,
      tokenExpiresAt:
        typeof fallbackFinRow.token_expires_at === 'string'
          ? fallbackFinRow.token_expires_at
          : null,
    };
  }

  if (options?.requireCredentials) {
    if (
      !credentials ||
      (!options.allowMissingMerchantId && !credentials.merchantId)
    ) {
      throw new IfoodReviewCredentialsMissingError();
    }
  }

  return { settings, credentials };
}

async function persistReviewAuthToken(
  db: SupabaseClient,
  accountId: string,
  source: ReviewCredentialSource,
  auth: ChannelAuthResult,
  discoveredMerchantId?: string | null
): Promise<void> {
  if (source === 'dedicated_review_app') {
    const patch: Record<string, unknown> = {
      account_id: accountId,
      connection_status: 'connected',
      last_error: null,
    };
    if (discoveredMerchantId) {
      patch.merchant_id = discoveredMerchantId;
    }
    if (!auth.fromCache) {
      patch.access_token_encrypted = encryptChannelSecret(auth.accessToken);
      patch.token_expires_at = auth.expiresAtIso;
      if (auth.refreshToken) {
        patch.refresh_token_encrypted = encryptChannelSecret(auth.refreshToken);
      }
    }
    await db
      .from('ifood_review_settings')
      .upsert(patch, { onConflict: 'account_id' });
    return;
  }

  if (source === 'shared_financial_app') {
    const finPatch: Record<string, unknown> = {
      status: 'connected',
      last_error: null,
    };
    if (discoveredMerchantId) finPatch.merchant_id = discoveredMerchantId;
    if (!auth.fromCache) {
      finPatch.access_token_encrypted = encryptChannelSecret(auth.accessToken);
      finPatch.token_expires_at = auth.expiresAtIso;
      if (auth.refreshToken) {
        finPatch.refresh_token_encrypted = encryptChannelSecret(
          auth.refreshToken
        );
      }
    }
    await db
      .from('financial_channel_credentials')
      .update(finPatch)
      .eq('account_id', accountId)
      .eq('channel', 'IFOOD');
  }
}

async function persistReviewSettingsError(
  db: SupabaseClient,
  accountId: string,
  err: unknown
): Promise<void> {
  const message =
    err instanceof Error ? err.message.slice(0, 400) : 'Erro desconhecido';
  await db
    .from('ifood_review_settings')
    .upsert(
      {
        account_id: accountId,
        connection_status: 'error',
        last_error: message,
      },
      { onConflict: 'account_id' }
    );
}

export async function testIfoodReviewConnection(
  db: SupabaseClient,
  accountId: string,
  connector?: IfoodReviewConnector
): Promise<{
  connected: true;
  expiresAtIso: string;
  discoveredMerchantId: string | null;
  discoveredMerchantName: string | null;
  summary: IfoodReviewSummaryV2Dto | null;
  credentialSource: ReviewCredentialSource;
}> {
  const { settings, credentials } = await loadReviewSettingsAndCredentials(
    db,
    accountId,
    { allowMissingMerchantId: true, requireCredentials: true }
  );
  const client =
    connector ??
    new IfoodReviewConnector({
      homologationMode: settings.homologation_mode,
    });

  try {
    const auth = await client.authenticate(credentials!, { forceRefresh: true });
    let merchantId = credentials!.merchantId || null;
    let merchantName: string | null = null;

    if (!merchantId) {
      const discovered = await client
        .discoverMerchants({
          ...credentials!,
          accessTokenEncrypted: encryptChannelSecret(auth.accessToken),
          tokenExpiresAt: auth.expiresAtIso,
        })
        .catch(() => []);
      if (discovered.length > 0) {
        merchantId = discovered[0].id;
        merchantName = discovered[0].name;
      }
    }

    await persistReviewAuthToken(
      db,
      accountId,
      settings.credential_source,
      auth,
      merchantId
    );

    let summary: IfoodReviewSummaryV2Dto | null = null;
    if (merchantId) {
      summary = await client
        .fetchSummary({
          ...credentials!,
          merchantId,
          accessTokenEncrypted: encryptChannelSecret(auth.accessToken),
          tokenExpiresAt: auth.expiresAtIso,
        })
        .catch(() => null);

      if (summary) {
        await db.from('ifood_review_settings').upsert(
          {
            account_id: accountId,
            merchant_id: merchantId,
            cached_score: summary.score,
            cached_valid_reviews_count: summary.validReviewsCount,
            cached_total_reviews_count: summary.totalReviewsCount,
            summary_updated_at: new Date().toISOString(),
          },
          { onConflict: 'account_id' }
        );
      }
    }

    return {
      connected: true,
      expiresAtIso: auth.expiresAtIso,
      discoveredMerchantId: merchantId,
      discoveredMerchantName: merchantName,
      summary,
      credentialSource: settings.credential_source,
    };
  } catch (err) {
    await persistReviewSettingsError(db, accountId, err);
    throw err;
  }
}

export async function startIfoodReviewDistributedAuth(
  db: SupabaseClient,
  accountId: string,
  connector: IfoodReviewConnector = new IfoodReviewConnector()
): Promise<{
  userCode: string;
  verificationUrl: string;
  verificationUrlComplete: string;
  expiresIn: number;
  encryptedVerifier: string;
}> {
  const { credentials } = await loadReviewSettingsAndCredentials(
    db,
    accountId,
    { allowMissingMerchantId: true, requireCredentials: true }
  );
  const res = await connector.requestUserCode(credentials!.clientId);
  return {
    userCode: res.userCode,
    verificationUrl: res.verificationUrl,
    verificationUrlComplete: res.verificationUrlComplete,
    expiresIn: res.expiresIn,
    encryptedVerifier: encryptChannelSecret(res.authorizationCodeVerifier),
  };
}

export async function completeIfoodReviewDistributedAuth(
  db: SupabaseClient,
  accountId: string,
  params: { authorizationCode: string; encryptedVerifier: string },
  connector: IfoodReviewConnector = new IfoodReviewConnector()
): Promise<{
  connected: true;
  expiresAtIso: string;
  discoveredMerchantId: string | null;
  discoveredMerchantName: string | null;
}> {
  const { settings, credentials } = await loadReviewSettingsAndCredentials(
    db,
    accountId,
    { allowMissingMerchantId: true, requireCredentials: true }
  );
  try {
    const verifier = decryptChannelSecret(params.encryptedVerifier);
    const auth = await connector.exchangeAuthorizationCode({
      accountId,
      merchantId: credentials!.merchantId,
      clientId: credentials!.clientId,
      clientSecretEncrypted: credentials!.clientSecretEncrypted,
      authorizationCode: sanitizeCredentialInput(params.authorizationCode),
      authorizationCodeVerifier: verifier,
    });

    let merchantId = credentials!.merchantId || null;
    let merchantName: string | null = null;
    if (!merchantId) {
      const discovered = await connector
        .discoverMerchants({
          ...credentials!,
          accessTokenEncrypted: encryptChannelSecret(auth.accessToken),
          refreshTokenEncrypted: auth.refreshToken
            ? encryptChannelSecret(auth.refreshToken)
            : null,
          tokenExpiresAt: auth.expiresAtIso,
        })
        .catch(() => []);
      if (discovered.length > 0) {
        merchantId = discovered[0].id;
        merchantName = discovered[0].name;
      }
    }

    await persistReviewAuthToken(
      db,
      accountId,
      settings.credential_source,
      auth,
      merchantId
    );
    return {
      connected: true,
      expiresAtIso: auth.expiresAtIso,
      discoveredMerchantId: merchantId,
      discoveredMerchantName: merchantName,
    };
  } catch (err) {
    await persistReviewSettingsError(db, accountId, err);
    throw err;
  }
}

export function buildKitchenReviewsDigest(
  rows: readonly IfoodReviewRowView[]
): KitchenReviewsDigest {
  const praiseCounts = new Map<string, number>();
  const alertCounts = new Map<string, number>();
  let autoRepliedCount = 0;
  let manualRepliedCount = 0;
  let pendingActionCount = 0;
  let scheduledAutoCount = 0;

  for (const r of rows) {
    if (r.reply_status === 'auto_replied') autoRepliedCount += 1;
    if (r.reply_status === 'manual_replied') manualRepliedCount += 1;
    if (r.reply_status === 'needs_approval' || r.reply_status === 'pending') {
      pendingActionCount += 1;
    }
    if (r.reply_status === 'scheduled_auto') scheduledAutoCount += 1;

    for (const tag of r.attention_tags ?? []) {
      const meta = KITCHEN_TAG_LABELS[tag as KitchenAttentionTag];
      if (!meta) continue;
      if (meta.kind === 'praise') {
        praiseCounts.set(tag, (praiseCounts.get(tag) ?? 0) + 1);
      } else {
        alertCounts.set(tag, (alertCounts.get(tag) ?? 0) + 1);
      }
    }
  }

  const toSortedList = (map: Map<string, number>) =>
    Array.from(map.entries())
      .map(([tag, count]) => ({
        tag,
        label: KITCHEN_TAG_LABELS[tag as KitchenAttentionTag]?.label ?? tag,
        count,
      }))
      .sort((a, b) => b.count - a.count);

  return {
    totalReviewsStored: rows.length,
    autoRepliedCount,
    manualRepliedCount,
    pendingActionCount,
    scheduledAutoCount,
    topPraises: toSortedList(praiseCounts),
    topAlerts: toSortedList(alertCounts),
  };
}

/**
 * Sincroniza `/summary` e `/reviews` (v2.0) e executa o Piloto Automático:
 *   1. Em `full_autopilot`: responde automaticamente 1★ a 5★ elegíveis dentro do prazo de 6 dias.
 *   2. Em `grace_period_autopilot`: responde 4★-5★ positivas na hora, agenda 1★-3★/alertas e
 *      auto-publica qualquer avaliação agendada cuja carência já venceu!
 *   3. Em `manual_negative`: responde 4★-5★ positivas na hora e gera rascunho pronto p/ 1★-3★.
 */
export async function syncAndAutoReplyIfoodReviews(
  db: SupabaseClient,
  params: {
    accountId: string;
    maxPages?: number;
    homologationMode?: boolean;
    skipAutoReply?: boolean;
    page?: number;
    pageSize?: number;
    dateFrom?: string;
    dateTo?: string;
    sort?: 'ASC' | 'DESC';
    status?: string;
    nowMs?: number;
    aiConfigOverride?: AiConfig | null;
    connector?: IfoodReviewConnector;
  }
): Promise<IfoodReviewSyncSummary> {
  const { settings, credentials } = await loadReviewSettingsAndCredentials(
    db,
    params.accountId,
    { requireCredentials: true }
  );

  const homologation =
    params.homologationMode ?? settings.homologation_mode ?? false;
  const connector =
    params.connector ??
    new IfoodReviewConnector({ homologationMode: homologation });
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  try {
    const auth = await connector.authenticate(credentials!);
    await persistReviewAuthToken(
      db,
      params.accountId,
      settings.credential_source,
      auth
    );

    // 1. Atualiza o /summary oficial (nota média da loja)
    const summary = await connector
      .fetchSummary(credentials!)
      .catch(() => null);

    // 2. Busca páginas de avaliações (pageSize <= 50; suporta filtro explícito p/ homologação)
    const hasExplicitPageQuery =
      params.page !== undefined ||
      params.pageSize !== undefined ||
      Boolean(params.dateFrom?.trim()) ||
      Boolean(params.dateTo?.trim()) ||
      Boolean(params.status?.trim());

    const fetchedReviews = [];
    let pageInfo: IfoodReviewSyncPageInfo | undefined;

    if (hasExplicitPageQuery) {
      const targetPage = Math.max(1, Math.trunc(params.page ?? 1));
      const targetPageSize = Math.min(
        50,
        Math.max(1, Math.trunc(params.pageSize ?? 50))
      );
      const pageRes = await connector.fetchReviews(credentials!, {
        page: targetPage,
        pageSize: targetPageSize,
        addCount: true,
        sort: params.sort ?? 'DESC',
        dateFrom: params.dateFrom,
        dateTo: params.dateTo,
        status: params.status,
      });
      fetchedReviews.push(...pageRes.reviews);
      pageInfo = {
        page: pageRes.page,
        pageSize: pageRes.pageSize,
        totalCount: pageRes.totalCount,
        pageCount: pageRes.pageCount,
        hasNextPage: pageRes.hasNextPage,
      };
    } else {
      const maxPages = Math.min(5, Math.max(1, params.maxPages ?? 2));
      for (let p = 1; p <= maxPages; p++) {
        const pageRes = await connector.fetchReviews(credentials!, {
          page: p,
          pageSize: 50,
          addCount: true,
          sort: params.sort ?? 'DESC',
        });
        if (!pageInfo) {
          pageInfo = {
            page: pageRes.page,
            pageSize: pageRes.pageSize,
            totalCount: pageRes.totalCount,
            pageCount: pageRes.pageCount,
            hasNextPage: pageRes.hasNextPage,
          };
        }
        fetchedReviews.push(...pageRes.reviews);
        if (!pageRes.hasNextPage || pageRes.reviews.length === 0) break;
      }
    }

    // 3. Carrega avaliações já existentes no banco para preservar status locais
    const extIds = fetchedReviews.map((r) => r.id);
    const existingByExtId = new Map<string, Record<string, unknown>>();
    if (extIds.length > 0) {
      const existingRes = await db
        .from('ifood_reviews')
        .select('*')
        .eq('account_id', params.accountId)
        .in('external_review_id', extIds);
      for (const row of (existingRes.data ?? []) as Record<string, unknown>[]) {
        existingByExtId.set(String(row.external_review_id), row);
      }
    }

    // 4. Cruza itens dos pedidos com `financial_order_items` quando disponível
    const orderIds = Array.from(
      new Set(
        fetchedReviews
          .map((r) => r.order?.id)
          .filter((id): id is string => Boolean(id))
      )
    );
    const itemsSummaryByOrderId = new Map<string, string>();
    if (orderIds.length > 0) {
      const ordItemsRes = await db
        .from('financial_order_items')
        .select('external_order_id, name, quantity')
        .eq('account_id', params.accountId)
        .eq('channel', 'IFOOD')
        .in('external_order_id', orderIds);
      const grouped = new Map<string, string[]>();
      for (const row of (ordItemsRes.data ?? []) as Record<string, unknown>[]) {
        const oid = String(row.external_order_id ?? '');
        if (!oid) continue;
        const list = grouped.get(oid) ?? [];
        list.push(`${Number(row.quantity) || 1}x ${String(row.name ?? 'Item')}`);
        grouped.set(oid, list);
      }
      grouped.forEach((lines, oid) => {
        itemsSummaryByOrderId.set(oid, lines.join(', '));
      });
    }

    const aiConfig =
      params.aiConfigOverride !== undefined
        ? params.aiConfigOverride
        : await loadAiConfig(db, params.accountId).catch(() => null);

    let autoRepliedNow = 0;
    let scheduledForGraceCount = 0;
    let queuedForManualApprovalCount = 0;
    let alreadyRepliedCount = 0;
    let expiredCount = 0;
    let failedCount = 0;

    // 5. Processa cada avaliação sincronizada
    for (const rev of fetchedReviews) {
      const existing = existingByExtId.get(rev.id);
      const createdMs = Date.parse(rev.createdAt);
      const validCreatedMs = Number.isFinite(createdMs) ? createdMs : nowMs;
      const deadlineMs =
        validCreatedMs + IFOOD_REVIEW_REPLY_WINDOW_DAYS * 86_400_000;
      const deadlineIso = new Date(deadlineMs).toISOString();

      const merchantReplyFromApi = rev.replies.find(
        (r) => r.from === 'MERCHANT'
      );
      const isAlreadyAnsweredUpstream =
        Boolean(merchantReplyFromApi) ||
        (rev.status !== 'NOT_REPLIED' && Boolean(existing?.published_reply_text));

      const attentionTags = detectKitchenAttentionTags({
        score: rev.score,
        comment: rev.comment,
        questions: rev.questions,
      });
      const orderItemsSummary = rev.order?.id
        ? (itemsSummaryByOrderId.get(rev.order.id) ??
          (typeof existing?.order_items_summary === 'string'
            ? existing.order_items_summary
            : null))
        : null;

      // Caso A: Já respondida no iFood ou em ciclo anterior (exceto mock stateless NOT_REPLIED em gravação manual de homologação)
      const reopenStatelessHomologMock =
        Boolean(params.skipAutoReply) &&
        homologation &&
        !isAlreadyAnsweredUpstream &&
        rev.status === 'NOT_REPLIED';

      if (
        !reopenStatelessHomologMock &&
        (isAlreadyAnsweredUpstream ||
          existing?.reply_status === 'auto_replied' ||
          existing?.reply_status === 'manual_replied' ||
          existing?.reply_status === 'already_replied_ifood')
      ) {
        alreadyRepliedCount += 1;
        const preservedStatus: ReviewReplyStatus =
          existing?.reply_status === 'auto_replied' ||
          existing?.reply_status === 'manual_replied'
            ? (existing.reply_status as ReviewReplyStatus)
            : 'already_replied_ifood';

        await db.from('ifood_reviews').upsert(
          {
            account_id: params.accountId,
            merchant_id: credentials!.merchantId,
            external_review_id: rev.id,
            external_order_id: rev.order?.id ?? null,
            short_order_number: rev.order?.shortId ?? null,
            customer_name: rev.customerName ?? null,
            score: rev.score,
            comment: rev.comment,
            has_comment: rev.hasComment,
            visibility: rev.visibility,
            ifood_status: rev.status,
            questions: rev.questions,
            replies: rev.replies,
            order_items_summary: orderItemsSummary,
            review_created_at: new Date(validCreatedMs).toISOString(),
            reply_deadline_at: deadlineIso,
            attention_tags: attentionTags,
            reply_status: preservedStatus,
            published_reply_text:
              merchantReplyFromApi?.text ??
              (typeof existing?.published_reply_text === 'string'
                ? existing.published_reply_text
                : null),
            replied_at:
              merchantReplyFromApi?.createdAt ??
              (typeof existing?.replied_at === 'string'
                ? existing.replied_at
                : nowIso),
            raw_payload: rev.raw,
          },
          { onConflict: 'account_id,external_review_id' }
        );
        continue;
      }

      // Caso B: Prazo de 6 dias do iFood expirado ou avaliação descartada
      if (nowMs >= deadlineMs || rev.discarded || rev.status === 'DISCARDED') {
        expiredCount += 1;
        await db.from('ifood_reviews').upsert(
          {
            account_id: params.accountId,
            merchant_id: credentials!.merchantId,
            external_review_id: rev.id,
            external_order_id: rev.order?.id ?? null,
            short_order_number: rev.order?.shortId ?? null,
            customer_name: rev.customerName ?? null,
            score: rev.score,
            comment: rev.comment,
            has_comment: rev.hasComment,
            visibility: rev.visibility,
            ifood_status: rev.status,
            questions: rev.questions,
            replies: rev.replies,
            order_items_summary: orderItemsSummary,
            review_created_at: new Date(validCreatedMs).toISOString(),
            reply_deadline_at: deadlineIso,
            attention_tags: attentionTags,
            reply_status: 'expired',
            raw_payload: rev.raw,
          },
          { onConflict: 'account_id,external_review_id' }
        );
        continue;
      }

      // Caso C: Avaliação elegível (`NOT_REPLIED` dentro dos 6 dias) -> reutiliza ou gera rascunho inteligente
      let draftText =
        typeof existing?.ai_draft_reply === 'string' &&
        existing.ai_draft_reply.trim().length >= 10
          ? existing.ai_draft_reply.trim()
          : '';
      let isNegativeOrCritical =
        rev.score <= 3 || attentionTags.some((t) => t.startsWith('alerta_'));

      if (!draftText) {
        const generated = await generateSmartReviewReply({
          reviewId: rev.id,
          score: rev.score,
          comment: rev.comment,
          customerName: rev.customerName,
          orderItemsSummary,
          questions: rev.questions,
          attentionTags,
          brandSignature: settings.brand_signature,
          aiConfig,
        });
        draftText = generated.text;
        isNegativeOrCritical = generated.isNegativeOrCritical;
      }

      // Decide se publica agora, agenda carência ou aguarda clique manual
      let shouldPublishNow = false;
      let nextReplyStatus: ReviewReplyStatus = 'pending';
      let scheduledAutoIso: string | null = null;

      if (params.skipAutoReply || !settings.is_enabled) {
        nextReplyStatus = 'needs_approval';
        queuedForManualApprovalCount += 1;
      } else if (
        settings.automation_mode === 'full_autopilot' ||
        !isNegativeOrCritical
      ) {
        shouldPublishNow = true;
      } else if (settings.automation_mode === 'grace_period_autopilot') {
        const existingScheduleMs =
          typeof existing?.scheduled_auto_send_at === 'string'
            ? Date.parse(existing.scheduled_auto_send_at)
            : NaN;

        if (Number.isFinite(existingScheduleMs) && nowMs >= existingScheduleMs) {
          // Carência expirou sem intervenção manual -> Piloto Automático publica sozinho!
          shouldPublishNow = true;
        } else {
          // Agenda publicação automática garantindo margem de segurança de 6h antes do vencimento de 6 dias
          const desiredMs = Number.isFinite(existingScheduleMs)
            ? existingScheduleMs
            : nowMs + settings.grace_period_hours * 3_600_000;
          const safeSendMs = Math.min(desiredMs, deadlineMs - 6 * 3_600_000);
          if (safeSendMs <= nowMs) {
            shouldPublishNow = true;
          } else {
            nextReplyStatus = 'scheduled_auto';
            scheduledAutoIso = new Date(safeSendMs).toISOString();
            scheduledForGraceCount += 1;
          }
        }
      } else {
        nextReplyStatus = 'needs_approval';
        queuedForManualApprovalCount += 1;
      }

      if (shouldPublishNow) {
        try {
          const sent = await connector.postReviewAnswer(
            credentials!,
            rev.id,
            draftText
          );
          autoRepliedNow += 1;
          await db.from('ifood_reviews').upsert(
            {
              account_id: params.accountId,
              merchant_id: credentials!.merchantId,
              external_review_id: rev.id,
              external_order_id: rev.order?.id ?? null,
              short_order_number: rev.order?.shortId ?? null,
              customer_name: rev.customerName ?? null,
              score: rev.score,
              comment: rev.comment,
              has_comment: rev.hasComment,
              visibility: rev.visibility,
              ifood_status: 'PUBLISHED',
              questions: rev.questions,
              replies: [
                ...rev.replies,
                {
                  from: 'MERCHANT',
                  text: sent.text,
                  createdAt: sent.createdAt,
                },
              ],
              order_items_summary: orderItemsSummary,
              review_created_at: new Date(validCreatedMs).toISOString(),
              reply_deadline_at: deadlineIso,
              attention_tags: attentionTags,
              reply_status: 'auto_replied',
              ai_draft_reply: draftText,
              published_reply_text: sent.text,
              scheduled_auto_send_at: null,
              replied_at: sent.createdAt,
              last_reply_error: null,
              raw_payload: rev.raw,
            },
            { onConflict: 'account_id,external_review_id' }
          );
        } catch (replyErr) {
          if (replyErr instanceof IfoodApiError && replyErr.status === 409) {
            alreadyRepliedCount += 1;
            await db.from('ifood_reviews').upsert(
              {
                account_id: params.accountId,
                merchant_id: credentials!.merchantId,
                external_review_id: rev.id,
                external_order_id: rev.order?.id ?? null,
                short_order_number: rev.order?.shortId ?? null,
                customer_name: rev.customerName ?? null,
                score: rev.score,
                comment: rev.comment,
                has_comment: rev.hasComment,
                visibility: rev.visibility,
                ifood_status: rev.status,
                questions: rev.questions,
                replies: rev.replies,
                order_items_summary: orderItemsSummary,
                review_created_at: new Date(validCreatedMs).toISOString(),
                reply_deadline_at: deadlineIso,
                attention_tags: attentionTags,
                reply_status: 'already_replied_ifood',
                ai_draft_reply: draftText,
                last_reply_error: null,
                raw_payload: rev.raw,
              },
              { onConflict: 'account_id,external_review_id' }
            );
          } else {
            failedCount += 1;
            const errMsg =
              replyErr instanceof Error
                ? replyErr.message.slice(0, 300)
                : 'Falha ao publicar resposta no iFood.';
            await db.from('ifood_reviews').upsert(
              {
                account_id: params.accountId,
                merchant_id: credentials!.merchantId,
                external_review_id: rev.id,
                external_order_id: rev.order?.id ?? null,
                short_order_number: rev.order?.shortId ?? null,
                customer_name: rev.customerName ?? null,
                score: rev.score,
                comment: rev.comment,
                has_comment: rev.hasComment,
                visibility: rev.visibility,
                ifood_status: rev.status,
                questions: rev.questions,
                replies: rev.replies,
                order_items_summary: orderItemsSummary,
                review_created_at: new Date(validCreatedMs).toISOString(),
                reply_deadline_at: deadlineIso,
                attention_tags: attentionTags,
                reply_status: 'failed',
                ai_draft_reply: draftText,
                last_reply_error: errMsg,
                raw_payload: rev.raw,
              },
              { onConflict: 'account_id,external_review_id' }
            );
          }
        }
      } else {
        await db.from('ifood_reviews').upsert(
          {
            account_id: params.accountId,
            merchant_id: credentials!.merchantId,
            external_review_id: rev.id,
            external_order_id: rev.order?.id ?? null,
            short_order_number: rev.order?.shortId ?? null,
            customer_name: rev.customerName ?? null,
            score: rev.score,
            comment: rev.comment,
            has_comment: rev.hasComment,
            visibility: rev.visibility,
            ifood_status: rev.status,
            questions: rev.questions,
            replies: rev.replies,
            order_items_summary: orderItemsSummary,
            review_created_at: new Date(validCreatedMs).toISOString(),
            reply_deadline_at: deadlineIso,
            attention_tags: attentionTags,
            reply_status: nextReplyStatus,
            ai_draft_reply: draftText,
            scheduled_auto_send_at: scheduledAutoIso,
            last_reply_error: null,
            raw_payload: rev.raw,
          },
          { onConflict: 'account_id,external_review_id' }
        );
      }
    }

    // 6. Também verifica avaliações locais `scheduled_auto` que não vieram na 1ª página mas já venceram a carência
    const { data: dueScheduledRows } = params.skipAutoReply
      ? { data: [] }
      : await db
          .from('ifood_reviews')
          .select('*')
          .eq('account_id', params.accountId)
          .eq('reply_status', 'scheduled_auto')
          .lte('scheduled_auto_send_at', nowIso)
          .limit(20);

    for (const due of (dueScheduledRows ?? []) as Record<string, unknown>[]) {
      const extRevId = String(due.external_review_id ?? '');
      if (!extRevId || extIds.includes(extRevId)) continue;
      const draft = String(due.ai_draft_reply ?? '').trim();
      if (draft.length < 10) continue;
      try {
        const sent = await connector.postReviewAnswer(
          credentials!,
          extRevId,
          draft
        );
        autoRepliedNow += 1;
        await db
          .from('ifood_reviews')
          .update({
            reply_status: 'auto_replied',
            published_reply_text: sent.text,
            scheduled_auto_send_at: null,
            replied_at: sent.createdAt,
            last_reply_error: null,
          })
          .eq('id', due.id)
          .eq('account_id', params.accountId);
      } catch (dueErr) {
        if (dueErr instanceof IfoodApiError && dueErr.status === 409) {
          await db
            .from('ifood_reviews')
            .update({
              reply_status: 'already_replied_ifood',
              scheduled_auto_send_at: null,
            })
            .eq('id', due.id)
            .eq('account_id', params.accountId);
        }
      }
    }

    await db.from('ifood_review_settings').upsert(
      {
        account_id: params.accountId,
        connection_status: 'connected',
        last_sync_at: nowIso,
        last_error: null,
        ...(summary
          ? {
              cached_score: summary.score,
              cached_valid_reviews_count: summary.validReviewsCount,
              cached_total_reviews_count: summary.totalReviewsCount,
              summary_updated_at: nowIso,
            }
          : {}),
      },
      { onConflict: 'account_id' }
    );

    return {
      fetchedCount: fetchedReviews.length,
      autoRepliedNow,
      scheduledForGraceCount,
      queuedForManualApprovalCount,
      alreadyRepliedCount,
      expiredCount,
      failedCount,
      officialScore: summary?.score ?? settings.cached_score,
      validReviewsCount:
        summary?.validReviewsCount ?? settings.cached_valid_reviews_count,
      totalReviewsCount:
        summary?.totalReviewsCount ?? settings.cached_total_reviews_count,
      pageInfo,
    };
  } catch (err) {
    await persistReviewSettingsError(db, params.accountId, err);
    throw err;
  }
}

/**
 * Publica em 1 clique uma resposta aprovada/editada manualmente pelo dono,
 * aplicando antes o guard-rail obrigatório da Política de Avaliações do iFood.
 */
export async function publishManualIfoodReviewReply(
  db: SupabaseClient,
  params: {
    accountId: string;
    externalReviewId: string;
    text: string;
    homologationMode?: boolean;
    connector?: IfoodReviewConnector;
  }
): Promise<{ publishedText: string; repliedAt: string }> {
  const validated = sanitizeAndValidateIfoodReply(params.text);
  if (!validated.valid) {
    throw new IfoodApiError(
      validated.reason ??
        'A resposta deve ter entre 10 e 300 caracteres válidos.',
      400,
      '/review/v2.0/reviews/{reviewId}/answers'
    );
  }

  const { settings, credentials } = await loadReviewSettingsAndCredentials(
    db,
    params.accountId,
    { requireCredentials: true }
  );

  const connector =
    params.connector ??
    new IfoodReviewConnector({
      homologationMode: params.homologationMode ?? settings.homologation_mode,
    });

  const sent = await connector.postReviewAnswer(
    credentials!,
    params.externalReviewId,
    validated.text
  );

  await db
    .from('ifood_reviews')
    .update({
      reply_status: 'manual_replied',
      ifood_status: 'PUBLISHED',
      published_reply_text: sent.text,
      scheduled_auto_send_at: null,
      replied_at: sent.createdAt,
      last_reply_error: null,
    })
    .eq('account_id', params.accountId)
    .eq('external_review_id', params.externalReviewId);

  return { publishedText: sent.text, repliedAt: sent.createdAt };
}

/** Regera o rascunho de IA para uma avaliação específica. */
export async function regenerateIfoodReviewDraft(
  db: SupabaseClient,
  params: {
    accountId: string;
    externalReviewId: string;
  }
): Promise<{ draftText: string }> {
  const { settings } = await loadReviewSettingsAndCredentials(
    db,
    params.accountId
  );

  const { data: row, error } = await db
    .from('ifood_reviews')
    .select('*')
    .eq('account_id', params.accountId)
    .eq('external_review_id', params.externalReviewId)
    .maybeSingle();

  if (error) throw error;
  if (!row) {
    throw new Error('Avaliação não encontrada nesta conta.');
  }

  const aiConfig = await loadAiConfig(db, params.accountId).catch(() => null);
  const generated = await generateSmartReviewReply({
    reviewId: String(row.external_review_id),
    score: Number(row.score) || 5,
    comment: typeof row.comment === 'string' ? row.comment : null,
    customerName:
      typeof row.customer_name === 'string' ? row.customer_name : null,
    orderItemsSummary:
      typeof row.order_items_summary === 'string'
        ? row.order_items_summary
        : null,
    questions: Array.isArray(row.questions)
      ? (row.questions as IfoodReviewQuestionV2Dto[])
      : [],
    brandSignature: settings.brand_signature,
    aiConfig,
  });

  await db
    .from('ifood_reviews')
    .update({
      ai_draft_reply: generated.text,
      attention_tags: generated.attentionTags,
    })
    .eq('account_id', params.accountId)
    .eq('external_review_id', params.externalReviewId);

  return { draftText: generated.text };
}
