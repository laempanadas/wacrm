import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockRequireApiKey,
  mockSyncIfoodAccountPeriod,
  mockSyncAndAutoReplyIfoodReviews,
} = vi.hoisted(() => ({
  mockRequireApiKey: vi.fn(),
  mockSyncIfoodAccountPeriod: vi.fn(),
  mockSyncAndAutoReplyIfoodReviews: vi.fn(),
}));

vi.mock('@/lib/auth/api-context', () => ({
  requireApiKey: mockRequireApiKey,
}));

vi.mock('@/lib/finance/server-helpers', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/finance/server-helpers')
  >('@/lib/finance/server-helpers');
  return {
    ...actual,
    ensureAccountFinancialSeeded: vi.fn().mockResolvedValue({
      migrationPending: false,
    }),
  };
});

vi.mock('@/lib/integrations/channels/ifood-sync-service', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/integrations/channels/ifood-sync-service')
  >('@/lib/integrations/channels/ifood-sync-service');
  return {
    ...actual,
    syncIfoodAccountPeriod: mockSyncIfoodAccountPeriod,
  };
});

vi.mock('@/lib/integrations/channels/ifood-review-service', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/integrations/channels/ifood-review-service')
  >('@/lib/integrations/channels/ifood-review-service');
  return {
    ...actual,
    syncAndAutoReplyIfoodReviews: mockSyncAndAutoReplyIfoodReviews,
  };
});

import { POST } from './route';

describe('POST /api/v1/finance/sync-channels — Hermes Pre-Closing Sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireApiKey.mockResolvedValue({
      authType: 'api_key',
      supabase: {},
      accountId: 'acc-laempanadas',
      keyId: 'key-hermes',
      scopes: ['finance:read', 'finance:write'],
      createdBy: 'user-owner',
    });
  });

  it('sincroniza iFood Financial v3.0 e iFood Reviews v2.0 em uma única chamada autenticada', async () => {
    mockSyncIfoodAccountPeriod.mockResolvedValue({
      beginDate: '2026-12-21',
      endDate: '2026-12-28',
      windowsProcessed: 1,
      ledgerEventsUpserted: 42,
      settlementsUpserted: 2,
      anticipationsFound: 0,
      ordersCmvEnriched: 15,
      ordersNotInOrderApiRetention: 0,
      unmatchedSkus: [],
      usedSalesFallback: false,
    });
    mockSyncAndAutoReplyIfoodReviews.mockResolvedValue({
      fetchedCount: 8,
      autoRepliedNow: 6,
      scheduledCount: 0,
      draftsPendingManual: 2,
      officialScore: 4.9,
    });

    const req = new NextRequest(
      'https://crm.example.com/api/v1/finance/sync-channels',
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer wacrm_live_test_hermes_token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          start: '2026-12-21',
          end: '2026-12-28',
        }),
      }
    );

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(mockRequireApiKey).toHaveBeenCalledWith(req, 'finance:write');
    expect(json.data.ifood_finance.ok).toBe(true);
    expect(json.data.ifood_finance.summary.ledgerEventsUpserted).toBe(42);
    expect(json.data.ifood_reviews.ok).toBe(true);
    expect(json.data.ifood_reviews.summary.autoRepliedNow).toBe(6);
  });

  it('isola falha de um canal sem impedir a sincronização do outro', async () => {
    mockSyncIfoodAccountPeriod.mockRejectedValue(
      new Error('Token temporariamente indisponível')
    );
    mockSyncAndAutoReplyIfoodReviews.mockResolvedValue({
      fetchedCount: 3,
      autoRepliedNow: 3,
      scheduledCount: 0,
      draftsPendingManual: 0,
      officialScore: 4.95,
    });

    const req = new NextRequest(
      'https://crm.example.com/api/v1/finance/sync-channels',
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer wacrm_live_test_hermes_token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({}),
      }
    );

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.data.ifood_finance.ok).toBe(false);
    expect(json.data.ifood_finance.error).toContain('Token temporariamente');
    expect(json.data.ifood_reviews.ok).toBe(true);
    expect(json.data.ifood_reviews.summary.autoRepliedNow).toBe(3);
  });
});
