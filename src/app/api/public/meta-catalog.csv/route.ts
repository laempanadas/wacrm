import { NextResponse, type NextRequest } from 'next/server';
import { loadPublicMenuRows } from '@/lib/cardapio/public-catalog-loader';
import { isMetaCartOpen } from '@/lib/cardapio/store-settings';
import { buildMetaCatalogCsv } from '@/lib/cardapio/unified-catalog';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { extractTrustedClientIp } from '@/lib/security/request-shield';

export const dynamic = 'force-dynamic';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  const ip = extractTrustedClientIp(request);
  const limit = checkRateLimit(
    `public-meta-csv:${ip}`,
    RATE_LIMITS.publicCatalog
  );
  if (!limit.success) {
    return rateLimitResponse(limit);
  }

  const rawAccountId = request.nextUrl.searchParams.get('account_id')?.trim();
  if (rawAccountId && !UUID_REGEX.test(rawAccountId)) {
    return NextResponse.json(
      { error: 'Parâmetro account_id inválido.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const { rows, storeSettings } = await loadPublicMenuRows({
      accountId: rawAccountId || null,
    });

    const csv = buildMetaCatalogCsv(rows, undefined, {
      forceOutOfStock: !isMetaCartOpen(storeSettings),
    });

    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'inline; filename="meta-catalog.csv"',
        'Cache-Control':
          'public, max-age=10, s-maxage=30, stale-while-revalidate=120',
      },
    });
  } catch (err) {
    console.error('[GET /api/public/meta-catalog.csv] error:', err);
    return NextResponse.json(
      { error: 'Falha ao gerar o feed CSV do catálogo Meta.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
