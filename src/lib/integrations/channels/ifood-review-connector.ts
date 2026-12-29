// ============================================================
// IfoodReviewConnector — Cliente Oficial iFood Review API v2.0
//
// Endpoints oficiais homologáveis (Review v2.0):
//   - GET  https://merchant-api.ifood.com.br/review/v2.0/merchants/{merchantId}/summary
//   - GET  https://merchant-api.ifood.com.br/review/v2.0/merchants/{merchantId}/reviews (pageSize <= 50)
//   - GET  https://merchant-api.ifood.com.br/review/v2.0/merchants/{merchantId}/reviews/{reviewId} (404 seguro)
//   - POST https://merchant-api.ifood.com.br/review/v2.0/merchants/{merchantId}/reviews/{reviewId}/answers (10..300 chars, 201 / 400 / 409)
// ============================================================

import {
  IFOOD_DEFAULT_USER_AGENT,
  IfoodApiError,
  IfoodFinancialConnector,
  parseIfoodUpstreamError,
  type IfoodConnectorOptions,
} from './ifood-financial-connector';
import type {
  ChannelAuthResult,
  EncryptedChannelCredentialsRecord,
  IfoodUserCodeResponseDto,
} from './types';

export const IFOOD_REVIEW_V2_MAX_PAGE_SIZE = 50;
export const IFOOD_REVIEW_MIN_ANSWER_LENGTH = 10;
export const IFOOD_REVIEW_MAX_ANSWER_LENGTH = 300;
export const IFOOD_REVIEW_REPLY_WINDOW_DAYS = 6;

/** Link oficial exigido visível na UI pelo checklist de homologação do módulo Review v2.0. */
export const IFOOD_OFFICIAL_REVIEW_POLICY_URL =
  'https://blog-parceiros.ifood.com.br/politica-de-avaliacoes-ifood/';
export const IFOOD_DEVELOPER_REVIEW_DOCS_URL =
  'https://developer.ifood.com.br/pt-BR/docs/guides/modules/review';

function resolveIfoodRootOrigin(): string {
  const custom = process.env.IFOOD_API_PROXY_BASE_URL?.trim();
  if (custom && /^https?:\/\//i.test(custom)) {
    return custom.replace(/\/+$/, '');
  }
  return 'https://merchant-api.ifood.com.br';
}

export interface IfoodReviewQuestionAnswerV2Dto {
  id?: string;
  title: string;
}

export interface IfoodReviewQuestionV2Dto {
  id?: string;
  type?: string;
  title: string;
  answers: IfoodReviewQuestionAnswerV2Dto[];
}

export interface IfoodReviewReplyItemV2Dto {
  from: 'MERCHANT' | 'CUSTOMER' | string;
  text: string;
  createdAt?: string;
}

export interface IfoodReviewV2Dto {
  id: string;
  score: number;
  comment: string | null;
  hasComment: boolean;
  createdAt: string;
  status: string; // 'NOT_REPLIED' | 'PUBLISHED' | 'DISCARDED' | ...
  visibility: 'PUBLIC' | 'PRIVATE';
  discarded?: boolean;
  moderated?: boolean;
  order?: {
    id?: string | null;
    shortId?: string | null;
    createdAt?: string | null;
  } | null;
  customerName?: string | null;
  questions: IfoodReviewQuestionV2Dto[];
  replies: IfoodReviewReplyItemV2Dto[];
  raw: Record<string, unknown>;
}

export interface IfoodReviewSummaryV2Dto {
  score: number;
  validReviewsCount: number;
  totalReviewsCount: number;
}

export interface IfoodReviewListParams {
  page?: number;
  pageSize?: number;
  addCount?: boolean;
  dateFrom?: string;
  dateTo?: string;
  sort?: 'ASC' | 'DESC';
  status?: string;
}

export interface IfoodReviewListResultV2Dto {
  page: number;
  pageSize: number;
  totalCount?: number;
  pageCount?: number;
  hasNextPage: boolean;
  reviews: IfoodReviewV2Dto[];
}

export interface IfoodPostReviewAnswerResultV2Dto {
  reviewId: string;
  text: string;
  createdAt: string;
}

export interface IfoodHomologationRequestLogEntry {
  id: string;
  timestamp: string;
  method: string;
  url: string;
  endpoint: string;
  homologationHeader: boolean;
  requestHeaders: Record<string, string>;
  requestBody: unknown;
  responseStatus: number;
  durationMs: number;
  responseBody: unknown;
}

export interface IfoodReviewConnectorOptions extends IfoodConnectorOptions {
  reviewBaseUrl?: string;
}

const SENSITIVE_LOG_KEY_RE =
  /secret|token|password|verifier|authorization|cookie|api[-_]?key/i;

function redactSensitiveLogValue(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveLogValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_LOG_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveLogValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function redactLogHeaders(headersInit?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  const headers = new Headers(headersInit);
  headers.forEach((val, key) => {
    if (/^authorization$/i.test(key)) {
      out[key] = /^bearer\s+/i.test(val) ? 'Bearer [REDACTED]' : '[REDACTED]';
    } else if (SENSITIVE_LOG_KEY_RE.test(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = val;
    }
  });
  return out;
}

function parseAndRedactRequestBody(
  body: BodyInit | null | undefined,
  contentType: string | null
): unknown {
  if (body === null || body === undefined) return null;
  if (body instanceof URLSearchParams) {
    const obj: Record<string, string> = {};
    body.forEach((v, k) => {
      obj[k] =
        SENSITIVE_LOG_KEY_RE.test(k) || k === 'authorizationCode'
          ? '[REDACTED]'
          : v;
    });
    return obj;
  }
  if (typeof body !== 'string') return '[binary-body]';
  const trimmed = body.trim();
  if (!trimmed) return null;

  if (
    (contentType &&
      contentType.toLowerCase().includes('application/x-www-form-urlencoded')) ||
    (/^[\w.-]+=/.test(trimmed) && !trimmed.startsWith('{'))
  ) {
    const params = new URLSearchParams(trimmed);
    const obj: Record<string, string> = {};
    params.forEach((v, k) => {
      obj[k] =
        SENSITIVE_LOG_KEY_RE.test(k) || k === 'authorizationCode'
          ? '[REDACTED]'
          : v;
    });
    return obj;
  }

  try {
    return redactSensitiveLogValue(JSON.parse(trimmed));
  } catch {
    return trimmed.slice(0, 1000);
  }
}

export function normalizeIfoodReviewDateParam(
  rawValue: string,
  bound: 'start' | 'end'
): string {
  const trimmed = rawValue.trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return bound === 'start'
      ? `${trimmed}T00:00:00Z`
      : `${trimmed}T23:59:59Z`;
  }
  return trimmed;
}

function mapRawReviewV2(raw: Record<string, unknown>): IfoodReviewV2Dto {
  const id = String(raw.id ?? raw.reviewId ?? '').trim();
  const scoreNum = Number(raw.score ?? raw.rating ?? 5);
  const clampedScore = Number.isFinite(scoreNum)
    ? Math.min(5, Math.max(1, Number(scoreNum.toFixed(1))))
    : 5;

  const rawComment =
    typeof raw.comment === 'string' && raw.comment.trim()
      ? raw.comment.trim()
      : null;

  const rawVis = String(raw.visibility ?? 'PUBLIC')
    .trim()
    .toUpperCase();
  const visibility: 'PUBLIC' | 'PRIVATE' =
    rawVis === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC';

  const rawReplies = Array.isArray(raw.replies)
    ? raw.replies
    : Array.isArray(raw.answers)
      ? raw.answers
      : raw.reply && typeof raw.reply === 'object'
        ? [raw.reply]
        : [];

  const replies: IfoodReviewReplyItemV2Dto[] = rawReplies
    .filter(
      (r): r is Record<string, unknown> => Boolean(r && typeof r === 'object')
    )
    .map((r) => ({
      from: String(r.from ?? 'MERCHANT')
        .trim()
        .toUpperCase(),
      text: String(r.text ?? r.answer ?? '').trim(),
      createdAt:
        typeof r.createdAt === 'string' ? r.createdAt.trim() : undefined,
    }))
    .filter((r) => r.text.length > 0);

  const hasMerchantReply = replies.some((r) => r.from === 'MERCHANT');
  const rawStatus =
    typeof raw.status === 'string' && raw.status.trim()
      ? raw.status.trim().toUpperCase()
      : hasMerchantReply
        ? 'PUBLISHED'
        : 'NOT_REPLIED';

  const rawQuestions = Array.isArray(raw.questions) ? raw.questions : [];
  const questions: IfoodReviewQuestionV2Dto[] = rawQuestions
    .filter(
      (q): q is Record<string, unknown> => Boolean(q && typeof q === 'object')
    )
    .map((q) => {
      const ansArr = Array.isArray(q.answers) ? q.answers : [];
      return {
        id: typeof q.id === 'string' ? q.id : undefined,
        type: typeof q.type === 'string' ? q.type : undefined,
        title: String(q.title ?? '').trim(),
        answers: ansArr
          .filter(
            (a): a is Record<string, unknown> =>
              Boolean(a && typeof a === 'object')
          )
          .map((a) => ({
            id: typeof a.id === 'string' ? a.id : undefined,
            title: String(a.title ?? '').trim(),
          }))
          .filter((a) => a.title.length > 0),
      };
    })
    .filter((q) => q.title.length > 0 || q.answers.length > 0);

  const rawOrder =
    raw.order && typeof raw.order === 'object'
      ? (raw.order as Record<string, unknown>)
      : null;

  const order = rawOrder
    ? {
        id:
          typeof rawOrder.id === 'string'
            ? rawOrder.id.trim()
            : typeof raw.orderId === 'string'
              ? raw.orderId.trim()
              : null,
        shortId:
          typeof rawOrder.shortId === 'string'
            ? rawOrder.shortId.trim()
            : typeof rawOrder.shortReference === 'string'
              ? rawOrder.shortReference.trim()
              : null,
        createdAt:
          typeof rawOrder.createdAt === 'string'
            ? rawOrder.createdAt.trim()
            : null,
      }
    : typeof raw.orderId === 'string'
      ? { id: raw.orderId.trim(), shortId: null, createdAt: null }
      : null;

  const rawCustomer =
    raw.customer && typeof raw.customer === 'object'
      ? (raw.customer as Record<string, unknown>)
      : null;
  const customerName =
    typeof raw.customerName === 'string' && raw.customerName.trim()
      ? raw.customerName.trim()
      : typeof rawCustomer?.name === 'string' && rawCustomer.name.trim()
        ? rawCustomer.name.trim()
        : null;

  return {
    id,
    score: clampedScore,
    comment: rawComment,
    hasComment: Boolean(rawComment ?? raw.hasComment),
    createdAt:
      typeof raw.createdAt === 'string' && raw.createdAt.trim()
        ? raw.createdAt.trim()
        : new Date().toISOString(),
    status: rawStatus,
    visibility,
    discarded: Boolean(raw.discarded),
    moderated: Boolean(raw.moderated),
    order,
    customerName,
    questions,
    replies,
    raw,
  };
}

export class IfoodReviewConnector {
  readonly reviewBaseUrl: string;
  readonly homologationMode: boolean;

  private readonly authConnector: IfoodFinancialConnector;
  private readonly fetchFn: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly requestLogs: IfoodHomologationRequestLogEntry[] = [];

  constructor(options?: IfoodReviewConnectorOptions) {
    const origin = resolveIfoodRootOrigin();
    this.reviewBaseUrl = options?.reviewBaseUrl ?? `${origin}/review/v2.0`;
    this.homologationMode = Boolean(options?.homologationMode);
    const baseFetch = options?.fetchFn ?? globalThis.fetch;
    const tracedFetch: typeof fetch = async (input, init) => {
      const startedAt = Date.now();
      const timestamp = new Date(startedAt).toISOString();
      const urlStr = String(input);
      let endpoint = urlStr;
      try {
        const parsed = new URL(urlStr);
        endpoint = parsed.pathname + parsed.search;
      } catch {
        // fallback para urlStr
      }
      const method = (init?.method ?? 'GET').toUpperCase();
      const headersObj = new Headers(init?.headers);
      const homologationHeader =
        headersObj.get('x-request-homologation') === 'true';
      const requestHeaders = redactLogHeaders(init?.headers);
      const requestBody = parseAndRedactRequestBody(
        init?.body ?? null,
        headersObj.get('content-type')
      );

      const res = await baseFetch(input, init);
      const durationMs = Math.max(0, Date.now() - startedAt);
      let responseBody: unknown = null;
      try {
        const rawText = await res.clone().text();
        if (rawText.trim()) {
          try {
            responseBody = redactSensitiveLogValue(JSON.parse(rawText));
          } catch {
            responseBody = rawText.slice(0, 2000);
          }
        }
      } catch {
        responseBody = null;
      }

      this.requestLogs.push({
        id: `${startedAt}-${this.requestLogs.length + 1}`,
        timestamp,
        method,
        url: urlStr,
        endpoint,
        homologationHeader,
        requestHeaders,
        requestBody,
        responseStatus: res.status,
        durationMs,
        responseBody,
      });

      return res;
    };

    this.fetchFn = tracedFetch;
    this.requestTimeoutMs = options?.requestTimeoutMs ?? 25_000;
    this.maxRetries = options?.maxRetries ?? 2;
    this.authConnector = new IfoodFinancialConnector({
      ...options,
      fetchFn: tracedFetch,
    });
  }

  getRequestLogs(): IfoodHomologationRequestLogEntry[] {
    return [...this.requestLogs];
  }

  clearRequestLogs(): void {
    this.requestLogs.length = 0;
  }

  authenticate(
    credentials: EncryptedChannelCredentialsRecord,
    options?: { forceRefresh?: boolean }
  ): Promise<ChannelAuthResult> {
    return this.authConnector.authenticate(credentials, options);
  }

  requestUserCode(clientId: string): Promise<IfoodUserCodeResponseDto> {
    return this.authConnector.requestUserCode(clientId);
  }

  exchangeAuthorizationCode(params: {
    accountId: string;
    merchantId?: string;
    clientId: string;
    clientSecretEncrypted: string;
    authorizationCode: string;
    authorizationCodeVerifier: string;
  }): Promise<ChannelAuthResult> {
    return this.authConnector.exchangeAuthorizationCode(params);
  }

  discoverMerchants(
    credentials: EncryptedChannelCredentialsRecord
  ): Promise<Array<{ id: string; name: string }>> {
    return this.authConnector.discoverMerchants(credentials);
  }

  private async rawFetchWithRetry(
    url: string,
    init: RequestInit
  ): Promise<Response> {
    let attempt = 0;
    const mergedHeaders = new Headers({
      'User-Agent': IFOOD_DEFAULT_USER_AGENT,
      'Accept-Language': 'pt-BR,pt;q=0.9',
    });
    if (init.headers) {
      const incoming = new Headers(init.headers);
      incoming.forEach((v, k) => mergedHeaders.set(k, v));
    }

    while (true) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
      try {
        const res = await this.fetchFn(url, {
          ...init,
          headers: mergedHeaders,
          signal: controller.signal,
        });
        if (
          (res.status === 429 ||
            res.status === 502 ||
            res.status === 503 ||
            res.status === 504) &&
          attempt < this.maxRetries
        ) {
          attempt += 1;
          const retryHeader = Number(res.headers.get('retry-after'));
          const waitMs =
            Number.isFinite(retryHeader) && retryHeader > 0
              ? Math.min(5000, retryHeader * 1000)
              : 400 * attempt;
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        return res;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  private async authorizedJsonRequest(
    credentials: EncryptedChannelCredentialsRecord,
    fullUrl: string,
    endpointLabel: string,
    init?: RequestInit & { allow404Null?: boolean }
  ): Promise<unknown> {
    let auth = await this.authenticate(credentials);

    for (let authTry = 0; authTry < 2; authTry++) {
      const res = await this.rawFetchWithRetry(fullUrl, {
        method: init?.method ?? 'GET',
        headers: {
          Accept: 'application/json',
          ...(this.homologationMode
            ? { 'x-request-homologation': 'true' }
            : {}),
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...(init?.headers ?? {}),
          Authorization: `Bearer ${auth.accessToken}`,
        },
        body: init?.body,
      });

      if (res.status === 401 && authTry === 0) {
        auth = await this.authenticate(credentials, { forceRefresh: true });
        continue;
      }

      if (res.status === 404 && init?.allow404Null) {
        return null;
      }

      if (res.status === 204) {
        return {};
      }

      if (!res.ok) {
        if (res.status === 409 && endpointLabel.endsWith('/answers')) {
          throw new IfoodApiError(
            'Esta avaliação já foi respondida ou teve o prazo de 6 dias encerrado no iFood (HTTP 409).',
            409,
            endpointLabel,
            { diagnosticCode: 'UPSTREAM_ERROR' }
          );
        }
        if (res.status === 400 && endpointLabel.endsWith('/answers')) {
          throw new IfoodApiError(
            'Resposta recusada pelo iFood (HTTP 400): o texto deve ter entre 10 e 300 caracteres e avaliação elegível.',
            400,
            endpointLabel,
            { diagnosticCode: 'UPSTREAM_ERROR' }
          );
        }
        throw await parseIfoodUpstreamError(res, endpointLabel);
      }

      const text = await res.text();
      if (!text.trim()) return {};
      return JSON.parse(text);
    }

    throw new IfoodApiError(
      `Não autorizado na API de Avaliações do iFood (${endpointLabel}).`,
      401,
      endpointLabel,
      { diagnosticCode: 'INVALID_CREDENTIALS' }
    );
  }

  /**
   * `GET /review/v2.0/merchants/{merchantId}/summary`
   * Retorna nota média oficial calculada sobre avaliações válidas e contagens totais.
   */
  async fetchSummary(
    credentials: EncryptedChannelCredentialsRecord
  ): Promise<IfoodReviewSummaryV2Dto> {
    const merchantId = encodeURIComponent(credentials.merchantId.trim());
    if (!merchantId) {
      throw new Error('Merchant ID é obrigatório para consultar o sumário de avaliações.');
    }
    const raw = (await this.authorizedJsonRequest(
      credentials,
      `${this.reviewBaseUrl}/merchants/${merchantId}/summary`,
      '/review/v2.0/summary'
    )) as Record<string, unknown>;

    const score = Number(raw.score ?? 0) || 0;
    const validReviewsCount =
      Math.max(0, Math.trunc(Number(raw.validReviewsCount ?? 0) || 0));
    const totalReviewsCount = Math.max(
      validReviewsCount,
      Math.trunc(Number(raw.totalReviewsCount ?? raw.totalCount ?? 0) || 0)
    );

    return {
      score: Number(score.toFixed(2)),
      validReviewsCount,
      totalReviewsCount,
    };
  }

  /**
   * `GET /review/v2.0/merchants/{merchantId}/reviews`
   * Impõe estritamente `pageSize <= 50` (critério obrigatório de homologação iFood Review v2.0).
   */
  async fetchReviews(
    credentials: EncryptedChannelCredentialsRecord,
    params?: IfoodReviewListParams
  ): Promise<IfoodReviewListResultV2Dto> {
    const merchantId = encodeURIComponent(credentials.merchantId.trim());
    if (!merchantId) {
      throw new Error('Merchant ID é obrigatório para listar avaliações.');
    }

    const page = Math.max(1, Math.trunc(params?.page ?? 1));
    const pageSize = Math.min(
      IFOOD_REVIEW_V2_MAX_PAGE_SIZE,
      Math.max(1, Math.trunc(params?.pageSize ?? 30))
    );

    const qs = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
      addCount: String(params?.addCount !== false),
      sort: params?.sort ?? 'DESC',
    });
    if (params?.dateFrom?.trim()) {
      qs.set(
        'dateFrom',
        normalizeIfoodReviewDateParam(params.dateFrom, 'start')
      );
    }
    if (params?.dateTo?.trim()) {
      qs.set('dateTo', normalizeIfoodReviewDateParam(params.dateTo, 'end'));
    }
    if (params?.status?.trim()) {
      qs.set('status', params.status.trim());
    }

    const raw = await this.authorizedJsonRequest(
      credentials,
      `${this.reviewBaseUrl}/merchants/${merchantId}/reviews?${qs.toString()}`,
      '/review/v2.0/reviews'
    );

    const rawObj =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const rawList = Array.isArray(raw)
      ? raw
      : Array.isArray(rawObj.reviews)
        ? rawObj.reviews
        : Array.isArray(rawObj.items)
          ? rawObj.items
          : Array.isArray(rawObj.data)
            ? rawObj.data
            : [];

    const reviews = rawList
      .filter(
        (x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')
      )
      .map(mapRawReviewV2)
      .filter((r) => r.id.length > 0);

    const totalCount =
      rawObj.total !== undefined
        ? Number(rawObj.total)
        : rawObj.totalCount !== undefined
          ? Number(rawObj.totalCount)
          : undefined;
    const pageCount =
      rawObj.pageCount !== undefined
        ? Number(rawObj.pageCount)
        : totalCount !== undefined && Number.isFinite(totalCount)
          ? Math.ceil(totalCount / pageSize)
          : undefined;

    const hasNextPage =
      pageCount !== undefined && Number.isFinite(pageCount)
        ? page < pageCount
        : reviews.length >= pageSize;

    return {
      page,
      pageSize,
      totalCount:
        totalCount !== undefined && Number.isFinite(totalCount)
          ? totalCount
          : undefined,
      pageCount:
        pageCount !== undefined && Number.isFinite(pageCount)
          ? pageCount
          : undefined,
      hasNextPage,
      reviews,
    };
  }

  /**
   * `GET /review/v2.0/merchants/{merchantId}/reviews/{reviewId}`
   * Retorna `null` quando `reviewId` não existe (`HTTP 404`).
   */
  async fetchReviewById(
    credentials: EncryptedChannelCredentialsRecord,
    reviewId: string
  ): Promise<IfoodReviewV2Dto | null> {
    const merchantId = encodeURIComponent(credentials.merchantId.trim());
    const safeReviewId = encodeURIComponent(reviewId.trim());
    if (!merchantId || !safeReviewId) {
      throw new Error('Merchant ID e Review ID são obrigatórios.');
    }

    const raw = await this.authorizedJsonRequest(
      credentials,
      `${this.reviewBaseUrl}/merchants/${merchantId}/reviews/${safeReviewId}`,
      '/review/v2.0/reviews/{reviewId}',
      { allow404Null: true }
    );
    if (!raw || typeof raw !== 'object') return null;
    return mapRawReviewV2(raw as Record<string, unknown>);
  }

  /**
   * `POST /review/v2.0/merchants/{merchantId}/reviews/{reviewId}/answers`
   * Valida estritamente o limite oficial de 10 a 300 caracteres antes do envio.
   */
  async postReviewAnswer(
    credentials: EncryptedChannelCredentialsRecord,
    reviewId: string,
    answerText: string,
    options?: { bypassLocalLengthGuard?: boolean }
  ): Promise<IfoodPostReviewAnswerResultV2Dto> {
    const merchantId = encodeURIComponent(credentials.merchantId.trim());
    const safeReviewId = encodeURIComponent(reviewId.trim());
    if (!merchantId || !safeReviewId) {
      throw new Error('Merchant ID e Review ID são obrigatórios.');
    }

    const cleaned = answerText.trim();
    if (
      !options?.bypassLocalLengthGuard &&
      (cleaned.length < IFOOD_REVIEW_MIN_ANSWER_LENGTH ||
        cleaned.length > IFOOD_REVIEW_MAX_ANSWER_LENGTH)
    ) {
      throw new IfoodApiError(
        `A resposta da avaliação no iFood deve ter entre ${IFOOD_REVIEW_MIN_ANSWER_LENGTH} e ${IFOOD_REVIEW_MAX_ANSWER_LENGTH} caracteres (atual: ${cleaned.length}).`,
        400,
        '/review/v2.0/reviews/{reviewId}/answers',
        { diagnosticCode: 'UPSTREAM_ERROR' }
      );
    }

    const raw = (await this.authorizedJsonRequest(
      credentials,
      `${this.reviewBaseUrl}/merchants/${merchantId}/reviews/${safeReviewId}/answers`,
      '/review/v2.0/reviews/{reviewId}/answers',
      {
        method: 'POST',
        body: JSON.stringify({ text: cleaned }),
      }
    )) as Record<string, unknown>;

    return {
      reviewId: String(raw.reviewId ?? reviewId.trim()),
      text: String(raw.text ?? cleaned),
      createdAt:
        typeof raw.createdAt === 'string' && raw.createdAt.trim()
          ? raw.createdAt.trim()
          : new Date().toISOString(),
    };
  }
}
