// ============================================================
// Multi-Channel Financial Connector Architecture (Etapa 2 Ativa — iFood Financial v3.0 + Order v1.0)
// Suporte nativo aos contratos iFood Financial v3.0 + Order API v1.0, Keeta e 99Food
// ============================================================

import type {
  ExternalMarketplaceChannel,
  FinancialLedgerEvent,
  FinancialSettlement,
} from '@/lib/finance/types';

export interface EncryptedChannelCredentialsRecord {
  accountId: string;
  channel: ExternalMarketplaceChannel;
  merchantId: string;
  clientId: string;
  clientSecretEncrypted: string;
  accessTokenEncrypted?: string | null;
  refreshTokenEncrypted?: string | null;
  tokenExpiresAt?: string | null;
}

export interface ChannelAuthResult {
  accessToken: string;
  refreshToken?: string | null;
  expiresInSeconds: number;
  expiresAtIso: string;
  fromCache: boolean;
}

export type IfoodErrorDiagnosticCode =
  | 'CLOUDFRONT_WAF_BLOCK'
  | 'INVALID_CREDENTIALS'
  | 'CLIENT_NOT_FOUND'
  | 'DISTRIBUTED_FLOW_REQUIRED'
  | 'MERCHANT_FORBIDDEN'
  | 'UPSTREAM_ERROR';

export interface IfoodUserCodeResponseDto {
  userCode: string;
  authorizationCodeVerifier: string;
  verificationUrl: string;
  verificationUrlComplete: string;
  expiresIn: number;
}

export interface ConnectorPaginationParams {
  page?: number;
  size?: number;
}

export interface ConnectorPaginatedResult<T> {
  page: number;
  size: number;
  totalElements?: number;
  totalPages?: number;
  hasNextPage: boolean;
  items: T[];
}

export interface DateWindowRange {
  beginDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
}

// ============================================================
// DTOs Oficiais Mapeados — iFood Financial API v3.0
// Base URL: https://merchant-api.ifood.com.br/financial/v3.0
// ============================================================

/** GET /financial/v3.0/merchants/{merchantId}/sales */
export interface IfoodSaleV3Dto {
  orderId: string;
  shortOrderNumber?: string;
  orderDate: string; // ISO-8601
  orderStatus: 'CONCLUDED' | 'CANCELLED' | string;
  salesChannel?: string;
  grossValue: number;
  deliveryFee?: number;
  merchantDiscount?: number;
  ifoodSubsidy?: number;
  commissionValue?: number;
  paymentTransactionFee?: number;
  netValue: number;
  paymentMethod?: string;
  expectedSettlementDate?: string;
}

/** GET /financial/v3.0/merchants/{merchantId}/financial-events (Janela máx. 33 dias) */
export interface IfoodFinancialEventV3Dto {
  eventId: string;
  merchantId: string;
  orderId?: string | null;
  eventType:
    | 'ORDER_PAYMENT'
    | 'SALE'
    | 'COMMISSION'
    | 'TRANSACTION_FEE'
    | 'PAYMENT_FEE'
    | 'ANTICIPATION_FEE'
    | 'ORDER_CANCELLATION'
    | 'CHARGEBACK'
    | 'REFUND'
    | 'DELIVERY_FEE'
    | 'IFOOD_SUBSIDY'
    | 'MERCHANT_PROMOTION'
    | 'TAX_RETENTION'
    | 'ADJUSTMENT'
    | string;
  trigger?: string;
  amount: number;
  direction?: 'CREDIT' | 'DEBIT';
  competenceDate: string; // YYYY-MM-DD
  expectedSettlementDate?: string | null;
  hasSettlementImpact: boolean;
  cancellationCode?: string | null;
  cancellationDescription?: string | null;
  description?: string | null;
}

/** GET /financial/v3.0/merchants/{merchantId}/settlements */
export interface IfoodSettlementV3Dto {
  settlementId: string;
  merchantId: string;
  type: 'REPASSE' | 'REGISTRO_RECEBIVEIS' | 'BOLETO';
  amount: number;
  originalPaymentDate: string; // YYYY-MM-DD
  paymentDate?: string | null; // YYYY-MM-DD
  status: 'SCHEDULED' | 'PAID' | 'FAILED';
  bankAccount?: {
    bankCode?: string;
    branch?: string;
    accountNumber?: string;
  };
}

/** GET /financial/v3.0/merchants/{merchantId}/anticipations */
export interface IfoodAnticipationV3Dto {
  anticipationId: string;
  merchantId: string;
  requestedAt: string;
  paymentDate: string;
  grossAmount: number;
  feeAmount: number;
  netAmount: number;
  status: 'PROCESSING' | 'APPROVED' | 'PAID' | 'CANCELLED' | string;
}

/** POST & GET /financial/v3.0/merchants/{merchantId}/reconciliation/on-demand */
export interface IfoodOnDemandReconciliationRequestDto {
  competencePeriod: string; // YYYY-MM
}

export interface IfoodOnDemandReconciliationResponseDto {
  requestId: string;
  status: 'PENDING' | 'PROCESSING' | 'AVAILABLE' | 'ERROR';
  downloadUrl?: string | null;
  expiresAt?: string | null;
}

// ============================================================
// DTOs Mapeados — iFood Order API v1.0 (Captura de SKUs p/ CMV)
// ============================================================
export interface IfoodOrderItemV1Dto {
  id: string;
  externalCode?: string | null; // Mapeia com menu_item_channel_mappings.external_sku
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  options?: Array<{
    externalCode?: string | null;
    name: string;
    quantity: number;
    unitPrice: number;
  }>;
}

export interface IfoodOrderDetailsV1Dto {
  id: string;
  createdAt: string;
  items: IfoodOrderItemV1Dto[];
}

// ============================================================
// Contrato Base Plugável (`ChannelFinancialConnector`)
// ============================================================
export interface ChannelFinancialConnector<
  TSale = unknown,
  TEvent = unknown,
  TSettlement = unknown,
  TAnticipation = unknown,
  TOrderDetails = unknown,
> {
  readonly channel: ExternalMarketplaceChannel;
  readonly apiBaseUrl: string;
  readonly maxEventsWindowDays: number;

  authenticate(
    credentials: EncryptedChannelCredentialsRecord,
    options?: { forceRefresh?: boolean }
  ): Promise<ChannelAuthResult>;

  fetchSales(
    credentials: EncryptedChannelCredentialsRecord,
    range: DateWindowRange,
    pagination?: ConnectorPaginationParams
  ): Promise<ConnectorPaginatedResult<TSale>>;

  fetchFinancialEvents(
    credentials: EncryptedChannelCredentialsRecord,
    range: DateWindowRange,
    pagination?: ConnectorPaginationParams
  ): Promise<ConnectorPaginatedResult<TEvent>>;

  fetchSettlements(
    credentials: EncryptedChannelCredentialsRecord,
    range: DateWindowRange,
    pagination?: ConnectorPaginationParams
  ): Promise<ConnectorPaginatedResult<TSettlement>>;

  fetchAnticipations(
    credentials: EncryptedChannelCredentialsRecord,
    range: DateWindowRange,
    pagination?: ConnectorPaginationParams
  ): Promise<ConnectorPaginatedResult<TAnticipation>>;

  requestOnDemandReconciliation(
    credentials: EncryptedChannelCredentialsRecord,
    competenceMonth: string
  ): Promise<IfoodOnDemandReconciliationResponseDto>;

  getOnDemandReconciliationStatus(
    credentials: EncryptedChannelCredentialsRecord,
    requestId: string
  ): Promise<IfoodOnDemandReconciliationResponseDto>;

  fetchOrderDetailsForCmv(
    credentials: EncryptedChannelCredentialsRecord,
    externalOrderId: string
  ): Promise<TOrderDetails | null>;

  normalizeToLedgerEvents(
    accountId: string,
    events: TEvent[]
  ): Omit<FinancialLedgerEvent, 'id' | 'created_at'>[];

  normalizeToSettlements(
    accountId: string,
    settlements: TSettlement[]
  ): Omit<FinancialSettlement, 'id' | 'created_at' | 'updated_at'>[];
}
