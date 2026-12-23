import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import {
  encryptChannelSecret,
  IfoodApiError,
  IfoodFinancialConnector,
  sanitizeCredentialInput,
} from './ifood-financial-connector';
import { syncIfoodAccountPeriod } from './ifood-sync-service';
import type { EncryptedChannelCredentialsRecord } from './types';

const ACC = '00000000-0000-0000-0000-000000000001';

function makeCreds(
  overrides?: Partial<EncryptedChannelCredentialsRecord>
): EncryptedChannelCredentialsRecord {
  return {
    accountId: ACC,
    channel: 'IFOOD',
    merchantId: 'merchant-uuid-1',
    clientId: 'dummy-client-id',
    clientSecretEncrypted: encryptChannelSecret('dummy-client-secret'),
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
  });
}

describe('Etapa 2 — IfoodFinancialConnector & Sync Orchestrator (Financial v3.0 + Order v1.0)', () => {
  it('authenticates via OAuth2, caches token, retries on 429 and refreshes automatically on 401', async () => {
    let tokenCalls = 0;
    let eventsCalls = 0;

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/authentication/v1.0/oauth/token')) {
        tokenCalls += 1;
        return jsonResponse({
          accessToken: `mock-access-token-${tokenCalls}`,
          expiresIn: 3600,
        });
      }
      if (url.includes('/financial-events')) {
        eventsCalls += 1;
        if (eventsCalls === 1) {
          return jsonResponse({ message: 'rate limit' }, 429, {
            'retry-after': '0',
          });
        }
        if (eventsCalls === 2) {
          // Simula token revogado antecipadamente -> conector deve renovar OAuth2 uma vez
          return jsonResponse({ message: 'expired' }, 401);
        }
        return jsonResponse({
          page: 1,
          size: 100,
          hasNextPage: false,
          financialEvents: [
            {
              eventId: 'ev-1',
              merchantId: 'merchant-uuid-1',
              orderId: 'ord-1',
              eventType: 'ORDER_PAYMENT',
              amount: 62.9,
              competenceDate: '2026-12-20',
              hasSettlementImpact: true,
            },
          ],
        });
      }
      return jsonResponse({}, 404);
    });

    const connector = new IfoodFinancialConnector({
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const creds = makeCreds();

    // Primeira chamada autentica -> recebe 429 (retry) -> recebe 401 (re-autentica) -> 200 OK
    const res = await connector.fetchFinancialEvents(creds, {
      beginDate: '2026-12-01',
      endDate: '2026-12-31',
    });

    expect(tokenCalls).toBe(2);
    expect(eventsCalls).toBe(3);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].eventId).toBe('ev-1');

    // Próxima chamada reutiliza token em cache sem bater no endpoint OAuth2
    const authCached = await connector.authenticate(creds);
    expect(authCached.fromCache).toBe(true);
    expect(tokenCalls).toBe(2);
  });

  it('auto-discovers merchantId via /merchant/v1.0/merchants when user only provides Client ID and Secret', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/oauth/token')) {
        return jsonResponse({ accessToken: 'tok-disc', expiresIn: 3600 });
      }
      if (url.includes('/merchant/v1.0/merchants')) {
        return jsonResponse([
          { id: 'auto-uuid-999', name: 'La Empanadas Delivery' },
        ]);
      }
      return jsonResponse([], 200);
    });

    const connector = new IfoodFinancialConnector({
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const merchants = await connector.discoverMerchants(
      makeCreds({ merchantId: '' })
    );
    expect(merchants).toEqual([
      { id: 'auto-uuid-999', name: 'La Empanadas Delivery' },
    ]);
  });

  it('chunks >33-day periods automatically, paginates pages and requests on-demand reconciliation', async () => {
    const requestedWindows: string[] = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/oauth/token')) {
        return jsonResponse({ accessToken: 'tok-ok', expiresIn: 3600 });
      }
      if (url.pathname.endsWith('/financial-events')) {
        const b = url.searchParams.get('beginDate');
        const e = url.searchParams.get('endDate');
        const p = Number(url.searchParams.get('page') ?? '1');
        requestedWindows.push(`${b}..${e}:p${p}`);

        // Na primeira janela simula 2 páginas; nas demais 1 página
        if (b === '2026-10-01' && p === 1) {
          return jsonResponse({
            page: 1,
            size: 100,
            hasNextPage: true,
            financialEvents: [
              {
                eventId: 'oct-p1',
                merchantId: 'merchant-uuid-1',
                eventType: 'ORDER_PAYMENT',
                amount: 50,
                competenceDate: '2026-10-10',
              },
            ],
          });
        }
        return jsonResponse({
          page: p,
          size: 100,
          hasNextPage: false,
          financialEvents: [
            {
              eventId: `ev-${b}-p${p}`,
              merchantId: 'merchant-uuid-1',
              eventType: 'COMMISSION',
              amount: -6,
              competenceDate: b,
            },
          ],
        });
      }
      if (url.pathname.endsWith('/reconciliation/on-demand') && init?.method === 'POST') {
        return jsonResponse({
          requestId: 'rec-2026-12',
          status: 'PROCESSING',
        });
      }
      if (url.pathname.endsWith('/reconciliation/on-demand/rec-2026-12')) {
        return jsonResponse({
          requestId: 'rec-2026-12',
          status: 'AVAILABLE',
          downloadUrl: 'https://merchant-api.ifood.com.br/files/rec-2026-12.csv',
        });
      }
      return jsonResponse({}, 404);
    });

    const connector = new IfoodFinancialConnector({
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const creds = makeCreds();

    // 92 dias (01/10 a 31/12) -> 3 janelas de <= 33 dias, sendo a 1ª com 2 páginas = 4 chamadas!
    const all = await connector.fetchAllFinancialEventsAcrossWindows(
      creds,
      '2026-10-01',
      '2026-12-31'
    );
    expect(all.windowsProcessed).toBe(3);
    expect(requestedWindows).toEqual([
      '2026-10-01..2026-11-02:p1',
      '2026-10-01..2026-11-02:p2',
      '2026-11-03..2026-12-05:p1',
      '2026-12-06..2026-12-31:p1',
    ]);
    expect(all.events).toHaveLength(4);

    const createdRec = await connector.requestOnDemandReconciliation(
      creds,
      '2026-12'
    );
    expect(createdRec.requestId).toBe('rec-2026-12');

    const readyRec = await connector.getOnDemandReconciliationStatus(
      creds,
      'rec-2026-12'
    );
    expect(readyRec.status).toBe('AVAILABLE');
    expect(readyRec.downloadUrl).toContain('rec-2026-12.csv');
  });

  it('orchestrates full sync: Financial v3.0 events + settlements + anticipations + Order v1.0 SKU->CMV enrichment', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/oauth/token')) {
        return jsonResponse({ accessToken: 'tok-sync', expiresIn: 3600 });
      }
      if (url.pathname.endsWith('/financial-events')) {
        return jsonResponse({
          hasNextPage: false,
          financialEvents: [
            {
              eventId: 'evt-sale-recent',
              merchantId: 'merchant-uuid-1',
              orderId: 'ord-recent-1',
              eventType: 'ORDER_PAYMENT',
              amount: 35.8,
              competenceDate: '2026-12-20',
              expectedSettlementDate: '2026-12-27',
            },
            {
              eventId: 'evt-comm-recent',
              merchantId: 'merchant-uuid-1',
              orderId: 'ord-recent-1',
              eventType: 'COMMISSION',
              amount: -4.3,
              competenceDate: '2026-12-20',
              expectedSettlementDate: '2026-12-27',
            },
            {
              eventId: 'evt-sale-old',
              merchantId: 'merchant-uuid-1',
              orderId: 'ord-expired-404',
              eventType: 'ORDER_PAYMENT',
              amount: 17.9,
              competenceDate: '2026-12-02',
            },
          ],
        });
      }
      if (url.pathname.endsWith('/settlements')) {
        return jsonResponse({
          hasNextPage: false,
          settlements: [
            {
              settlementId: 'settle-51',
              merchantId: 'merchant-uuid-1',
              type: 'REPASSE',
              amount: 1450.25,
              originalPaymentDate: '2026-12-27',
              status: 'SCHEDULED',
            },
          ],
        });
      }
      if (url.pathname.endsWith('/anticipations')) {
        expect(url.searchParams.get('beginCalculationDate')).toBe('2026-12-01');
        expect(url.searchParams.get('endCalculationDate')).toBe('2026-12-21');
        return jsonResponse({
          hasNextPage: false,
          anticipations: [
            {
              anticipationId: 'ant-01',
              merchantId: 'merchant-uuid-1',
              requestedAt: '2026-12-18',
              paymentDate: '2026-12-19',
              grossAmount: 500,
              feeAmount: 12.5,
              netAmount: 487.5,
              status: 'PAID',
            },
          ],
        });
      }
      if (url.pathname.endsWith('/orders/ord-recent-1')) {
        return jsonResponse({
          id: 'ord-recent-1',
          createdAt: '2026-12-20T19:20:00Z',
          items: [
            {
              id: 'item-1',
              externalCode: 'IFD-EMP-CARNE',
              name: 'Empanada de Carne',
              quantity: 2,
              unitPrice: 17.9,
              totalPrice: 35.8,
            },
          ],
        });
      }
      if (url.pathname.endsWith('/orders/ord-expired-404')) {
        return jsonResponse({ message: 'Order expired' }, 404);
      }
      return jsonResponse({}, 404);
    });

    // Mock em memória das tabelas Supabase para o orquestrador
    const upsertedLedger: Array<Record<string, unknown>> = [];
    const upsertedSettlements: Array<Record<string, unknown>> = [];
    const insertedOrderItems: Array<Record<string, unknown>> = [];
    const credUpdates: Array<Record<string, unknown>> = [];

    const dbMock = {
      from: (table: string) => {
        const q = {
          select: () => q,
          eq: () => q,
          in: () => q,
          update: (patch: Record<string, unknown>) => {
            if (table === 'financial_channel_credentials') {
              credUpdates.push(patch);
            }
            return q;
          },
          insert: async (rows: unknown) => {
            if (table === 'financial_order_items' && Array.isArray(rows)) {
              insertedOrderItems.push(...rows);
            }
            return { data: rows, error: null };
          },
          upsert: async (rows: unknown) => {
            if (table === 'financial_ledger_events' && Array.isArray(rows)) {
              upsertedLedger.push(...rows);
            }
            if (table === 'financial_settlements' && Array.isArray(rows)) {
              upsertedSettlements.push(...rows);
            }
            return { data: rows, error: null };
          },
          maybeSingle: async () => {
            if (table === 'financial_channel_credentials') {
              return {
                data: {
                  account_id: ACC,
                  channel: 'IFOOD',
                  merchant_id: 'merchant-uuid-1',
                  client_id: 'dummy-client-id',
                  client_secret_encrypted: encryptChannelSecret('dummy-secret'),
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
          then: (resolve: (r: unknown) => void) => {
            if (table === 'menu_items') {
              return resolve({
                data: [
                  {
                    id: 'mi-carne',
                    sku: 'emp_carne',
                    name: 'Empanada de Carne com Ovos',
                    price: 14,
                    category: 'Empanadas Salgadas',
                    is_available: true,
                    combo_flavors_count: 0,
                  },
                ],
                error: null,
              });
            }
            if (table === 'menu_item_cost_sheets') {
              return resolve({
                data: [
                  {
                    id: 'cs-carne',
                    account_id: ACC,
                    menu_item_id: 'mi-carne',
                    cost_mode: 'direct_cost',
                    direct_cost_cents: 380,
                    packaging_cost_cents: 20,
                    delivery_packaging_cents: 30, // CMV Delivery = 380 + 20 + 30 = 430c!
                  },
                ],
                error: null,
              });
            }
            if (table === 'menu_item_channel_mappings') {
              return resolve({
                data: [
                  {
                    id: 'map-1',
                    account_id: ACC,
                    menu_item_id: 'mi-carne',
                    channel: 'IFOOD',
                    external_sku: 'IFD-EMP-CARNE',
                    channel_price_cents: 1790,
                    is_active: true,
                  },
                ],
                error: null,
              });
            }
            return resolve({ data: [], error: null });
          },
        };
        return q;
      },
    } as unknown as SupabaseClient;

    const connector = new IfoodFinancialConnector({
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const summary = await syncIfoodAccountPeriod(dbMock, {
      accountId: ACC,
      beginDate: '2026-12-01',
      endDate: '2026-12-21',
      enrichOrderItemsCmv: true,
      connector,
    });

    expect(summary).toEqual({
      beginDate: '2026-12-01',
      endDate: '2026-12-21',
      windowsProcessed: 1,
      ledgerEventsUpserted: 4, // 3 de financial-events + 1 ANTICIPATION_FEE de anticipations!
      settlementsUpserted: 1,
      anticipationsFound: 1,
      ordersCmvEnriched: 1,
      ordersNotInOrderApiRetention: 1, // ord-expired-404 tratado sem quebrar!
      unmatchedSkus: [],
      usedSalesFallback: false,
    });

    // Verifica CMV congelado no evento SALE do pedido enriquecido (2 un * 430c = 860c)
    const enrichedSale = upsertedLedger.find(
      (r) => r.external_event_id === 'evt-sale-recent'
    );
    expect(enrichedSale?.cmv_cents).toBe(860);

    // Verifica ANTICIPATION_FEE gerada em centavos (R$ 12,50 = 1250c)
    const anticEvent = upsertedLedger.find(
      (r) => r.event_type === 'ANTICIPATION_FEE'
    );
    expect(anticEvent?.amount_cents).toBe(1250);

    // Verifica snapshot congelado de itens em financial_order_items
    expect(insertedOrderItems).toEqual([
      expect.objectContaining({
        channel: 'IFOOD',
        external_order_id: 'ord-recent-1',
        menu_item_id: 'mi-carne',
        external_sku: 'IFD-EMP-CARNE',
        quantity: 2,
        unit_cost_cmv_cents: 430,
      }),
    ]);

    expect(upsertedSettlements[0]).toMatchObject({
      external_settlement_id: 'settle-51',
      amount_cents: 145025,
      status: 'SCHEDULED',
    });

    expect(credUpdates.at(-1)).toMatchObject({
      status: 'connected',
      last_error: null,
    });
  });

  it('distinguishes CloudFront WAF 403 IP block from invalid credentials (401) and Distributed userCode apps', async () => {
    // 1. Sanitização de caracteres invisíveis de cópia/cola (zero-width space, BOM, aspas)
    expect(
      sanitizeCredentialInput(' \u200B"85aa76e9-53ba-49cd-a76f-cf8ee023b39f"\uFEFF ')
    ).toBe('85aa76e9-53ba-49cd-a76f-cf8ee023b39f');

    // 2. Simula bloqueio 403 de CloudFront WAF (ex: servidor fora do Brasil)
    const wafFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('User-Agent')).toContain('LaEmpanadasCRM/1.0');
      return new Response(
        '<html><body><h1>403 ERROR</h1><p>The Amazon CloudFront distribution is configured to block access from your country. Reference #18.abc123def</p></body></html>',
        {
          status: 403,
          headers: {
            'Content-Type': 'text/html',
            server: 'CloudFront',
            'x-amz-cf-id': 'cf-ref-998877',
          },
        }
      );
    });
    const wafConnector = new IfoodFinancialConnector({
      fetchFn: wafFetch as unknown as typeof fetch,
    });
    await expect(wafConnector.authenticate(makeCreds())).rejects.toMatchObject({
      name: 'IfoodApiError',
      status: 403,
      diagnosticCode: 'CLOUDFRONT_WAF_BLOCK',
      referenceId: '18.abc123def',
    });

    // 3. Simula 401 do ifood-mesh (Client Secret inválido)
    const invalidSecretConnector = new IfoodFinancialConnector({
      fetchFn: (async () =>
        jsonResponse(
          {
            error: {
              code: 'Unauthorized',
              message: 'Invalid credentials to authenticate Client',
            },
          },
          401,
          { server: 'ifood-mesh' }
        )) as unknown as typeof fetch,
    });
    await expect(
      invalidSecretConnector.authenticate(makeCreds())
    ).rejects.toMatchObject({
      status: 401,
      diagnosticCode: 'INVALID_CREDENTIALS',
    });

    // 4. Simula app Distribuído exigindo fluxo userCode + authorization_code
    const distFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const bodyStr = String(init?.body ?? '');
      if (url.endsWith('/oauth/userCode')) {
        return jsonResponse({
          userCode: 'ABCD-1234',
          authorizationCodeVerifier: 'verifier-xyz-999',
          verificationUrl: 'https://portal.ifood.com.br/apps/code',
          verificationUrlComplete:
            'https://portal.ifood.com.br/apps/code?c=ABCD-1234',
          expiresIn: 600,
        });
      }
      if (
        url.endsWith('/oauth/token') &&
        bodyStr.includes('grantType=client_credentials')
      ) {
        return jsonResponse(
          {
            error: {
              code: 'BadRequest',
              message: 'Grant type not authorized for client',
            },
          },
          403,
          { server: 'ifood-mesh' }
        );
      }
      if (
        url.endsWith('/oauth/token') &&
        bodyStr.includes('grantType=authorization_code')
      ) {
        return jsonResponse({
          accessToken: 'dist-access-tok-1',
          refreshToken: 'dist-refresh-tok-1',
          expiresIn: 3600,
        });
      }
      return jsonResponse({}, 404);
    });

    const distConnector = new IfoodFinancialConnector({
      fetchFn: distFetch as unknown as typeof fetch,
    });

    let capturedErr: IfoodApiError | null = null;
    try {
      await distConnector.authenticate(makeCreds());
    } catch (e) {
      capturedErr = e as IfoodApiError;
    }
    expect(capturedErr?.diagnosticCode).toBe('DISTRIBUTED_FLOW_REQUIRED');

    const codeStep = await distConnector.requestUserCode('dummy-client-id');
    expect(codeStep.userCode).toBe('ABCD-1234');

    const exchanged = await distConnector.exchangeAuthorizationCode({
      accountId: ACC,
      clientId: 'dummy-client-id',
      clientSecretEncrypted: encryptChannelSecret('dummy-secret'),
      authorizationCode: 'AUTH-CODE-777',
      authorizationCodeVerifier: codeStep.authorizationCodeVerifier,
    });
    expect(exchanged.accessToken).toBe('dist-access-tok-1');
    expect(exchanged.refreshToken).toBe('dist-refresh-tok-1');
  });

  it('chunks /sales into <=7-day windows, adapts dynamically to upstream max-day errors and sends x-request-homologation', async () => {
    const salesWindows: string[] = [];
    const homologationHeaders: Array<string | null> = [];
    let settlementsCallCount = 0;

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);

      if (url.pathname.endsWith('/oauth/token')) {
        return jsonResponse({ accessToken: 'tok-homolog', expiresIn: 3600 });
      }

      homologationHeaders.push(headers.get('x-request-homologation'));

      if (url.pathname.endsWith('/sales')) {
        const b = url.searchParams.get('beginSalesDate')!;
        const e = url.searchParams.get('endSalesDate')!;
        const days =
          Math.floor(
            (Date.parse(`${e}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) /
              86_400_000
          ) + 1;
        if (days > 8) {
          return jsonResponse(
            {
              error: {
                code: 'BadRequest',
                message: 'The maximum allowed search range is 8 days.',
              },
            },
            400,
            { server: 'ifood-mesh' }
          );
        }
        salesWindows.push(`${b}..${e}`);
        return jsonResponse({
          hasNextPage: false,
          sales: [
            {
              orderId: `ord-${b}`,
              orderDate: b,
              orderStatus: 'CONCLUDED',
              grossValue: 42,
              netValue: 36.9,
            },
          ],
        });
      }

      if (url.pathname.endsWith('/settlements')) {
        settlementsCallCount += 1;
        const b = url.searchParams.get('beginPaymentDate')!;
        const e = url.searchParams.get('endPaymentDate')!;
        const days =
          Math.floor(
            (Date.parse(`${e}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) /
              86_400_000
          ) + 1;
        // Simula iFood reduzindo dinamicamente o limite de /settlements p/ 8 dias
        if (days > 8) {
          return jsonResponse(
            {
              error: {
                code: 'BadRequest',
                message: 'The maximum allowed search range is 8 days.',
              },
            },
            400,
            { server: 'ifood-mesh' }
          );
        }
        return jsonResponse({
          hasNextPage: false,
          settlements: [
            {
              settlementId: `st-${b}`,
              merchantId: 'merchant-uuid-1',
              type: 'REPASSE',
              amount: 100,
              originalPaymentDate: b,
              status: 'SCHEDULED',
            },
          ],
        });
      }

      return jsonResponse({}, 404);
    });

    const connector = new IfoodFinancialConnector({
      fetchFn: mockFetch as unknown as typeof fetch,
      homologationMode: true,
    });
    const creds = makeCreds();

    // 22 dias (01/12 a 22/12) -> fatiado nativamente em 4 janelas de <= 7 dias p/ /sales!
    const sales = await connector.fetchAllSalesAcrossWindows(
      creds,
      '2026-12-01',
      '2026-12-22'
    );
    expect(salesWindows).toEqual([
      '2026-12-01..2026-12-07',
      '2026-12-08..2026-12-14',
      '2026-12-15..2026-12-21',
      '2026-12-22..2026-12-22',
    ]);
    expect(sales).toHaveLength(4);
    expect(homologationHeaders.every((h) => h === 'true')).toBe(true);

    // /settlements tenta 22 dias -> recebe "maximum allowed search range is 8 days" -> auto-refatia em 4 janelas de 7 dias!
    const settlements = await connector.fetchAllSettlementsAcrossWindows(
      creds,
      '2026-12-01',
      '2026-12-22'
    );
    expect(settlementsCallCount).toBe(5); // 1 tentativa inicial + 4 janelas re-fatiadas
    expect(settlements).toHaveLength(4);
  });
});
