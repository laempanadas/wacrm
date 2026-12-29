import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { encryptChannelSecret, IfoodApiError } from './ifood-financial-connector';
import {
  IFOOD_OFFICIAL_REVIEW_POLICY_URL,
  IfoodReviewConnector,
} from './ifood-review-connector';
import {
  detectKitchenAttentionTags,
  generateSmartReviewReply,
  sanitizeAndValidateIfoodReply,
} from './ifood-review-responder';
import {
  buildKitchenReviewsDigest,
  syncAndAutoReplyIfoodReviews,
  type IfoodReviewRowView,
} from './ifood-review-service';
import type { EncryptedChannelCredentialsRecord } from './types';

const ACC = '00000000-0000-0000-0000-000000000001';

function makeCreds(
  overrides?: Partial<EncryptedChannelCredentialsRecord>
): EncryptedChannelCredentialsRecord {
  return {
    accountId: ACC,
    channel: 'IFOOD',
    merchantId: '949f6fe1-4069-450f-b698-6e6a04ee90b6',
    clientId: 'review-app-client-id',
    clientSecretEncrypted: encryptChannelSecret('review-app-secret'),
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
  });
}

describe('iFood Review API v2.0 Connector & Homologation Compliance', () => {
  it('enforces pageSize <= 50, handles /summary, 404 on /reviews/{id}, 10..300 chars and 409 on /answers, and sends x-request-homologation', async () => {
    const seenUrls: string[] = [];
    const seenHomologHeaders: Array<string | null> = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      seenUrls.push(url.pathname + url.search);
      const headers = new Headers(init?.headers);

      if (url.pathname.endsWith('/oauth/token')) {
        return jsonResponse({ accessToken: 'tok-rev-1', expiresIn: 3600 });
      }

      seenHomologHeaders.push(headers.get('x-request-homologation'));

      if (url.pathname.endsWith('/summary')) {
        return jsonResponse({
          score: 4.92,
          validReviewsCount: 148,
          totalReviewsCount: 165,
        });
      }

      if (url.pathname.endsWith('/reviews')) {
        expect(Number(url.searchParams.get('pageSize'))).toBeLessThanOrEqual(50);
        return jsonResponse({
          total: 1,
          pageCount: 1,
          reviews: [
            {
              id: 'rev-1',
              score: 5,
              comment: 'Empanada de carne maravilhosa e massa crocante!',
              createdAt: '2026-12-26T20:00:00Z',
              status: 'NOT_REPLIED',
              visibility: 'PUBLIC',
              order: { id: 'ord-99', shortId: '4821' },
              questions: [
                {
                  title: 'O que você mais gostou?',
                  answers: [{ title: 'Sabor excelente' }],
                },
              ],
              replies: [],
            },
          ],
        });
      }

      if (url.pathname.endsWith('/reviews/missing-id')) {
        return jsonResponse({ message: 'Not Found' }, 404);
      }

      if (url.pathname.endsWith('/reviews/already-answered/answers')) {
        return jsonResponse({ message: 'Already answered' }, 409);
      }

      if (url.pathname.endsWith('/reviews/rev-1/answers') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { text: string };
        return jsonResponse(
          {
            reviewId: 'rev-1',
            text: body.text,
            createdAt: '2026-12-27T11:30:00Z',
          },
          201
        );
      }

      return jsonResponse({}, 404);
    });

    const connector = new IfoodReviewConnector({
      fetchFn: mockFetch as unknown as typeof fetch,
      homologationMode: true,
    });
    const creds = makeCreds();

    expect(IFOOD_OFFICIAL_REVIEW_POLICY_URL).toContain('ifood.com.br');

    const summary = await connector.fetchSummary(creds);
    expect(summary).toEqual({
      score: 4.92,
      validReviewsCount: 148,
      totalReviewsCount: 165,
    });

    // Tenta pedir pageSize=200 -> conector DEVE travar em 50 para homologação!
    const list = await connector.fetchReviews(creds, { page: 1, pageSize: 200 });
    expect(list.pageSize).toBe(50);
    expect(list.reviews).toHaveLength(1);
    expect(list.reviews[0].order?.shortId).toBe('4821');

    // 404 em /reviews/{id} retorna null graciosamente
    const missing = await connector.fetchReviewById(creds, 'missing-id');
    expect(missing).toBeNull();

    // Resposta < 10 chars é barrada com 400 antes mesmo da rede
    await expect(
      connector.postReviewAnswer(creds, 'rev-1', 'Curto')
    ).rejects.toMatchObject({ status: 400 });

    // Resposta > 300 chars é barrada com 400
    await expect(
      connector.postReviewAnswer(creds, 'rev-1', 'A'.repeat(305))
    ).rejects.toMatchObject({ status: 400 });

    // Conflito 409 tratado com erro tipado
    await expect(
      connector.postReviewAnswer(
        creds,
        'already-answered',
        'Muito obrigado pelo seu feedback sincero!'
      )
    ).rejects.toBeInstanceOf(IfoodApiError);

    // Publicação válida (201 Created)
    const posted = await connector.postReviewAnswer(
      creds,
      'rev-1',
      'Muito obrigado pelo carinho e pelas 5 estrelas! Esperamos você em breve!'
    );
    expect(posted.reviewId).toBe('rev-1');
    expect(seenHomologHeaders.every((h) => h === 'true')).toBe(true);
  });

  it('captures redacted requestLogs for OAuth, summary, ISO date-filtered reviews, 404 detail, and upstream 400/409/201 answers', async () => {
    const secret = 'my-ultra-secret-client-secret';
    const rawToken = 'jwt-sensitive-access-token-xyz';

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/oauth/token')) {
        return jsonResponse({
          accessToken: rawToken,
          refreshToken: 'refresh-secret-999',
          expiresIn: 3600,
        });
      }
      if (url.pathname.endsWith('/summary')) {
        return jsonResponse({
          score: 4.8,
          validReviewsCount: 25,
          totalReviewsCount: 28,
        });
      }
      if (url.pathname.endsWith('/reviews')) {
        return jsonResponse({
          total: 25,
          pageCount: 3,
          reviews: [
            {
              id: 'rev-homolog-1',
              score: 5,
              comment: 'Excelente!',
              createdAt: '2026-12-25T18:00:00Z',
              status: 'NOT_REPLIED',
              visibility: 'PUBLIC',
              replies: [],
            },
          ],
        });
      }
      if (url.pathname.endsWith('/reviews/id-inexistente-404')) {
        return jsonResponse(
          { code: 'NotFound', message: 'Review not found' },
          404
        );
      }
      if (url.pathname.endsWith('/reviews/rev-homolog-1/answers')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
        const txt = (body.text ?? '').trim();
        if (txt.length < 10 || txt.length > 300) {
          return jsonResponse(
            {
              code: 'BadRequest',
              message: 'Answer text must contain between 10 and 300 characters',
            },
            400
          );
        }
        return jsonResponse(
          {
            reviewId: 'rev-homolog-1',
            text: txt,
            createdAt: '2026-12-29T12:00:00Z',
          },
          201
        );
      }
      if (url.pathname.endsWith('/reviews/rev-already-replied/answers')) {
        return jsonResponse(
          { code: 'Conflict', message: 'Review already has an answer' },
          409
        );
      }
      return jsonResponse({}, 404);
    });

    const connector = new IfoodReviewConnector({
      fetchFn: mockFetch as unknown as typeof fetch,
      homologationMode: true,
    });
    const creds = makeCreds({
      clientSecretEncrypted: encryptChannelSecret(secret),
    });

    await connector.fetchSummary(creds);
    const filtered = await connector.fetchReviews(creds, {
      page: 1,
      pageSize: 10,
      dateFrom: '2026-12-01',
      dateTo: '2026-12-29',
      addCount: true,
    });
    expect(filtered.pageSize).toBe(10);
    expect(filtered.totalCount).toBe(25);

    const notFound = await connector.fetchReviewById(
      creds,
      'id-inexistente-404'
    );
    expect(notFound).toBeNull();

    // Upstream 400 com bypassLocalLengthGuard=true (gera log real no Aplicativo de Teste)
    await expect(
      connector.postReviewAnswer(creds, 'rev-homolog-1', 'Curto', {
        bypassLocalLengthGuard: true,
      })
    ).rejects.toMatchObject({ status: 400 });

    // Upstream 409
    await expect(
      connector.postReviewAnswer(
        creds,
        'rev-already-replied',
        'Agradecemos muito pela sua avaliação!'
      )
    ).rejects.toMatchObject({ status: 409 });

    // Upstream 201
    await connector.postReviewAnswer(
      creds,
      'rev-homolog-1',
      'Muito obrigado pela avaliação e preferência!'
    );

    const logs = connector.getRequestLogs();
    expect(logs.length).toBe(7); // oauth + summary + reviews + 404 + 400 + 409 + 201

    const reviewsLog = logs.find((l) => l.url.includes('/reviews?'));
    expect(reviewsLog?.url).toContain('dateFrom=2026-12-01T00%3A00%3A00Z');
    expect(reviewsLog?.url).toContain('dateTo=2026-12-29T23%3A59%3A59Z');
    expect(reviewsLog?.homologationHeader).toBe(true);

    const statuses = logs.map((l) => l.responseStatus);
    expect(statuses).toEqual([200, 200, 200, 404, 400, 409, 201]);

    // Garantia absoluta de segurança: nenhum segredo ou JWT aparece nos logs exportáveis
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain(rawToken);
    expect(serialized).not.toContain('refresh-secret-999');
  });
});

describe('iFood Review Policy Guard-rails & Kitchen Diagnostics', () => {
  it('strips prohibited external URLs, WhatsApp numbers, emails and @handles and clamps length to <= 300 chars', () => {
    const raw =
      '"Olá João! Peça direto no nosso site https://www.laempanadas.com.br ou chame no WhatsApp (11) 95290-6285 / @laempanadas ou contato@laempanadas.com.br para ganhar desconto! ' +
      'Agradecemos muito pela sua avaliação e ficamos felizes demais que tenha gostado das nossas empanadas assadas na hora com massa leve e crocante!"';

    const clean = sanitizeAndValidateIfoodReply(raw);
    expect(clean.valid).toBe(true);
    expect(clean.text).not.toMatch(/https?:\/\/|laempanadas\.com\.br/i);
    expect(clean.text).not.toMatch(/95290/);
    expect(clean.text).not.toMatch(/@laempanadas/);
    expect(clean.text.length).toBeGreaterThanOrEqual(10);
    expect(clean.text.length).toBeLessThanOrEqual(300);
  });

  it('detects operational kitchen alerts and praises accurately', async () => {
    const tagsAlert = detectKitchenAttentionTags({
      score: 2,
      comment: 'Demorou 1 hora pra chegar e a empanada veio fria e caixa amassada',
    });
    expect(tagsAlert).toEqual(
      expect.arrayContaining([
        'alerta_atraso',
        'alerta_temperatura',
        'alerta_embalagem',
      ])
    );

    const replyRecovery = await generateSmartReviewReply({
      reviewId: 'rev-low-1',
      score: 2,
      comment: 'Demorou muito e chegou fria',
      customerName: 'Carlos Silva',
    });
    expect(replyRecovery.isNegativeOrCritical).toBe(true);
    expect(replyRecovery.text).toContain('Olá, Carlos!');
    expect(replyRecovery.text.length).toBeLessThanOrEqual(300);
  });
});

describe('Full Autopilot & Grace-Period Orchestration + Migration 055 PGlite', () => {
  it('applies 055_ifood_reviews_automation.sql cleanly on real Postgres (PGlite)', async () => {
    const pg = new PGlite();
    try {
      await pg.exec(`
        CREATE TABLE public.accounts (id uuid PRIMARY KEY);
        CREATE OR REPLACE FUNCTION public.is_account_member(p_acc uuid, p_role text)
        RETURNS boolean LANGUAGE sql AS $$ SELECT true; $$;
      `);
      await pg.exec(
        readFileSync(
          'supabase/migrations/055_ifood_reviews_automation.sql',
          'utf8'
        )
      );

      await pg.query('INSERT INTO public.accounts VALUES ($1)', [ACC]);
      await pg.query(
        'INSERT INTO public.ifood_review_settings (account_id) VALUES ($1)',
        [ACC]
      );
      const settingsRes = await pg.query<{ automation_mode: string }>(
        'SELECT automation_mode FROM public.ifood_review_settings WHERE account_id = $1',
        [ACC]
      );
      expect(settingsRes.rows[0].automation_mode).toBe('full_autopilot');
    } finally {
      await pg.close();
    }
  }, 30_000);

  it('auto-replies 1★ to 5★ in full_autopilot using dedicated Review App credentials without touching Financial credentials', async () => {
    const answeredReviews: Array<{ id: string; text: string }> = [];
    const upsertedReviews: Array<Record<string, unknown>> = [];
    const nowMs = Date.parse('2026-12-27T12:00:00Z');

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/oauth/token')) {
        return jsonResponse({ accessToken: 'tok-auto', expiresIn: 3600 });
      }
      if (url.pathname.endsWith('/summary')) {
        return jsonResponse({
          score: 4.85,
          validReviewsCount: 90,
          totalReviewsCount: 100,
        });
      }
      if (url.pathname.endsWith('/reviews')) {
        return jsonResponse({
          total: 2,
          pageCount: 1,
          reviews: [
            {
              id: 'rev-5star',
              score: 5,
              comment: null,
              createdAt: '2026-12-26T22:00:00Z',
              status: 'NOT_REPLIED',
              visibility: 'PUBLIC',
              replies: [],
            },
            {
              id: 'rev-2star',
              score: 2,
              comment: 'Chegou um pouco fria hoje.',
              createdAt: '2026-12-26T21:00:00Z',
              status: 'NOT_REPLIED',
              visibility: 'PRIVATE',
              replies: [],
            },
          ],
        });
      }
      if (url.pathname.includes('/answers') && init?.method === 'POST') {
        const parts = url.pathname.split('/');
        const revId = parts[parts.length - 2];
        const body = JSON.parse(String(init.body)) as { text: string };
        answeredReviews.push({ id: revId, text: body.text });
        return jsonResponse(
          { reviewId: revId, text: body.text, createdAt: '2026-12-27T12:00:05Z' },
          201
        );
      }
      return jsonResponse({}, 404);
    });

    const settingsRow = {
      account_id: ACC,
      merchant_id: 'merchant-separate-app',
      client_id: 'separate-review-client-id',
      client_secret_encrypted: encryptChannelSecret('separate-review-secret'),
      automation_mode: 'full_autopilot',
      is_enabled: true,
      homologation_mode: false,
      grace_period_hours: 12,
      brand_signature: 'Equipe La Empanadas',
    };

    const db = {
      from: (table: string) => {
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
          upsert: async (payload: Record<string, unknown>) => {
            if (table === 'ifood_reviews') upsertedReviews.push(payload);
            return { data: payload, error: null };
          },
          update: () => q,
          then: (resolve: (v: { data: unknown[]; error: null }) => unknown) =>
            Promise.resolve({ data: [], error: null }).then(resolve),
        };
        return q;
      },
    } as unknown as SupabaseClient;

    const connector = new IfoodReviewConnector({
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const result = await syncAndAutoReplyIfoodReviews(db, {
      accountId: ACC,
      nowMs,
      aiConfigOverride: null,
      connector,
    });

    expect(result.fetchedCount).toBe(2);
    expect(result.autoRepliedNow).toBe(2);
    expect(answeredReviews.map((a) => a.id)).toEqual(['rev-5star', 'rev-2star']);
    expect(
      answeredReviews.every((a) => a.text.length >= 10 && a.text.length <= 300)
    ).toBe(true);

    const digest = buildKitchenReviewsDigest(
      upsertedReviews as unknown as IfoodReviewRowView[]
    );
    expect(digest.autoRepliedCount).toBe(2);
    expect(digest.topAlerts[0]?.tag).toBe('alerta_temperatura');
  });

  it('supports skipAutoReply mode for homologation video recording: prepares drafts without auto-posting answers (even for 5★)', async () => {
    let postAnswerCalls = 0;
    const upsertedReviews: Array<Record<string, unknown>> = [];
    const nowMs = Date.parse('2026-12-29T12:00:00Z');

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/oauth/token')) {
        return jsonResponse({ accessToken: 'tok-rec', expiresIn: 3600 });
      }
      if (url.pathname.endsWith('/summary')) {
        return jsonResponse({
          score: 4.9,
          validReviewsCount: 12,
          totalReviewsCount: 15,
        });
      }
      if (url.pathname.endsWith('/reviews')) {
        return jsonResponse({
          total: 12,
          pageCount: 2,
          reviews: [
            {
              id: 'rev-open-5star',
              score: 5,
              comment: 'Massa super crocante!',
              createdAt: '2026-12-27T18:00:00Z',
              status: 'NOT_REPLIED',
              visibility: 'PUBLIC',
              replies: [],
            },
          ],
        });
      }
      if (url.pathname.includes('/answers') && init?.method === 'POST') {
        postAnswerCalls += 1;
        return jsonResponse({}, 201);
      }
      return jsonResponse({}, 404);
    });

    const settingsRow = {
      account_id: ACC,
      merchant_id: 'merchant-test-store',
      client_id: 'test-app-client-id',
      client_secret_encrypted: encryptChannelSecret('test-app-secret'),
      automation_mode: 'full_autopilot',
      is_enabled: true,
      homologation_mode: true,
      grace_period_hours: 12,
      brand_signature: 'Equipe La Empanadas',
    };

    const db = {
      from: (table: string) => {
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
          upsert: async (payload: Record<string, unknown>) => {
            if (table === 'ifood_reviews') upsertedReviews.push(payload);
            return { data: payload, error: null };
          },
          update: () => q,
          then: (resolve: (v: { data: unknown[]; error: null }) => unknown) =>
            Promise.resolve({ data: [], error: null }).then(resolve),
        };
        return q;
      },
    } as unknown as SupabaseClient;

    const connector = new IfoodReviewConnector({
      fetchFn: mockFetch as unknown as typeof fetch,
      homologationMode: true,
    });

    const summary = await syncAndAutoReplyIfoodReviews(db, {
      accountId: ACC,
      nowMs,
      aiConfigOverride: null,
      connector,
      skipAutoReply: true,
      page: 1,
      pageSize: 10,
      dateFrom: '2026-12-01',
      dateTo: '2026-12-29',
    });

    expect(postAnswerCalls).toBe(0);
    expect(summary.autoRepliedNow).toBe(0);
    expect(summary.queuedForManualApprovalCount).toBe(1);
    expect(summary.pageInfo).toMatchObject({
      page: 1,
      pageSize: 10,
      totalCount: 12,
      hasNextPage: true,
    });
    expect(upsertedReviews[0]?.reply_status).toBe('needs_approval');
    expect(String(upsertedReviews[0]?.ai_draft_reply ?? '').length).toBeGreaterThanOrEqual(
      10
    );
  });
});
