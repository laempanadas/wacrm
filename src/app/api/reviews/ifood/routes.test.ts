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
import { GET as runReviewsCron } from '@/app/api/cron/ifood-reviews/route';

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
});
