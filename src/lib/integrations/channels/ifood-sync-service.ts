// ============================================================
// iFood Sync Orchestrator Service — Financial v3.0 + Order API v1.0 -> Ledger, Repasses & CMV
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { loadAccountComputedCatalog } from '@/lib/finance/order-snapshot';
import type { FinancialLedgerEvent } from '@/lib/finance/types';
import {
  decryptChannelSecret,
  encryptChannelSecret,
  IfoodApiError,
  IfoodFinancialConnector,
  resolveIfoodOrderCmvFromCatalog,
} from './ifood-financial-connector';
import type {
  ChannelAuthResult,
  EncryptedChannelCredentialsRecord,
  IfoodOnDemandReconciliationResponseDto,
} from './types';

export class IfoodCredentialsMissingError extends Error {
  constructor(
    message = 'Configure Merchant ID, Client ID e Client Secret do iFood antes de sincronizar.'
  ) {
    super(message);
    this.name = 'IfoodCredentialsMissingError';
  }
}

export interface IfoodSyncSummary {
  beginDate: string;
  endDate: string;
  windowsProcessed: number;
  ledgerEventsUpserted: number;
  settlementsUpserted: number;
  anticipationsFound: number;
  ordersCmvEnriched: number;
  ordersNotInOrderApiRetention: number;
  unmatchedSkus: string[];
  usedSalesFallback: boolean;
}

export async function loadIfoodCredentialsRecord(
  db: SupabaseClient,
  accountId: string,
  options?: { allowMissingMerchantId?: boolean }
): Promise<EncryptedChannelCredentialsRecord> {
  const { data, error } = await db
    .from('financial_channel_credentials')
    .select(
      'account_id, channel, merchant_id, client_id, client_secret_encrypted, access_token_encrypted, refresh_token_encrypted, token_expires_at'
    )
    .eq('account_id', accountId)
    .eq('channel', 'IFOOD')
    .maybeSingle();

  if (error) throw error;
  if (
    !data ||
    !data.client_id ||
    !data.client_secret_encrypted ||
    (!options?.allowMissingMerchantId && !data.merchant_id)
  ) {
    throw new IfoodCredentialsMissingError();
  }

  return {
    accountId: String(data.account_id),
    channel: 'IFOOD',
    merchantId: typeof data.merchant_id === 'string' ? data.merchant_id : '',
    clientId: String(data.client_id),
    clientSecretEncrypted: String(data.client_secret_encrypted),
    accessTokenEncrypted:
      typeof data.access_token_encrypted === 'string'
        ? data.access_token_encrypted
        : null,
    refreshTokenEncrypted:
      typeof data.refresh_token_encrypted === 'string'
        ? data.refresh_token_encrypted
        : null,
    tokenExpiresAt:
      typeof data.token_expires_at === 'string' ? data.token_expires_at : null,
  };
}

async function persistAuthTokenAndStatus(
  db: SupabaseClient,
  accountId: string,
  auth: ChannelAuthResult
): Promise<void> {
  const patch: Record<string, unknown> = {
    status: 'connected',
    is_enabled: true,
    last_error: null,
  };
  if (!auth.fromCache) {
    patch.access_token_encrypted = encryptChannelSecret(auth.accessToken);
    patch.token_expires_at = auth.expiresAtIso;
    if (auth.refreshToken) {
      patch.refresh_token_encrypted = encryptChannelSecret(auth.refreshToken);
    }
  }
  await db
    .from('financial_channel_credentials')
    .update(patch)
    .eq('account_id', accountId)
    .eq('channel', 'IFOOD');
}

async function persistSyncError(
  db: SupabaseClient,
  accountId: string,
  err: unknown,
  options?: { keepConnectedOnValidation?: boolean }
): Promise<void> {
  const message =
    err instanceof Error ? err.message.slice(0, 400) : 'Erro desconhecido';
  const isNonAuthClientError =
    Boolean(options?.keepConnectedOnValidation) &&
    err instanceof IfoodApiError &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 401 &&
    err.status !== 403;

  const patch: Record<string, unknown> = {
    last_error: message,
  };
  if (!isNonAuthClientError) {
    patch.status = 'error';
  }

  await db
    .from('financial_channel_credentials')
    .update(patch)
    .eq('account_id', accountId)
    .eq('channel', 'IFOOD');
}

/**
 * Valida ao vivo as credenciais OAuth2 da loja no iFood, descobre automaticamente o `merchant_id`
 * caso tenha sido deixado em branco, e grava o token encriptado.
 */
export async function testIfoodConnection(
  db: SupabaseClient,
  accountId: string,
  connector: IfoodFinancialConnector = new IfoodFinancialConnector()
): Promise<{
  connected: true;
  expiresAtIso: string;
  discoveredMerchantId?: string | null;
  discoveredMerchantName?: string | null;
}> {
  const creds = await loadIfoodCredentialsRecord(db, accountId, {
    allowMissingMerchantId: true,
  });
  try {
    const auth = await connector.authenticate(creds, { forceRefresh: true });
    let discoveredMerchantId: string | null = creds.merchantId || null;
    let discoveredMerchantName: string | null = null;

    if (!discoveredMerchantId) {
      const merchants = await connector
        .discoverMerchants({
          ...creds,
          accessTokenEncrypted: encryptChannelSecret(auth.accessToken),
          tokenExpiresAt: auth.expiresAtIso,
        })
        .catch(() => []);
      if (merchants.length > 0) {
        discoveredMerchantId = merchants[0].id;
        discoveredMerchantName = merchants[0].name;
        await db
          .from('financial_channel_credentials')
          .update({ merchant_id: discoveredMerchantId })
          .eq('account_id', accountId)
          .eq('channel', 'IFOOD');
      }
    }

    await persistAuthTokenAndStatus(db, accountId, auth);
    return {
      connected: true,
      expiresAtIso: auth.expiresAtIso,
      discoveredMerchantId,
      discoveredMerchantName,
    };
  } catch (err) {
    await persistSyncError(db, accountId, err);
    throw err;
  }
}

/**
 * Fluxo Distribuído iFood (Passo 1): gera `userCode` + `verificationUrlComplete`
 * e retorna o `authorizationCodeVerifier` encriptado com AES-256-GCM.
 */
export async function startIfoodDistributedAuth(
  db: SupabaseClient,
  accountId: string,
  connector: IfoodFinancialConnector = new IfoodFinancialConnector()
): Promise<{
  userCode: string;
  verificationUrl: string;
  verificationUrlComplete: string;
  expiresIn: number;
  encryptedVerifier: string;
}> {
  const creds = await loadIfoodCredentialsRecord(db, accountId, {
    allowMissingMerchantId: true,
  });
  const res = await connector.requestUserCode(creds.clientId);
  return {
    userCode: res.userCode,
    verificationUrl: res.verificationUrl,
    verificationUrlComplete: res.verificationUrlComplete,
    expiresIn: res.expiresIn,
    encryptedVerifier: encryptChannelSecret(res.authorizationCodeVerifier),
  };
}

/**
 * Fluxo Distribuído iFood (Passo 2): troca o `authorizationCode` informado pelo Portal do Parceiro
 * por `accessToken` + `refreshToken`, grava encriptado e descobre o `merchant_id` automaticamente.
 */
export async function completeIfoodDistributedAuth(
  db: SupabaseClient,
  accountId: string,
  params: {
    authorizationCode: string;
    encryptedVerifier: string;
  },
  connector: IfoodFinancialConnector = new IfoodFinancialConnector()
): Promise<{
  connected: true;
  expiresAtIso: string;
  discoveredMerchantId: string | null;
  discoveredMerchantName: string | null;
}> {
  const creds = await loadIfoodCredentialsRecord(db, accountId, {
    allowMissingMerchantId: true,
  });
  try {
    const verifier = decryptChannelSecret(params.encryptedVerifier);
    const auth = await connector.exchangeAuthorizationCode({
      accountId,
      merchantId: creds.merchantId,
      clientId: creds.clientId,
      clientSecretEncrypted: creds.clientSecretEncrypted,
      authorizationCode: params.authorizationCode,
      authorizationCodeVerifier: verifier,
    });

    let discoveredMerchantId: string | null = creds.merchantId || null;
    let discoveredMerchantName: string | null = null;

    if (!discoveredMerchantId) {
      const merchants = await connector
        .discoverMerchants({
          ...creds,
          accessTokenEncrypted: encryptChannelSecret(auth.accessToken),
          refreshTokenEncrypted: auth.refreshToken
            ? encryptChannelSecret(auth.refreshToken)
            : null,
          tokenExpiresAt: auth.expiresAtIso,
        })
        .catch(() => []);
      if (merchants.length > 0) {
        discoveredMerchantId = merchants[0].id;
        discoveredMerchantName = merchants[0].name;
        await db
          .from('financial_channel_credentials')
          .update({ merchant_id: discoveredMerchantId })
          .eq('account_id', accountId)
          .eq('channel', 'IFOOD');
      }
    }

    await persistAuthTokenAndStatus(db, accountId, auth);
    return {
      connected: true,
      expiresAtIso: auth.expiresAtIso,
      discoveredMerchantId,
      discoveredMerchantName,
    };
  } catch (err) {
    await persistSyncError(db, accountId, err);
    throw err;
  }
}

/** Solicita ou consulta arquivo de conciliação on-demand (`/reconciliation/on-demand`). */
export async function triggerIfoodOnDemandReconciliation(
  db: SupabaseClient,
  accountId: string,
  competenceMonth: string,
  options?: {
    homologationMode?: boolean;
    connector?: IfoodFinancialConnector;
  }
): Promise<IfoodOnDemandReconciliationResponseDto> {
  const connector =
    options?.connector ??
    new IfoodFinancialConnector({
      homologationMode: options?.homologationMode,
    });
  const creds = await loadIfoodCredentialsRecord(db, accountId);
  const auth = await connector.authenticate(creds);
  await persistAuthTokenAndStatus(db, accountId, auth);
  return connector.requestOnDemandReconciliation(creds, competenceMonth);
}

export async function checkIfoodOnDemandReconciliation(
  db: SupabaseClient,
  accountId: string,
  requestId: string,
  options?: {
    homologationMode?: boolean;
    connector?: IfoodFinancialConnector;
  }
): Promise<IfoodOnDemandReconciliationResponseDto> {
  const connector =
    options?.connector ??
    new IfoodFinancialConnector({
      homologationMode: options?.homologationMode,
    });
  const creds = await loadIfoodCredentialsRecord(db, accountId);
  const auth = await connector.authenticate(creds);
  await persistAuthTokenAndStatus(db, accountId, auth);
  return connector.getOnDemandReconciliationStatus(creds, requestId);
}

/**
 * Executa a sincronização completa do período no iFood Financial v3.0 + Order API v1.0:
 *   1. Fatia automaticamente períodos > 33 dias em janelas válidas (<= 33d p/ events, <= 7d p/ sales, <= 30d p/ settlements).
 *   2. Busca todas as páginas de `/financial-events` (com fallback para `/sales`), `/settlements` e `/anticipations`.
 *   3. Para novos pedidos `SALE`, consulta itens/SKUs na Order API v1.0, resolve fichas técnicas e congela CMV.
 *   4. Persiste tudo de forma idempotente em `financial_ledger_events`, `financial_order_items` e `financial_settlements`.
 */
export async function syncIfoodAccountPeriod(
  db: SupabaseClient,
  params: {
    accountId: string;
    beginDate: string;
    endDate: string;
    enrichOrderItemsCmv?: boolean;
    homologationMode?: boolean;
    maxOrderDetailsLookups?: number;
    connector?: IfoodFinancialConnector;
  }
): Promise<IfoodSyncSummary> {
  const connector =
    params.connector ??
    new IfoodFinancialConnector({
      homologationMode: params.homologationMode,
    });
  const creds = await loadIfoodCredentialsRecord(db, params.accountId);

  try {
    const auth = await connector.authenticate(creds);
    await persistAuthTokenAndStatus(db, params.accountId, auth);

    // 1. Eventos financeiros (/financial-events em janelas de <= 33 dias)
    const { windowsProcessed, events: rawEvents } =
      await connector.fetchAllFinancialEventsAcrossWindows(
        creds,
        params.beginDate,
        params.endDate
      );

    let ledgerRows: Omit<FinancialLedgerEvent, 'id' | 'created_at'>[] =
      connector.normalizeToLedgerEvents(params.accountId, rawEvents);
    let usedSalesFallback = false;

    // Fallback para /sales (fatiado em janelas de <= 7 dias) caso a loja possua vendas recentes ainda não emitidas em /financial-events
    if (ledgerRows.length === 0) {
      const sales = await connector.fetchAllSalesAcrossWindows(
        creds,
        params.beginDate,
        params.endDate
      );
      if (sales.length > 0) {
        ledgerRows = connector.normalizeSalesToLedgerEvents(
          params.accountId,
          sales
        );
        usedSalesFallback = true;
      }
    }

    // 2. Repasses (/settlements fatiado e paginado)
    const allSettlements = await connector.fetchAllSettlementsAcrossWindows(
      creds,
      params.beginDate,
      params.endDate
    );
    const settlementRows = connector.normalizeToSettlements(
      params.accountId,
      allSettlements
    );

    // 3. Antecipações (/anticipations fatiado e paginado -> Despesas Financeiras no DRE se ainda não vieram no ledger)
    const allAnticipations = await connector.fetchAllAnticipationsAcrossWindows(
      creds,
      params.beginDate,
      params.endDate
    );

    const hasExplicitAnticipationInEvents = ledgerRows.some(
      (e) => e.event_type === 'ANTICIPATION_FEE'
    );
    if (!hasExplicitAnticipationInEvents && allAnticipations.length > 0) {
      ledgerRows.push(
        ...connector.normalizeAnticipationsToLedgerEvents(
          params.accountId,
          allAnticipations
        )
      );
    }

    // 4. Enriquecimento de CMV via Order API v1.0 para pedidos SALE
    let ordersCmvEnriched = 0;
    let ordersNotInOrderApiRetention = 0;
    const unmatchedSkusSet = new Set<string>();

    if (params.enrichOrderItemsCmv !== false && ledgerRows.length > 0) {
      const candidateOrderIds = Array.from(
        new Set(
          ledgerRows
            .filter(
              (r) =>
                r.event_type === 'SALE' &&
                r.direction === 'CREDIT' &&
                Boolean(r.external_order_id)
            )
            .map((r) => r.external_order_id!)
        )
      ).slice(0, params.maxOrderDetailsLookups ?? 60);

      if (candidateOrderIds.length > 0) {
        // Descobre quais pedidos já possuem itens congelados em `financial_order_items` para não reconsultar
        const existingItemsRes = await db
          .from('financial_order_items')
          .select('external_order_id, quantity, unit_cost_cmv_cents')
          .eq('account_id', params.accountId)
          .eq('channel', 'IFOOD')
          .in('external_order_id', candidateOrderIds);

        const existingCmvByExtOrderId = new Map<string, number>();
        for (const row of (existingItemsRes.data ?? []) as Record<
          string,
          unknown
        >[]) {
          const extId = String(row.external_order_id ?? '');
          if (!extId) continue;
          const lineCmv = Math.round(
            (Number(row.quantity) || 0) *
              (Number(row.unit_cost_cmv_cents) || 0)
          );
          existingCmvByExtOrderId.set(
            extId,
            (existingCmvByExtOrderId.get(extId) ?? 0) + lineCmv
          );
        }

        const ordersToFetch = candidateOrderIds.filter(
          (id) => !existingCmvByExtOrderId.has(id)
        );

        const catalog =
          ordersToFetch.length > 0
            ? await loadAccountComputedCatalog(db, params.accountId)
            : null;

        const newOrderItemsToInsert: Array<Record<string, unknown>> = [];
        const resolvedCmvByExtOrderId = new Map<string, number>(
          existingCmvByExtOrderId
        );

        // Consulta Order API v1.0 em lotes de até 5 requisições concorrentes
        const BATCH_SIZE = 5;
        for (let i = 0; i < ordersToFetch.length; i += BATCH_SIZE) {
          const slice = ordersToFetch.slice(i, i + BATCH_SIZE);
          const detailsBatch = await Promise.all(
            slice.map((orderId) =>
              connector
                .fetchOrderDetailsForCmv(creds, orderId)
                .catch((err) => {
                  if (err instanceof IfoodApiError && err.status === 404) {
                    return null;
                  }
                  return null;
                })
            )
          );

          detailsBatch.forEach((details, idx) => {
            const extOrderId = slice[idx];
            if (!details || !catalog) {
              ordersNotInOrderApiRetention += 1;
              return;
            }

            const resolved = resolveIfoodOrderCmvFromCatalog({
              orderDetails: details,
              computedCatalogCosts: catalog.computedCosts,
              channelMappings: catalog.channelMappings,
            });

            resolved.unmatchedSkus.forEach((s) => unmatchedSkusSet.add(s));
            resolvedCmvByExtOrderId.set(extOrderId, resolved.totalCmvCents);
            ordersCmvEnriched += 1;

            const compDate = details.createdAt.slice(0, 10);
            for (const item of resolved.resolvedItems) {
              newOrderItemsToInsert.push({
                account_id: params.accountId,
                order_id: null,
                external_order_id: extOrderId,
                channel: 'IFOOD',
                menu_item_id: item.menuItemId,
                external_sku: item.externalSku,
                name: item.name,
                quantity: item.quantity,
                unit_price_cents: item.unitPriceCents,
                unit_cost_cmv_cents: item.unitCostCmvCents,
                competence_date: /^\d{4}-\d{2}-\d{2}$/.test(compDate)
                  ? compDate
                  : params.beginDate,
              });
            }
          });
        }

        if (newOrderItemsToInsert.length > 0) {
          await db.from('financial_order_items').insert(newOrderItemsToInsert);
        }

        // Carimba `cmv_cents` apenas no primeiro evento SALE de cada pedido para não duplicar CMV em pagamentos parciais
        const stampedOrders = new Set<string>();
        for (const row of ledgerRows) {
          if (
            row.event_type === 'SALE' &&
            row.direction === 'CREDIT' &&
            row.external_order_id &&
            !stampedOrders.has(row.external_order_id)
          ) {
            const cmv = resolvedCmvByExtOrderId.get(row.external_order_id);
            if (cmv !== undefined && cmv > 0) {
              row.cmv_cents = cmv;
              stampedOrders.add(row.external_order_id);
            }
          }
        }
      }
    }

    // 5. Upsert idempotente no banco
    if (ledgerRows.length > 0) {
      const upLedger = await db
        .from('financial_ledger_events')
        .upsert(ledgerRows, {
          onConflict: 'account_id,channel,external_event_id',
        });
      if (upLedger.error) throw upLedger.error;
    }

    if (settlementRows.length > 0) {
      const upSettle = await db
        .from('financial_settlements')
        .upsert(settlementRows, {
          onConflict: 'account_id,channel,external_settlement_id',
        });
      if (upSettle.error) throw upSettle.error;
    }

    await db
      .from('financial_channel_credentials')
      .update({
        status: 'connected',
        is_enabled: true,
        last_sync_at: new Date().toISOString(),
        last_error: null,
      })
      .eq('account_id', params.accountId)
      .eq('channel', 'IFOOD');

    return {
      beginDate: params.beginDate,
      endDate: params.endDate,
      windowsProcessed,
      ledgerEventsUpserted: ledgerRows.length,
      settlementsUpserted: settlementRows.length,
      anticipationsFound: allAnticipations.length,
      ordersCmvEnriched,
      ordersNotInOrderApiRetention,
      unmatchedSkus: Array.from(unmatchedSkusSet),
      usedSalesFallback,
    };
  } catch (err) {
    await persistSyncError(db, params.accountId, err, {
      keepConnectedOnValidation: true,
    });
    throw err;
  }
}
