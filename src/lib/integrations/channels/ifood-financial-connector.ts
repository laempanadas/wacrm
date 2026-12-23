// ============================================================
// IfoodFinancialConnector — Cliente Oficial iFood Financial API v3.0 + Order API v1.0
//
// Endpoints implementados:
//   - POST https://merchant-api.ifood.com.br/authentication/v1.0/oauth/token
//   - GET  https://merchant-api.ifood.com.br/financial/v3.0/merchants/{merchantId}/sales
//   - GET  https://merchant-api.ifood.com.br/financial/v3.0/merchants/{merchantId}/financial-events (janelas <= 33 dias)
//   - GET  https://merchant-api.ifood.com.br/financial/v3.0/merchants/{merchantId}/settlements
//   - GET  https://merchant-api.ifood.com.br/financial/v3.0/merchants/{merchantId}/anticipations
//   - POST https://merchant-api.ifood.com.br/financial/v3.0/merchants/{merchantId}/reconciliation/on-demand
//   - GET  https://merchant-api.ifood.com.br/financial/v3.0/merchants/{merchantId}/reconciliation/on-demand/{requestId}
//   - GET  https://merchant-api.ifood.com.br/order/v1.0/orders/{orderId}
// ============================================================

import { createHash } from 'node:crypto';
import { decrypt, encrypt } from '@/lib/whatsapp/encryption';
import { toCents } from '@/lib/finance/money';
import type {
  ComputedMenuItemCost,
  FinancialLedgerEvent,
  FinancialSettlement,
  LedgerDirection,
  LedgerEventType,
  MenuItemChannelMapping,
} from '@/lib/finance/types';
import type {
  ChannelAuthResult,
  ChannelFinancialConnector,
  ConnectorPaginatedResult,
  ConnectorPaginationParams,
  DateWindowRange,
  EncryptedChannelCredentialsRecord,
  IfoodAnticipationV3Dto,
  IfoodErrorDiagnosticCode,
  IfoodFinancialEventV3Dto,
  IfoodOnDemandReconciliationResponseDto,
  IfoodOrderDetailsV1Dto,
  IfoodOrderItemV1Dto,
  IfoodSaleV3Dto,
  IfoodSettlementV3Dto,
  IfoodUserCodeResponseDto,
} from './types';

function resolveIfoodRootOrigin(): string {
  const custom = process.env.IFOOD_API_PROXY_BASE_URL?.trim();
  if (custom && /^https?:\/\//i.test(custom)) {
    return custom.replace(/\/+$/, '');
  }
  return 'https://merchant-api.ifood.com.br';
}

export const IFOOD_AUTH_V1_TOKEN_URL =
  'https://merchant-api.ifood.com.br/authentication/v1.0/oauth/token';
export const IFOOD_AUTH_V1_USER_CODE_URL =
  'https://merchant-api.ifood.com.br/authentication/v1.0/oauth/userCode';
export const IFOOD_MERCHANT_V1_BASE_URL =
  'https://merchant-api.ifood.com.br/merchant/v1.0';
export const IFOOD_FINANCIAL_V3_BASE_URL =
  'https://merchant-api.ifood.com.br/financial/v3.0';
export const IFOOD_ORDER_V1_BASE_URL =
  'https://merchant-api.ifood.com.br/order/v1.0';
export const IFOOD_MAX_EVENTS_WINDOW_DAYS = 33;
export const IFOOD_MAX_SALES_WINDOW_DAYS = 7;
export const IFOOD_MAX_SETTLEMENTS_WINDOW_DAYS = 30;
export const IFOOD_MAX_PAGES_SAFETY_LIMIT = 50;
export const IFOOD_DEFAULT_USER_AGENT =
  'LaEmpanadasCRM/1.0 (iFood-Merchant-Integration; +https://laempanadas.com.br)';

/**
 * Remove caracteres invisíveis de cópia/cola (zero-width spaces, BOM, NBSP) e aspas externas acidentais.
 */
export function sanitizeCredentialInput(raw: string): string {
  return raw
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim();
}

export class IfoodApiError extends Error {
  readonly status: number;
  readonly endpoint: string;
  readonly diagnosticCode: IfoodErrorDiagnosticCode;
  readonly upstreamCode: string | null;
  readonly referenceId: string | null;

  constructor(
    message: string,
    status: number,
    endpoint: string,
    options?: {
      diagnosticCode?: IfoodErrorDiagnosticCode;
      upstreamCode?: string | null;
      referenceId?: string | null;
    }
  ) {
    super(message);
    this.name = 'IfoodApiError';
    this.status = status;
    this.endpoint = endpoint;
    this.diagnosticCode = options?.diagnosticCode ?? 'UPSTREAM_ERROR';
    this.upstreamCode = options?.upstreamCode ?? null;
    this.referenceId = options?.referenceId ?? null;
  }
}

function extractSafeUpstreamJsonError(rawBody: string): {
  code: string | null;
  message: string | null;
} {
  if (!rawBody.trim()) return { code: null, message: null };
  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    const errObj =
      parsed.error && typeof parsed.error === 'object'
        ? (parsed.error as Record<string, unknown>)
        : parsed;
    const code =
      typeof errObj.code === 'string' && errObj.code.trim()
        ? errObj.code.trim().slice(0, 80)
        : null;
    const rawMsg =
      typeof errObj.message === 'string'
        ? errObj.message
        : typeof parsed.message === 'string'
          ? parsed.message
          : null;
    const message = rawMsg ? rawMsg.trim().slice(0, 220) : null;
    return { code, message };
  } catch {
    return { code: null, message: null };
  }
}

export async function parseIfoodUpstreamError(
  res: Response,
  endpoint: string
): Promise<IfoodApiError> {
  const serverHeader = (res.headers.get('server') ?? '').toLowerCase();
  const cfId = res.headers.get('x-amz-cf-id')?.trim().slice(0, 36) ?? null;
  const rawBody = await res.text().catch(() => '');
  const { code: upstreamCode, message: upstreamMessage } =
    extractSafeUpstreamJsonError(rawBody);

  const htmlRefMatch = rawBody.match(/Reference\s*#?\s*([A-Za-z0-9._-]{6,64})/i);
  const referenceId = htmlRefMatch?.[1] ?? cfId;
  const isCloudFrontWaf =
    res.status === 403 &&
    (serverHeader.includes('cloudfront') ||
      /cloudfront|request blocked|access denied.*country|generated by cloudfront/i.test(
        rawBody
      ) ||
      (!serverHeader.includes('ifood') && !upstreamCode && !upstreamMessage));

  const isAuthEndpoint = endpoint.includes('/authentication/');

  if (isCloudFrontWaf) {
    const region = process.env.VERCEL_REGION?.trim();
    const regionNote = region ? ` — região do servidor: ${region}` : '';
    const refNote = referenceId ? ` (Ref: ${referenceId})` : '';
    return new IfoodApiError(
      `Bloqueio de rede/IP no firewall CloudFront do iFood (HTTP 403${regionNote})${refNote}. Suas credenciais NÃO foram recusadas: o firewall de borda do iFood bloqueou o IP de saída da nuvem. Aguarde o deploy na região São Paulo (gru1) ou configure IFOOD_API_PROXY_BASE_URL.`,
      403,
      endpoint,
      {
        diagnosticCode: 'CLOUDFRONT_WAF_BLOCK',
        upstreamCode,
        referenceId,
      }
    );
  }

  const combinedMsg = `${upstreamCode ?? ''} ${upstreamMessage ?? ''}`.toLowerCase();

  if (
    isAuthEndpoint &&
    (combinedMsg.includes('grant type not authorized') ||
      combinedMsg.includes('unauthorized_client') ||
      combinedMsg.includes('granttype'))
  ) {
    if (endpoint.includes('/userCode')) {
      return new IfoodApiError(
        'Este aplicativo iFood é Centralizado (client_credentials) e não utiliza código de loja (userCode). Use diretamente o botão "Testar OAuth2".',
        res.status,
        endpoint,
        {
          diagnosticCode: 'UPSTREAM_ERROR',
          upstreamCode,
          referenceId,
        }
      );
    }
    return new IfoodApiError(
      'Este aplicativo iFood usa autorização por código de loja (Fluxo Distribuído userCode). Clique em "Autorizar Loja via Código iFood" para concluir o vínculo.',
      res.status,
      endpoint,
      {
        diagnosticCode: 'DISTRIBUTED_FLOW_REQUIRED',
        upstreamCode,
        referenceId,
      }
    );
  }

  if (isAuthEndpoint && combinedMsg.includes('client not found')) {
    return new IfoodApiError(
      `Client ID não encontrado no iFood (HTTP ${res.status}). Confira se copiou os 36 caracteres completos do Client ID no Portal iFood Developer.`,
      res.status,
      endpoint,
      {
        diagnosticCode: 'CLIENT_NOT_FOUND',
        upstreamCode,
        referenceId,
      }
    );
  }

  if (isAuthEndpoint && res.status === 401) {
    return new IfoodApiError(
      'Client Secret inválido para este Client ID no iFood (HTTP 401). Gere ou copie novamente o Client Secret no Portal iFood Developer.',
      401,
      endpoint,
      {
        diagnosticCode: 'INVALID_CREDENTIALS',
        upstreamCode,
        referenceId,
      }
    );
  }

  if (!isAuthEndpoint && res.status === 403) {
    const detail = upstreamMessage ? ` (${upstreamMessage})` : '';
    return new IfoodApiError(
      `Acesso negado à loja no iFood em ${endpoint} (HTTP 403)${detail}. Verifique no Portal iFood Developer se o módulo Financial está ativo neste aplicativo e vinculado à loja.`,
      403,
      endpoint,
      {
        diagnosticCode: 'MERCHANT_FORBIDDEN',
        upstreamCode,
        referenceId,
      }
    );
  }

  const detail = upstreamMessage ? ` Detalhe iFood: ${upstreamMessage}` : '';
  return new IfoodApiError(
    isAuthEndpoint
      ? `Falha na autenticação OAuth2 do iFood (HTTP ${res.status}).${detail}`
      : `Erro na API do iFood em ${endpoint} (HTTP ${res.status}).${detail}`,
    res.status,
    endpoint,
    {
      diagnosticCode: 'UPSTREAM_ERROR',
      upstreamCode,
      referenceId,
    }
  );
}

export function encryptChannelSecret(plainSecret: string): string {
  return encrypt(sanitizeCredentialInput(plainSecret));
}

export function decryptChannelSecret(encryptedSecret: string): string {
  return decrypt(encryptedSecret);
}

export function validateIfoodWindow(
  range: DateWindowRange,
  maxWindowDays: number
): void {
  const start = new Date(`${range.beginDate}T00:00:00Z`);
  const end = new Date(`${range.endDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new Error(
      'Datas inválidas para consulta na API Financial v3.0 do iFood.'
    );
  }
  if (end.getTime() < start.getTime()) {
    throw new Error('Data final não pode ser anterior à data inicial.');
  }
  const inclusiveDays =
    Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1;
  if (inclusiveDays > maxWindowDays) {
    throw new Error(
      `A API iFood Financial v3.0 permite janela máxima de ${maxWindowDays} dias por requisição (solicitado: ${inclusiveDays} dias). Use splitDateRangeIntoIfoodWindows().`
    );
  }
}

export function validateIfood33DayWindow(range: DateWindowRange): void {
  validateIfoodWindow(range, IFOOD_MAX_EVENTS_WINDOW_DAYS);
}

function extractMaxAllowedDaysFromError(err: unknown): number | null {
  if (!(err instanceof Error)) return null;
  const match = err.message.match(
    /maximum allowed search range is\s+(\d+)\s+days/i
  );
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 2 ? parsed : null;
}

export function splitDateRangeIntoIfoodWindows(
  beginDate: string,
  endDate: string,
  maxWindowDays: number = IFOOD_MAX_EVENTS_WINDOW_DAYS
): DateWindowRange[] {
  const start = new Date(`${beginDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    end < start
  ) {
    return [];
  }

  const windows: DateWindowRange[] = [];
  let cursor = start.getTime();
  const maxSpanMs = (Math.max(1, maxWindowDays) - 1) * 86_400_000;

  while (cursor <= end.getTime()) {
    const chunkEnd = Math.min(end.getTime(), cursor + maxSpanMs);
    windows.push({
      beginDate: new Date(cursor).toISOString().slice(0, 10),
      endDate: new Date(chunkEnd).toISOString().slice(0, 10),
    });
    cursor = chunkEnd + 86_400_000;
  }

  return windows;
}

function mapIfoodEventType(rawType: string): {
  eventType: LedgerEventType;
  defaultDirection: LedgerDirection;
} {
  switch ((rawType || '').trim().toUpperCase()) {
    case 'ORDER_PAYMENT':
    case 'SALE':
    case 'CONCLUDED':
      return { eventType: 'SALE', defaultDirection: 'CREDIT' };
    case 'COMMISSION':
    case 'IFOOD_COMMISSION':
      return { eventType: 'COMMISSION', defaultDirection: 'DEBIT' };
    case 'TRANSACTION_FEE':
    case 'PAYMENT_FEE':
    case 'PAYMENT_TRANSACTION_FEE':
      return { eventType: 'PAYMENT_FEE', defaultDirection: 'DEBIT' };
    case 'ANTICIPATION_FEE':
    case 'ANTICIPATION':
      return { eventType: 'ANTICIPATION_FEE', defaultDirection: 'DEBIT' };
    case 'ORDER_CANCELLATION':
    case 'CHARGEBACK':
    case 'REFUND':
    case 'CANCELLATION':
      return { eventType: 'REFUND', defaultDirection: 'DEBIT' };
    case 'DELIVERY_FEE':
    case 'LOGISTICS_FEE':
      return { eventType: 'DELIVERY_FEE', defaultDirection: 'DEBIT' };
    case 'IFOOD_SUBSIDY':
    case 'SUBSIDY':
    case 'VOUCHER_IFOOD':
      return { eventType: 'SUBSIDY', defaultDirection: 'CREDIT' };
    case 'MERCHANT_PROMOTION':
    case 'MERCHANT_DISCOUNT':
    case 'VOUCHER_MERCHANT':
      return { eventType: 'MERCHANT_DISCOUNT', defaultDirection: 'DEBIT' };
    case 'TAX_RETENTION':
    case 'ISS_RETENTION':
    case 'TAX':
      return { eventType: 'TAX', defaultDirection: 'DEBIT' };
    case 'ADJUSTMENT':
    default:
      return { eventType: 'ADJUSTMENT', defaultDirection: 'CREDIT' };
  }
}

export interface ResolvedOrderItemCmvRow {
  menuItemId: string | null;
  externalSku: string | null;
  name: string;
  quantity: number;
  unitPriceCents: number;
  unitCostCmvCents: number;
}

/**
 * Resolve o CMV total e linha a linha de um pedido vindo da Order API v1.0 do iFood
 * cruzando `externalCode` (item principal + complementos/opções) com `menu_item_channel_mappings` e `menu_items`.
 */
export function resolveIfoodOrderCmvFromCatalog(params: {
  orderDetails: IfoodOrderDetailsV1Dto;
  computedCatalogCosts: ComputedMenuItemCost[];
  channelMappings: MenuItemChannelMapping[];
}): {
  totalCmvCents: number;
  matchedItemsCount: number;
  unmatchedSkus: string[];
  resolvedItems: ResolvedOrderItemCmvRow[];
} {
  const byMenuId = new Map(
    params.computedCatalogCosts.map((c) => [c.menuItemId, c])
  );
  const byExternalSku = new Map<string, ComputedMenuItemCost>();
  const byInternalSku = new Map<string, ComputedMenuItemCost>();
  const byNormalizedName = new Map<string, ComputedMenuItemCost>();

  const norm = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();

  for (const c of params.computedCatalogCosts) {
    if (c.sku) byInternalSku.set(c.sku.trim().toLowerCase(), c);
    byNormalizedName.set(norm(c.name), c);
  }
  for (const m of params.channelMappings) {
    if (m.channel === 'IFOOD' && m.external_sku) {
      const target = byMenuId.get(m.menu_item_id);
      if (target) {
        byExternalSku.set(m.external_sku.trim().toLowerCase(), target);
      }
    }
  }

  let totalCmvCents = 0;
  let matchedItemsCount = 0;
  const unmatchedSkusSet = new Set<string>();
  const resolvedItems: ResolvedOrderItemCmvRow[] = [];

  for (const item of params.orderDetails.items ?? []) {
    const extKey = (item.externalCode || '').trim().toLowerCase();
    const matched = extKey
      ? (byExternalSku.get(extKey) ?? byInternalSku.get(extKey))
      : byNormalizedName.get(norm(item.name || ''));

    const qty = Math.max(0, Number(item.quantity) || 0);
    if (qty <= 0) continue;

    let optionsUnitCmvCents = 0;
    for (const opt of item.options ?? []) {
      const optKey = (opt.externalCode || '').trim().toLowerCase();
      const optMatched = optKey
        ? (byExternalSku.get(optKey) ?? byInternalSku.get(optKey))
        : byNormalizedName.get(norm(opt.name || ''));
      const optQty = Math.max(0, Number(opt.quantity) || 0);
      if (optMatched && optQty > 0) {
        optionsUnitCmvCents += Math.round(optQty * optMatched.unitCmvCents);
      } else if (optKey) {
        unmatchedSkusSet.add(opt.externalCode!);
      }
    }

    const baseUnitCmv = matched ? matched.unitCmvDeliveryCents : 0;
    const combinedUnitCmv = baseUnitCmv + optionsUnitCmvCents;

    if (matched) {
      matchedItemsCount += 1;
      totalCmvCents += Math.round(qty * combinedUnitCmv);
    } else {
      if (extKey) unmatchedSkusSet.add(item.externalCode!);
      if (optionsUnitCmvCents > 0) {
        totalCmvCents += Math.round(qty * optionsUnitCmvCents);
      }
    }

    resolvedItems.push({
      menuItemId: matched?.menuItemId ?? null,
      externalSku: item.externalCode ?? matched?.sku ?? null,
      name: item.name || matched?.name || 'Item iFood',
      quantity: qty,
      unitPriceCents: toCents(Number(item.unitPrice) || 0),
      unitCostCmvCents: combinedUnitCmv,
    });
  }

  return {
    totalCmvCents,
    matchedItemsCount,
    unmatchedSkus: Array.from(unmatchedSkusSet),
    resolvedItems,
  };
}

function toIsoDateStr(raw: unknown, fallback: string): string {
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw.trim())) {
    return raw.trim().slice(0, 10);
  }
  return fallback;
}

function unwrapPaginatedEnvelope<T>(
  rawJson: unknown,
  requestedPage: number,
  requestedSize: number,
  listKeys: string[],
  mapper: (rawItem: Record<string, unknown>, idx: number) => T
): ConnectorPaginatedResult<T> {
  if (Array.isArray(rawJson)) {
    const items = rawJson
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map(mapper);
    return {
      page: requestedPage,
      size: requestedSize,
      totalElements: items.length,
      totalPages: 1,
      hasNextPage: items.length >= requestedSize,
      items,
    };
  }

  const obj =
    rawJson && typeof rawJson === 'object'
      ? (rawJson as Record<string, unknown>)
      : {};

  let rawArray: unknown[] = [];
  for (const key of [
    ...listKeys,
    'items',
    'content',
    'data',
    'results',
    'elements',
  ]) {
    if (Array.isArray(obj[key])) {
      rawArray = obj[key] as unknown[];
      break;
    }
  }

  const items = rawArray
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map(mapper);

  const page = Number(obj.page ?? obj.number ?? requestedPage) || requestedPage;
  const size = Number(obj.size ?? obj.pageSize ?? requestedSize) || requestedSize;
  const totalPages =
    obj.totalPages !== undefined ? Number(obj.totalPages) : undefined;
  const totalElements =
    obj.totalElements !== undefined
      ? Number(obj.totalElements)
      : obj.total !== undefined
        ? Number(obj.total)
        : undefined;

  const hasNextPage =
    typeof obj.hasNextPage === 'boolean'
      ? obj.hasNextPage
      : typeof obj.hasNext === 'boolean'
        ? obj.hasNext
        : totalPages !== undefined && Number.isFinite(totalPages)
          ? page < totalPages
          : items.length >= size && size > 0;

  return {
    page,
    size,
    totalElements,
    totalPages,
    hasNextPage,
    items,
  };
}

export interface IfoodConnectorOptions {
  fetchFn?: typeof fetch;
  authUrl?: string;
  userCodeUrl?: string;
  merchantBaseUrl?: string;
  financialBaseUrl?: string;
  orderBaseUrl?: string;
  requestTimeoutMs?: number;
  maxRetries?: number;
  homologationMode?: boolean;
}

export class IfoodFinancialConnector
  implements
    ChannelFinancialConnector<
      IfoodSaleV3Dto,
      IfoodFinancialEventV3Dto,
      IfoodSettlementV3Dto,
      IfoodAnticipationV3Dto,
      IfoodOrderDetailsV1Dto
    >
{
  readonly channel = 'IFOOD' as const;
  readonly apiBaseUrl: string;
  readonly orderBaseUrl: string;
  readonly merchantBaseUrl: string;
  readonly authUrl: string;
  readonly userCodeUrl: string;
  readonly maxEventsWindowDays = IFOOD_MAX_EVENTS_WINDOW_DAYS;
  readonly homologationMode: boolean;

  private readonly fetchFn: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;
  private cachedToken: {
    cacheKey: string;
    accessToken: string;
    expiresAtMs: number;
  } | null = null;

  constructor(options?: IfoodConnectorOptions) {
    const origin = resolveIfoodRootOrigin();
    this.fetchFn = options?.fetchFn ?? globalThis.fetch;
    this.authUrl =
      options?.authUrl ?? `${origin}/authentication/v1.0/oauth/token`;
    this.userCodeUrl =
      options?.userCodeUrl ?? `${origin}/authentication/v1.0/oauth/userCode`;
    this.merchantBaseUrl =
      options?.merchantBaseUrl ?? `${origin}/merchant/v1.0`;
    this.apiBaseUrl = options?.financialBaseUrl ?? `${origin}/financial/v3.0`;
    this.orderBaseUrl = options?.orderBaseUrl ?? `${origin}/order/v1.0`;
    this.requestTimeoutMs = options?.requestTimeoutMs ?? 25_000;
    this.maxRetries = options?.maxRetries ?? 2;
    this.homologationMode = Boolean(options?.homologationMode);
  }

  private buildCacheKey(creds: EncryptedChannelCredentialsRecord): string {
    return `${creds.accountId}:${sanitizeCredentialInput(creds.merchantId ?? '')}:${sanitizeCredentialInput(creds.clientId)}`;
  }

  private parseTokenPayload(
    json: Record<string, unknown>,
    cacheKey?: string
  ): ChannelAuthResult {
    const accessToken = String(
      json.accessToken ?? json.access_token ?? ''
    ).trim();
    if (!accessToken) {
      throw new IfoodApiError(
        'Resposta OAuth2 do iFood não retornou accessToken.',
        502,
        '/authentication/v1.0/oauth/token'
      );
    }

    const expiresInSeconds = Math.max(
      60,
      Number(json.expiresIn ?? json.expires_in ?? 3600) || 3600
    );
    const expiresAtMs = Date.now() + expiresInSeconds * 1000;
    const refreshToken =
      typeof json.refreshToken === 'string' && json.refreshToken.trim()
        ? json.refreshToken.trim()
        : typeof json.refresh_token === 'string' && json.refresh_token.trim()
          ? json.refresh_token.trim()
          : null;

    if (cacheKey) {
      this.cachedToken = {
        cacheKey,
        accessToken,
        expiresAtMs,
      };
    }

    return {
      accessToken,
      refreshToken,
      expiresInSeconds,
      expiresAtIso: new Date(expiresAtMs).toISOString(),
      fromCache: false,
    };
  }

  /**
   * Etapa 1 do Fluxo Distribuído iFood: gera `userCode` e `verificationUrlComplete`
   * para o dono autorizar no Portal do Parceiro iFood.
   */
  async requestUserCode(clientId: string): Promise<IfoodUserCodeResponseDto> {
    const cleanClientId = sanitizeCredentialInput(clientId);
    if (!cleanClientId) {
      throw new Error('Client ID do iFood é obrigatório para gerar o código.');
    }

    const form = new URLSearchParams({ clientId: cleanClientId });
    const res = await this.rawFetchWithRetry(this.userCodeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    });

    if (!res.ok) {
      throw await parseIfoodUpstreamError(
        res,
        '/authentication/v1.0/oauth/userCode'
      );
    }

    const json = (await res.json()) as Record<string, unknown>;
    const userCode = String(json.userCode ?? '').trim();
    const authorizationCodeVerifier = String(
      json.authorizationCodeVerifier ?? ''
    ).trim();
    const verificationUrl = String(
      json.verificationUrl ?? 'https://portal.ifood.com.br/apps/code'
    ).trim();
    const verificationUrlComplete = String(
      json.verificationUrlComplete ??
        `${verificationUrl}?c=${encodeURIComponent(userCode)}`
    ).trim();

    if (!userCode || !authorizationCodeVerifier) {
      throw new IfoodApiError(
        'Resposta incompleta do iFood ao gerar userCode.',
        502,
        '/authentication/v1.0/oauth/userCode'
      );
    }

    return {
      userCode,
      authorizationCodeVerifier,
      verificationUrl,
      verificationUrlComplete,
      expiresIn: Number(json.expiresIn ?? 600) || 600,
    };
  }

  /**
   * Etapa 2 do Fluxo Distribuído iFood: troca `authorizationCode` + `authorizationCodeVerifier`
   * por `accessToken` + `refreshToken` permanente.
   */
  async exchangeAuthorizationCode(params: {
    accountId: string;
    merchantId?: string;
    clientId: string;
    clientSecretEncrypted: string;
    authorizationCode: string;
    authorizationCodeVerifier: string;
  }): Promise<ChannelAuthResult> {
    const cleanClientId = sanitizeCredentialInput(params.clientId);
    const cleanAuthCode = sanitizeCredentialInput(params.authorizationCode);
    const cleanVerifier = sanitizeCredentialInput(
      params.authorizationCodeVerifier
    );
    if (!cleanClientId || !cleanAuthCode || !cleanVerifier) {
      throw new Error(
        'Código de autorização do Portal do Parceiro iFood é obrigatório.'
      );
    }

    const clientSecret = sanitizeCredentialInput(
      decryptChannelSecret(params.clientSecretEncrypted)
    );

    const form = new URLSearchParams({
      grantType: 'authorization_code',
      clientId: cleanClientId,
      clientSecret,
      authorizationCode: cleanAuthCode,
      authorizationCodeVerifier: cleanVerifier,
    });

    const res = await this.rawFetchWithRetry(this.authUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    });

    if (!res.ok) {
      throw await parseIfoodUpstreamError(
        res,
        '/authentication/v1.0/oauth/token'
      );
    }

    const json = (await res.json()) as Record<string, unknown>;
    const cacheKey = `${params.accountId}:${sanitizeCredentialInput(params.merchantId ?? '')}:${cleanClientId}`;
    return this.parseTokenPayload(json, cacheKey);
  }

  async authenticate(
    credentials: EncryptedChannelCredentialsRecord,
    options?: { forceRefresh?: boolean }
  ): Promise<ChannelAuthResult> {
    const cleanClientId = sanitizeCredentialInput(credentials.clientId ?? '');
    if (!cleanClientId || !credentials.clientSecretEncrypted?.trim()) {
      throw new Error(
        'Credenciais do iFood incompletas (clientId e clientSecret são obrigatórios).'
      );
    }

    const nowMs = Date.now();
    const safetyBufferMs = 5 * 60 * 1000; // 5 minutos de folga antes de expirar
    const cacheKey = this.buildCacheKey(credentials);

    if (!options?.forceRefresh) {
      if (
        this.cachedToken &&
        this.cachedToken.cacheKey === cacheKey &&
        this.cachedToken.expiresAtMs - nowMs > safetyBufferMs
      ) {
        return {
          accessToken: this.cachedToken.accessToken,
          expiresInSeconds: Math.floor(
            (this.cachedToken.expiresAtMs - nowMs) / 1000
          ),
          expiresAtIso: new Date(this.cachedToken.expiresAtMs).toISOString(),
          fromCache: true,
        };
      }

      if (credentials.accessTokenEncrypted && credentials.tokenExpiresAt) {
        const persistedExpMs = Date.parse(credentials.tokenExpiresAt);
        if (
          Number.isFinite(persistedExpMs) &&
          persistedExpMs - nowMs > safetyBufferMs
        ) {
          try {
            const decryptedToken = decryptChannelSecret(
              credentials.accessTokenEncrypted
            );
            if (decryptedToken) {
              this.cachedToken = {
                cacheKey,
                accessToken: decryptedToken,
                expiresAtMs: persistedExpMs,
              };
              return {
                accessToken: decryptedToken,
                expiresInSeconds: Math.floor((persistedExpMs - nowMs) / 1000),
                expiresAtIso: new Date(persistedExpMs).toISOString(),
                fromCache: true,
              };
            }
          } catch {
            // Se falhar ao decifrar token antigo em cache, solicita novo via OAuth2
          }
        }
      }
    }

    const clientSecret = sanitizeCredentialInput(
      decryptChannelSecret(credentials.clientSecretEncrypted)
    );

    if (credentials.refreshTokenEncrypted) {
      let refreshToken = '';
      try {
        refreshToken = sanitizeCredentialInput(
          decryptChannelSecret(credentials.refreshTokenEncrypted)
        );
      } catch {
        refreshToken = '';
      }

      if (refreshToken) {
        const refreshForm = new URLSearchParams({
          grantType: 'refresh_token',
          clientId: cleanClientId,
          clientSecret,
          refreshToken,
        });
        const refreshRes = await this.rawFetchWithRetry(this.authUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: refreshForm.toString(),
        });

        if (refreshRes.ok) {
          const json = (await refreshRes.json()) as Record<string, unknown>;
          const parsed = this.parseTokenPayload(json, cacheKey);
          return {
            ...parsed,
            refreshToken: parsed.refreshToken ?? refreshToken,
          };
        }

        // Se o erro for de rede/CloudFront (403 WAF), propaga imediatamente em vez de mascarar
        if (refreshRes.status === 403 || refreshRes.status >= 500) {
          throw await parseIfoodUpstreamError(
            refreshRes,
            '/authentication/v1.0/oauth/token'
          );
        }
      }
    }

    const form = new URLSearchParams({
      grantType: 'client_credentials',
      clientId: cleanClientId,
      clientSecret,
    });

    const res = await this.rawFetchWithRetry(this.authUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    });

    if (!res.ok) {
      throw await parseIfoodUpstreamError(
        res,
        '/authentication/v1.0/oauth/token'
      );
    }

    const json = (await res.json()) as Record<string, unknown>;
    return this.parseTokenPayload(json, cacheKey);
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
      incoming.forEach((value, key) => {
        mergedHeaders.set(key, value);
      });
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
        throw await parseIfoodUpstreamError(res, endpointLabel);
      }

      const text = await res.text();
      if (!text.trim()) return {};
      return JSON.parse(text);
    }

    throw new IfoodApiError(
      `Não autorizado na API do iFood (${endpointLabel}).`,
      401,
      endpointLabel,
      { diagnosticCode: 'INVALID_CREDENTIALS' }
    );
  }

  /**
   * Descobre automaticamente as lojas (`merchantId` UUID + nome) vinculadas ao `clientId`/`clientSecret`
   * através de `GET /merchant/v1.0/merchants` — evitando que o dono precise procurar o UUID manualmente.
   */
  async discoverMerchants(
    credentials: EncryptedChannelCredentialsRecord
  ): Promise<Array<{ id: string; name: string }>> {
    const raw = await this.authorizedJsonRequest(
      credentials,
      `${this.merchantBaseUrl}/merchants`,
      '/merchant/v1.0/merchants'
    );
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (m): m is Record<string, unknown> =>
          Boolean(m && typeof m === 'object' && typeof (m as Record<string, unknown>).id === 'string')
      )
      .map((m) => ({
        id: String(m.id).trim(),
        name: String(m.name ?? m.corporateName ?? 'Loja iFood').trim(),
      }))
      .filter((m) => m.id.length > 0);
  }

  async fetchSales(
    credentials: EncryptedChannelCredentialsRecord,
    range: DateWindowRange,
    pagination?: ConnectorPaginationParams
  ): Promise<ConnectorPaginatedResult<IfoodSaleV3Dto>> {
    validateIfoodWindow(range, 8);
    const page = Math.max(1, pagination?.page ?? 1);
    const size = Math.min(200, Math.max(1, pagination?.size ?? 100));
    const merchantId = encodeURIComponent(credentials.merchantId.trim());

    const qs = new URLSearchParams({
      beginSalesDate: range.beginDate,
      endSalesDate: range.endDate,
      page: String(page),
      size: String(size),
    });

    const url = `${this.apiBaseUrl}/merchants/${merchantId}/sales?${qs.toString()}`;
    const raw = await this.authorizedJsonRequest(
      credentials,
      url,
      '/financial/v3.0/sales'
    );

    return unwrapPaginatedEnvelope<IfoodSaleV3Dto>(
      raw,
      page,
      size,
      ['sales'],
      (r) => ({
        orderId: String(r.orderId ?? r.id ?? ''),
        shortOrderNumber:
          typeof r.shortOrderNumber === 'string'
            ? r.shortOrderNumber
            : undefined,
        orderDate: String(r.orderDate ?? r.createdAt ?? range.beginDate),
        orderStatus: String(r.orderStatus ?? r.status ?? 'CONCLUDED'),
        salesChannel:
          typeof r.salesChannel === 'string' ? r.salesChannel : 'IFOOD',
        grossValue: Number(r.grossValue ?? r.grossAmount ?? r.bagValue ?? 0) || 0,
        deliveryFee: Number(r.deliveryFee ?? 0) || 0,
        merchantDiscount: Number(r.merchantDiscount ?? 0) || 0,
        ifoodSubsidy: Number(r.ifoodSubsidy ?? r.subsidy ?? 0) || 0,
        commissionValue: Number(r.commissionValue ?? r.commission ?? 0) || 0,
        paymentTransactionFee:
          Number(r.paymentTransactionFee ?? r.transactionFee ?? 0) || 0,
        netValue: Number(r.netValue ?? r.netAmount ?? 0) || 0,
        paymentMethod:
          typeof r.paymentMethod === 'string' ? r.paymentMethod : undefined,
        expectedSettlementDate:
          typeof r.expectedSettlementDate === 'string'
            ? r.expectedSettlementDate
            : undefined,
      })
    );
  }

  async fetchFinancialEvents(
    credentials: EncryptedChannelCredentialsRecord,
    range: DateWindowRange,
    pagination?: ConnectorPaginationParams
  ): Promise<ConnectorPaginatedResult<IfoodFinancialEventV3Dto>> {
    validateIfood33DayWindow(range);
    const page = Math.max(1, pagination?.page ?? 1);
    const size = Math.min(200, Math.max(1, pagination?.size ?? 100));
    const merchantId = encodeURIComponent(credentials.merchantId.trim());

    const qs = new URLSearchParams({
      beginDate: range.beginDate,
      endDate: range.endDate,
      page: String(page),
      size: String(size),
    });

    const url = `${this.apiBaseUrl}/merchants/${merchantId}/financial-events?${qs.toString()}`;
    const raw = await this.authorizedJsonRequest(
      credentials,
      url,
      '/financial/v3.0/financial-events'
    );

    return unwrapPaginatedEnvelope<IfoodFinancialEventV3Dto>(
      raw,
      page,
      size,
      ['financialEvents', 'events'],
      (r, idx) => {
        const orderId =
          typeof r.orderId === 'string' && r.orderId.trim()
            ? r.orderId.trim()
            : typeof r.referenceId === 'string' && r.referenceId.trim()
              ? r.referenceId.trim()
              : null;
        const eventType = String(
          r.eventType ?? r.type ?? r.name ?? 'ADJUSTMENT'
        );
        const amount = Number(r.amount ?? r.value ?? 0) || 0;
        const compDate = toIsoDateStr(
          r.competenceDate ?? r.eventDate ?? r.createdAt,
          range.beginDate
        );
        const fallbackId = createHash('sha256')
          .update(
            `${credentials.merchantId}:${orderId ?? ''}:${eventType}:${amount}:${compDate}:${page}:${idx}`
          )
          .digest('hex')
          .slice(0, 24);

        return {
          eventId: String(r.eventId ?? r.id ?? `ifd-evt-${fallbackId}`),
          merchantId: String(r.merchantId ?? credentials.merchantId),
          orderId,
          eventType,
          trigger: typeof r.trigger === 'string' ? r.trigger : undefined,
          amount,
          direction:
            r.direction === 'CREDIT' || r.direction === 'DEBIT'
              ? r.direction
              : undefined,
          competenceDate: compDate,
          expectedSettlementDate:
            typeof r.expectedSettlementDate === 'string'
              ? toIsoDateStr(r.expectedSettlementDate, compDate)
              : typeof r.paymentDate === 'string'
                ? toIsoDateStr(r.paymentDate, compDate)
                : null,
          hasSettlementImpact: r.hasSettlementImpact !== false,
          cancellationCode:
            typeof r.cancellationCode === 'string' ? r.cancellationCode : null,
          cancellationDescription:
            typeof r.cancellationDescription === 'string'
              ? r.cancellationDescription
              : null,
          description:
            typeof r.description === 'string' ? r.description : null,
        };
      }
    );
  }

  async fetchSettlements(
    credentials: EncryptedChannelCredentialsRecord,
    range: DateWindowRange,
    pagination?: ConnectorPaginationParams
  ): Promise<ConnectorPaginatedResult<IfoodSettlementV3Dto>> {
    const page = Math.max(1, pagination?.page ?? 1);
    const size = Math.min(200, Math.max(1, pagination?.size ?? 100));
    const merchantId = encodeURIComponent(credentials.merchantId.trim());

    const qs = new URLSearchParams({
      beginPaymentDate: range.beginDate,
      endPaymentDate: range.endDate,
      page: String(page),
      size: String(size),
    });

    const url = `${this.apiBaseUrl}/merchants/${merchantId}/settlements?${qs.toString()}`;
    const raw = await this.authorizedJsonRequest(
      credentials,
      url,
      '/financial/v3.0/settlements'
    );

    return unwrapPaginatedEnvelope<IfoodSettlementV3Dto>(
      raw,
      page,
      size,
      ['settlements'],
      (r, idx) => {
        const origDate = toIsoDateStr(
          r.originalPaymentDate ?? r.paymentDate ?? r.expectedDate,
          range.beginDate
        );
        const rawType = String(r.type ?? 'REPASSE').toUpperCase();
        const type: IfoodSettlementV3Dto['type'] =
          rawType === 'REGISTRO_RECEBIVEIS' || rawType === 'BOLETO'
            ? rawType
            : 'REPASSE';
        const rawStatus = String(r.status ?? 'SCHEDULED').toUpperCase();
        const status: IfoodSettlementV3Dto['status'] =
          rawStatus === 'PAID' || rawStatus === 'SETTLED' || rawStatus === 'CONCLUDED'
            ? 'PAID'
            : rawStatus === 'FAILED' || rawStatus === 'ERROR'
              ? 'FAILED'
              : 'SCHEDULED';

        return {
          settlementId: String(
            r.settlementId ?? r.id ?? `settle-${origDate}-${page}-${idx}`
          ),
          merchantId: String(r.merchantId ?? credentials.merchantId),
          type,
          amount: Number(r.amount ?? r.netValue ?? r.totalAmount ?? 0) || 0,
          originalPaymentDate: origDate,
          paymentDate:
            typeof r.paymentDate === 'string'
              ? toIsoDateStr(r.paymentDate, origDate)
              : status === 'PAID'
                ? origDate
                : null,
          status,
        };
      }
    );
  }

  async fetchAnticipations(
    credentials: EncryptedChannelCredentialsRecord,
    range: DateWindowRange,
    pagination?: ConnectorPaginationParams
  ): Promise<ConnectorPaginatedResult<IfoodAnticipationV3Dto>> {
    const page = Math.max(1, pagination?.page ?? 1);
    const size = Math.min(200, Math.max(1, pagination?.size ?? 100));
    const merchantId = encodeURIComponent(credentials.merchantId.trim());

    const qs = new URLSearchParams({
      beginCalculationDate: range.beginDate,
      endCalculationDate: range.endDate,
      page: String(page),
      size: String(size),
    });

    const url = `${this.apiBaseUrl}/merchants/${merchantId}/anticipations?${qs.toString()}`;
    const raw = await this.authorizedJsonRequest(
      credentials,
      url,
      '/financial/v3.0/anticipations'
    );

    return unwrapPaginatedEnvelope<IfoodAnticipationV3Dto>(
      raw,
      page,
      size,
      ['anticipations'],
      (r, idx) => {
        const payDate = toIsoDateStr(
          r.anticipatedPaymentDate ??
            r.paymentDate ??
            r.calculationDate ??
            r.requestedAt,
          range.beginDate
        );
        return {
          anticipationId: String(
            r.anticipationId ?? r.id ?? `antic-${payDate}-${page}-${idx}`
          ),
          merchantId: String(r.merchantId ?? credentials.merchantId),
          requestedAt: String(r.requestedAt ?? payDate),
          paymentDate: payDate,
          grossAmount: Number(r.grossAmount ?? r.originalAmount ?? 0) || 0,
          feeAmount: Number(r.feeAmount ?? r.fee ?? r.discountAmount ?? 0) || 0,
          netAmount: Number(r.netAmount ?? r.anticipatedAmount ?? 0) || 0,
          status: String(r.status ?? 'APPROVED'),
        };
      }
    );
  }

  async requestOnDemandReconciliation(
    credentials: EncryptedChannelCredentialsRecord,
    competenceMonth: string
  ): Promise<IfoodOnDemandReconciliationResponseDto> {
    if (!/^\d{4}-\d{2}$/.test(competenceMonth)) {
      throw new Error('competencePeriod deve estar no formato YYYY-MM.');
    }
    const merchantId = encodeURIComponent(credentials.merchantId.trim());
    const url = `${this.apiBaseUrl}/merchants/${merchantId}/reconciliation/on-demand`;

    let raw: Record<string, unknown>;
    try {
      raw = (await this.authorizedJsonRequest(
        credentials,
        url,
        '/financial/v3.0/reconciliation/on-demand',
        {
          method: 'POST',
          body: JSON.stringify({ competence: competenceMonth }),
        }
      )) as Record<string, unknown>;
    } catch (err) {
      if (err instanceof IfoodApiError && err.status === 400) {
        raw = (await this.authorizedJsonRequest(
          credentials,
          url,
          '/financial/v3.0/reconciliation/on-demand',
          {
            method: 'POST',
            body: JSON.stringify({ competencePeriod: competenceMonth }),
          }
        )) as Record<string, unknown>;
      } else {
        throw err;
      }
    }

    return {
      requestId: String(raw.requestId ?? raw.id ?? ''),
      status:
        (String(
          raw.status ?? 'PROCESSING'
        ).toUpperCase() as IfoodOnDemandReconciliationResponseDto['status']) ||
        'PROCESSING',
      downloadUrl:
        typeof raw.downloadUrl === 'string' ? raw.downloadUrl : null,
      expiresAt: typeof raw.expiresAt === 'string' ? raw.expiresAt : null,
    };
  }

  async getOnDemandReconciliationStatus(
    credentials: EncryptedChannelCredentialsRecord,
    requestId: string
  ): Promise<IfoodOnDemandReconciliationResponseDto> {
    if (!requestId.trim()) {
      throw new Error('requestId é obrigatório.');
    }
    const merchantId = encodeURIComponent(credentials.merchantId.trim());
    const safeReqId = encodeURIComponent(requestId.trim());
    const url = `${this.apiBaseUrl}/merchants/${merchantId}/reconciliation/on-demand/${safeReqId}`;

    const raw = (await this.authorizedJsonRequest(
      credentials,
      url,
      '/financial/v3.0/reconciliation/on-demand/{requestId}'
    )) as Record<string, unknown>;

    return {
      requestId: String(raw.requestId ?? raw.id ?? requestId),
      status:
        (String(
          raw.status ?? 'PROCESSING'
        ).toUpperCase() as IfoodOnDemandReconciliationResponseDto['status']) ||
        'PROCESSING',
      downloadUrl:
        typeof raw.downloadUrl === 'string'
          ? raw.downloadUrl
          : typeof raw.url === 'string'
            ? raw.url
            : null,
      expiresAt: typeof raw.expiresAt === 'string' ? raw.expiresAt : null,
    };
  }

  async fetchOrderDetailsForCmv(
    credentials: EncryptedChannelCredentialsRecord,
    externalOrderId: string
  ): Promise<IfoodOrderDetailsV1Dto | null> {
    if (!externalOrderId.trim()) {
      throw new Error('externalOrderId é obrigatório.');
    }
    const safeOrderId = encodeURIComponent(externalOrderId.trim());
    const url = `${this.orderBaseUrl}/orders/${safeOrderId}`;

    // allow404Null: pedidos antigos fora da janela operacional da Order API v1.0 retornam null sem quebrar o sync financeiro
    const raw = await this.authorizedJsonRequest(
      credentials,
      url,
      '/order/v1.0/orders/{id}',
      { allow404Null: true }
    );
    if (!raw || typeof raw !== 'object') return null;

    const obj = raw as Record<string, unknown>;
    const rawItems = Array.isArray(obj.items) ? obj.items : [];

    const items: IfoodOrderItemV1Dto[] = rawItems
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((item, idx) => {
        const rawOpts = Array.isArray(item.options)
          ? item.options
          : Array.isArray(item.subItems)
            ? item.subItems
            : [];
        return {
          id: String(item.id ?? item.uniqueId ?? `item-${idx}`),
          externalCode:
            typeof item.externalCode === 'string' && item.externalCode.trim()
              ? item.externalCode.trim()
              : null,
          name: String(item.name ?? 'Item'),
          quantity: Number(item.quantity ?? 1) || 1,
          unitPrice: Number(item.unitPrice ?? item.price ?? 0) || 0,
          totalPrice: Number(item.totalPrice ?? item.total ?? 0) || 0,
          options: rawOpts
            .filter(
              (o): o is Record<string, unknown> =>
                Boolean(o && typeof o === 'object')
            )
            .map((o) => ({
              externalCode:
                typeof o.externalCode === 'string' && o.externalCode.trim()
                  ? o.externalCode.trim()
                  : null,
              name: String(o.name ?? ''),
              quantity: Number(o.quantity ?? 1) || 1,
              unitPrice: Number(o.unitPrice ?? o.price ?? 0) || 0,
            })),
        };
      });

    return {
      id: String(obj.id ?? externalOrderId),
      createdAt: String(obj.createdAt ?? new Date().toISOString()),
      items,
    };
  }

  private async paginateAcrossAdaptiveWindows<T>(
    beginDate: string,
    endDate: string,
    initialMaxWindowDays: number,
    fetchPageFn: (
      win: DateWindowRange,
      page: number
    ) => Promise<ConnectorPaginatedResult<T>>
  ): Promise<{ windowsProcessed: number; items: T[] }> {
    let windowDays = initialMaxWindowDays;

    for (let retrySplit = 0; retrySplit < 2; retrySplit++) {
      const windows = splitDateRangeIntoIfoodWindows(
        beginDate,
        endDate,
        windowDays
      );
      const all: T[] = [];
      try {
        for (const win of windows) {
          let page = 1;
          while (page <= IFOOD_MAX_PAGES_SAFETY_LIMIT) {
            const res = await fetchPageFn(win, page);
            all.push(...res.items);
            if (!res.hasNextPage || res.items.length === 0) break;
            page += 1;
          }
        }
        return { windowsProcessed: windows.length, items: all };
      } catch (err) {
        const upstreamMaxDays = extractMaxAllowedDaysFromError(err);
        if (
          retrySplit === 0 &&
          upstreamMaxDays !== null &&
          upstreamMaxDays - 1 < windowDays
        ) {
          windowDays = Math.max(1, upstreamMaxDays - 1);
          continue;
        }
        throw err;
      }
    }

    return { windowsProcessed: 0, items: [] };
  }

  /** Percorre todas as janelas de <= 33 dias e todas as páginas de `/financial-events`. */
  async fetchAllFinancialEventsAcrossWindows(
    credentials: EncryptedChannelCredentialsRecord,
    beginDate: string,
    endDate: string
  ): Promise<{
    windowsProcessed: number;
    events: IfoodFinancialEventV3Dto[];
  }> {
    const res = await this.paginateAcrossAdaptiveWindows(
      beginDate,
      endDate,
      IFOOD_MAX_EVENTS_WINDOW_DAYS,
      (win, page) =>
        this.fetchFinancialEvents(credentials, win, { page, size: 100 })
    );
    return { windowsProcessed: res.windowsProcessed, events: res.items };
  }

  /** Percorre todas as janelas de <= 7 dias (limite iFood `/sales` = 8 dias) e todas as páginas de `/sales`. */
  async fetchAllSalesAcrossWindows(
    credentials: EncryptedChannelCredentialsRecord,
    beginDate: string,
    endDate: string
  ): Promise<IfoodSaleV3Dto[]> {
    const res = await this.paginateAcrossAdaptiveWindows(
      beginDate,
      endDate,
      IFOOD_MAX_SALES_WINDOW_DAYS,
      (win, page) => this.fetchSales(credentials, win, { page, size: 100 })
    );
    return res.items;
  }

  /** Percorre janelas de <= 30 dias (com auto-ajuste adaptativo) e todas as páginas de `/settlements`. */
  async fetchAllSettlementsAcrossWindows(
    credentials: EncryptedChannelCredentialsRecord,
    beginDate: string,
    endDate: string
  ): Promise<IfoodSettlementV3Dto[]> {
    const res = await this.paginateAcrossAdaptiveWindows(
      beginDate,
      endDate,
      IFOOD_MAX_SETTLEMENTS_WINDOW_DAYS,
      (win, page) =>
        this.fetchSettlements(credentials, win, { page, size: 100 })
    );
    return res.items;
  }

  /** Percorre janelas de <= 30 dias (com auto-ajuste adaptativo) e todas as páginas de `/anticipations`. */
  async fetchAllAnticipationsAcrossWindows(
    credentials: EncryptedChannelCredentialsRecord,
    beginDate: string,
    endDate: string
  ): Promise<IfoodAnticipationV3Dto[]> {
    const res = await this.paginateAcrossAdaptiveWindows(
      beginDate,
      endDate,
      IFOOD_MAX_SETTLEMENTS_WINDOW_DAYS,
      (win, page) =>
        this.fetchAnticipations(credentials, win, { page, size: 100 })
    );
    return res.items;
  }

  normalizeToLedgerEvents(
    accountId: string,
    events: IfoodFinancialEventV3Dto[]
  ): Omit<FinancialLedgerEvent, 'id' | 'created_at'>[] {
    return events.map((evt) => {
      const mapped = mapIfoodEventType(evt.eventType);
      const direction: LedgerDirection =
        evt.direction ?? (evt.amount < 0 ? 'DEBIT' : mapped.defaultDirection);

      return {
        account_id: accountId,
        channel: 'IFOOD',
        external_event_id: evt.eventId,
        order_id: null,
        external_order_id: evt.orderId ?? null,
        event_type: mapped.eventType,
        trigger_event: evt.trigger ?? evt.eventType,
        direction,
        amount_cents: Math.abs(toCents(evt.amount)),
        competence_date: evt.competenceDate,
        expected_settlement_date: evt.expectedSettlementDate ?? null,
        settled_date: null,
        has_settlement_impact: evt.hasSettlementImpact !== false,
        cancellation_code: evt.cancellationCode ?? null,
        cancellation_description: evt.cancellationDescription ?? null,
        description: evt.description ?? `iFood ${evt.eventType}`,
        cmv_cents: 0,
        raw_payload: evt as unknown as Record<string, unknown>,
      };
    });
  }

  /** Converte `/sales` em eventos de ledger caso uma conta utilize `/sales` como fonte primária. */
  normalizeSalesToLedgerEvents(
    accountId: string,
    sales: IfoodSaleV3Dto[]
  ): Omit<FinancialLedgerEvent, 'id' | 'created_at'>[] {
    const out: Omit<FinancialLedgerEvent, 'id' | 'created_at'>[] = [];
    for (const s of sales) {
      if (!s.orderId) continue;
      const compDate = toIsoDateStr(s.orderDate, new Date().toISOString().slice(0, 10));
      const settleDate = s.expectedSettlementDate
        ? toIsoDateStr(s.expectedSettlementDate, compDate)
        : null;

      if (s.orderStatus === 'CANCELLED') {
        if (s.grossValue > 0) {
          out.push({
            account_id: accountId,
            channel: 'IFOOD',
            external_event_id: `SALE-CANCEL-${s.orderId}`,
            order_id: null,
            external_order_id: s.orderId,
            event_type: 'REFUND',
            trigger_event: 'SALE_CANCELLED',
            direction: 'DEBIT',
            amount_cents: Math.abs(toCents(s.grossValue)),
            competence_date: compDate,
            expected_settlement_date: settleDate,
            settled_date: null,
            has_settlement_impact: true,
            cancellation_code: null,
            cancellation_description: 'Pedido cancelado no iFood',
            description: `Cancelamento Pedido iFood ${s.shortOrderNumber ?? s.orderId}`,
            cmv_cents: 0,
            raw_payload: s as unknown as Record<string, unknown>,
          });
        }
        continue;
      }

      if (s.grossValue > 0) {
        out.push({
          account_id: accountId,
          channel: 'IFOOD',
          external_event_id: `SALE-GROSS-${s.orderId}`,
          order_id: null,
          external_order_id: s.orderId,
          event_type: 'SALE',
          trigger_event: 'SALE_CONCLUDED',
          direction: 'CREDIT',
          amount_cents: Math.abs(toCents(s.grossValue)),
          competence_date: compDate,
          expected_settlement_date: settleDate,
          settled_date: null,
          has_settlement_impact: true,
          cancellation_code: null,
          cancellation_description: null,
          description: `Venda iFood ${s.shortOrderNumber ?? s.orderId}`,
          cmv_cents: 0,
          raw_payload: s as unknown as Record<string, unknown>,
        });
      }
      if ((s.ifoodSubsidy ?? 0) > 0) {
        out.push({
          account_id: accountId,
          channel: 'IFOOD',
          external_event_id: `SALE-SUBSIDY-${s.orderId}`,
          order_id: null,
          external_order_id: s.orderId,
          event_type: 'SUBSIDY',
          trigger_event: 'SALE_CONCLUDED',
          direction: 'CREDIT',
          amount_cents: Math.abs(toCents(s.ifoodSubsidy!)),
          competence_date: compDate,
          expected_settlement_date: settleDate,
          settled_date: null,
          has_settlement_impact: true,
          cancellation_code: null,
          cancellation_description: null,
          description: `Subsídio iFood ${s.shortOrderNumber ?? s.orderId}`,
          cmv_cents: 0,
          raw_payload: {},
        });
      }
      if ((s.merchantDiscount ?? 0) > 0) {
        out.push({
          account_id: accountId,
          channel: 'IFOOD',
          external_event_id: `SALE-MDISC-${s.orderId}`,
          order_id: null,
          external_order_id: s.orderId,
          event_type: 'MERCHANT_DISCOUNT',
          trigger_event: 'SALE_CONCLUDED',
          direction: 'DEBIT',
          amount_cents: Math.abs(toCents(s.merchantDiscount!)),
          competence_date: compDate,
          expected_settlement_date: settleDate,
          settled_date: null,
          has_settlement_impact: true,
          cancellation_code: null,
          cancellation_description: null,
          description: `Desconto da Loja iFood ${s.shortOrderNumber ?? s.orderId}`,
          cmv_cents: 0,
          raw_payload: {},
        });
      }
      if ((s.commissionValue ?? 0) > 0) {
        out.push({
          account_id: accountId,
          channel: 'IFOOD',
          external_event_id: `SALE-COMM-${s.orderId}`,
          order_id: null,
          external_order_id: s.orderId,
          event_type: 'COMMISSION',
          trigger_event: 'SALE_CONCLUDED',
          direction: 'DEBIT',
          amount_cents: Math.abs(toCents(s.commissionValue!)),
          competence_date: compDate,
          expected_settlement_date: settleDate,
          settled_date: null,
          has_settlement_impact: true,
          cancellation_code: null,
          cancellation_description: null,
          description: `Comissão iFood ${s.shortOrderNumber ?? s.orderId}`,
          cmv_cents: 0,
          raw_payload: {},
        });
      }
      if ((s.paymentTransactionFee ?? 0) > 0) {
        out.push({
          account_id: accountId,
          channel: 'IFOOD',
          external_event_id: `SALE-PAYFEE-${s.orderId}`,
          order_id: null,
          external_order_id: s.orderId,
          event_type: 'PAYMENT_FEE',
          trigger_event: 'SALE_CONCLUDED',
          direction: 'DEBIT',
          amount_cents: Math.abs(toCents(s.paymentTransactionFee!)),
          competence_date: compDate,
          expected_settlement_date: settleDate,
          settled_date: null,
          has_settlement_impact: true,
          cancellation_code: null,
          cancellation_description: null,
          description: `Taxa Transação iFood ${s.shortOrderNumber ?? s.orderId}`,
          cmv_cents: 0,
          raw_payload: {},
        });
      }
    }
    return out;
  }

  /** Normaliza taxas de `/anticipations` em `ANTICIPATION_FEE` (Despesas Financeiras no DRE). */
  normalizeAnticipationsToLedgerEvents(
    accountId: string,
    anticipations: IfoodAnticipationV3Dto[]
  ): Omit<FinancialLedgerEvent, 'id' | 'created_at'>[] {
    return anticipations
      .filter((a) => a.feeAmount > 0 && a.status !== 'CANCELLED')
      .map((a) => ({
        account_id: accountId,
        channel: 'IFOOD',
        external_event_id: `ANTIC-FEE-${a.anticipationId}`,
        order_id: null,
        external_order_id: null,
        event_type: 'ANTICIPATION_FEE',
        trigger_event: 'ANTICIPATION_APPROVED',
        direction: 'DEBIT',
        amount_cents: Math.abs(toCents(a.feeAmount)),
        competence_date: a.paymentDate,
        expected_settlement_date: a.paymentDate,
        settled_date: a.status === 'PAID' ? a.paymentDate : null,
        has_settlement_impact: true,
        cancellation_code: null,
        cancellation_description: null,
        description: `Taxa de Antecipação iFood (${a.anticipationId})`,
        cmv_cents: 0,
        raw_payload: a as unknown as Record<string, unknown>,
      }));
  }

  normalizeToSettlements(
    accountId: string,
    settlements: IfoodSettlementV3Dto[]
  ): Omit<FinancialSettlement, 'id' | 'created_at' | 'updated_at'>[] {
    return settlements.map((s) => ({
      account_id: accountId,
      channel: 'IFOOD',
      external_settlement_id: s.settlementId,
      settlement_type: s.type,
      amount_cents: toCents(s.amount),
      original_payment_date: s.originalPaymentDate,
      payment_date: s.paymentDate ?? null,
      status: s.status,
      notes: 'Sincronizado via iFood Financial v3.0',
      raw_payload: s as unknown as Record<string, unknown>,
    }));
  }
}
