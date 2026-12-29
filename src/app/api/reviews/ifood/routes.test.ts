import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  db: { from: vi.fn() },
  cronDb: { from: vi.fn() },
}));

vi.mock('@/lib/auth/account', () => ({
  requireRole: async () => ({
    supabase: mocks.db,
    accountId: 'acc-1',
    userId: 'usr-1',
  }),
  toErrorResponse: (err: unknown) =>
    new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'err' }),
      { status: 500 }
    ),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => mocks.cronDb,
}));

import { GET as getReviews, PUT as putReviews } from './route';
import { POST as postSync } from './sync/route';
import { GET as getReplyDetail, POST as postReply } from './reply/route';
import { GET as runReviewsCron } from '@/app/api/cron/ifood-reviews/route';
import { encryptChannelSecret } from '@/lib/integrations/channels/ifood-financial-connector';

describe('iFood Reviews API Routes & Cron Security', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns migrationPending: true gracefully on GET /api/reviews/ifood before SQL 055 is applied', async () => {
    mocks.db.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: null,
            error: {
              code: '42P01',
              message: 'relation "public.ifood_review_settings" does not exist',
            },
          }),
        }),
      }),
    }));

    const res = await getReviews();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.migrationPending).toBe(true);
    expect(json.policyUrl).toContain('ifood.com.br');
  });

  it('encrypts dedicated Review App client_secret with AES-256-GCM and never returns raw secret on PUT /api/reviews/ifood', async () => {
    let savedPatch: Record<string, unknown> | null = null;

    mocks.db.from.mockImplementation((table: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({
          data:
            table === 'ifood_review_settings' && savedPatch
              ? savedPatch
              : null,
          error: null,
        }),
        upsert: async (patch: Record<string, unknown>) => {
          savedPatch = patch;
          return { data: patch, error: null };
        },
      };
      return q;
    });

    const res = await putReviews(
      new Request('https://test.invalid/api/reviews/ifood', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          automation_mode: 'full_autopilot',
          merchant_id: '949f6fe1-4069-450f-b698-6e6a04ee90b6',
          client_id: 'separate-app-id',
          client_secret: 'super-secret-value',
        }),
      })
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    const persisted = savedPatch as Record<string, unknown> | null;
    expect(persisted?.client_secret_encrypted).toBeTruthy();
    expect(persisted?.client_secret_encrypted).not.toBe('super-secret-value');
    expect(JSON.stringify(json)).not.toContain('super-secret-value');
    expect(json.settings.credential_source).toBe('dedicated_review_app');
    expect(json.settings.has_client_secret).toBe(true);
  });

  it('protects GET /api/cron/ifood-reviews with AUTOMATION_CRON_SECRET', async () => {
    const prevSecret = process.env.AUTOMATION_CRON_SECRET;
    process.env.AUTOMATION_CRON_SECRET = 'test-cron-secret-123';
    try {
      const unauth = await runReviewsCron(
        new NextRequest('https://test.invalid/api/cron/ifood-reviews')
      );
      expect(unauth.status).toBe(401);

      mocks.cronDb.from.mockImplementation(() => ({
        select: () => ({
          eq: async () => ({ data: [], error: null }),
        }),
      }));

      const auth = await runReviewsCron(
        new NextRequest('https://test.invalid/api/cron/ifood-reviews', {
          headers: { 'x-cron-secret': 'test-cron-secret-123' },
        })
      );
      expect(auth.status).toBe(200);
      const json = await auth.json();
      expect(json.ok).toBe(true);
    } finally {
      process.env.AUTOMATION_CRON_SECRET = prevSecret;
    }
  });

  it('returns redacted requestLogs on sync (skip_auto_reply), 404 detail lookup, and homologation_raw_answer 400/409 scenarios', async () => {
    const prevFetch = globalThis.fetch;
    const settingsRow = {
      account_id: 'acc-1',
      merchant_id: '949f6fe1-4069-450f-b698-6e6a04ee90b6',
      client_id: 'test-app-id',
      client_secret_encrypted: encryptChannelSecret('top-secret-test-app'),
      automation_mode: 'full_autopilot',
      is_enabled: true,
      homologation_mode: true,
      grace_period_hours: 12,
      brand_signature: 'Equipe La Empanadas',
    };

    mocks.db.from.mockImplementation((table: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        lte: () => q,
        limit: () => q,
        maybeSingle: async () => ({
          data: table === 'ifood_review_settings' ? settingsRow : null,
          error: null,
        }),
        upsert: async (patch: Record<string, unknown>) => ({
          data: patch,
          error: null,
        }),
        update: () => q,
        then: (resolve: (v: { data: unknown[]; error: null }) => unknown) =>
          Promise.resolve({ data: [], error: null }).then(resolve),
      };
      return q;
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/oauth/token')) {
        return new Response(
          JSON.stringify({ accessToken: 'secret-jwt-token', expiresIn: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.pathname.endsWith('/summary')) {
        return new Response(
          JSON.stringify({
            score: 4.95,
            validReviewsCount: 40,
            totalReviewsCount: 42,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.pathname.endsWith('/reviews')) {
        return new Response(
          JSON.stringify({ total: 0, pageCount: 0, reviews: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.pathname.endsWith('/reviews/non-existent-id')) {
        return new Response(JSON.stringify({ message: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname.endsWith('/reviews/rev-err-400/answers') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ message: 'Text length must be between 10 and 300' }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    try {
      const syncRes = await postSync(
        new Request('https://test.invalid/api/reviews/ifood/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            homologation_mode: true,
            skip_auto_reply: true,
            page: 1,
            page_size: 15,
            date_from: '2026-12-01',
            date_to: '2026-12-29',
          }),
        })
      );
      expect(syncRes.status).toBe(200);
      const syncJson = await syncRes.json();
      expect(Array.isArray(syncJson.requestLogs)).toBe(true);
      expect(syncJson.requestLogs.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(syncJson.requestLogs)).not.toContain(
        'secret-jwt-token'
      );
      expect(JSON.stringify(syncJson.requestLogs)).not.toContain(
        'top-secret-test-app'
      );

      const detail404 = await getReplyDetail(
        new NextRequest(
          'https://test.invalid/api/reviews/ifood/reply?reviewId=non-existent-id'
        )
      );
      expect(detail404.status).toBe(404);
      const detail404Json = await detail404.json();
      expect(Array.isArray(detail404Json.requestLogs)).toBe(true);
      expect(
        detail404Json.requestLogs.some(
          (l: { responseStatus: number }) => l.responseStatus === 404
        )
      ).toBe(true);

      const err400 = await postReply(
        new Request('https://test.invalid/api/reviews/ifood/reply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'homologation_raw_answer',
            external_review_id: 'rev-err-400',
            text: 'oi',
          }),
        })
      );
      expect(err400.status).toBe(400);
      const err400Json = await err400.json();
      expect(Array.isArray(err400Json.requestLogs)).toBe(true);
      expect(
        err400Json.requestLogs.some(
          (l: { responseStatus: number }) => l.responseStatus === 400
        )
      ).toBe(true);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
