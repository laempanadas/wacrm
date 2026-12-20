import { NextResponse, type NextRequest } from 'next/server';
import { loadPublicMenuRows } from '@/lib/cardapio/public-catalog-loader';
import { buildPublicSiteCardapioPayload } from '@/lib/cardapio/unified-catalog';

export const dynamic = 'force-dynamic';

const ALLOWED_ORIGIN_PATTERNS = [
  /^https:\/\/(?:www\.)?laempanadas\.com\.br$/i,
  /^https:\/\/empanadas-site[a-z0-9-]*\.vercel\.app$/i,
  /^http:\/\/localhost(?::\d+)?$/i,
  /^http:\/\/127\.0\.0\.1(?::\d+)?$/i,
];

function buildCorsHeaders(origin: string | null): Record<string, string> {
  const allowedOrigin =
    origin && ALLOWED_ORIGIN_PATTERNS.some((re) => re.test(origin))
      ? origin
      : 'https://www.laempanadas.com.br';

  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export async function OPTIONS(request: NextRequest) {
  const origin = request.headers.get('origin');
  return new NextResponse(null, {
    status: 204,
    headers: buildCorsHeaders(origin),
  });
}

export async function GET(request: NextRequest) {
  const origin = request.headers.get('origin');
  const corsHeaders = buildCorsHeaders(origin);

  try {
    const requestedAccountId = request.nextUrl.searchParams.get('account_id');
    const { rows, storeSettings } = await loadPublicMenuRows({
      accountId: requestedAccountId,
    });
    const payload = buildPublicSiteCardapioPayload(rows, {
      isStoreOpen: storeSettings.is_store_open,
      siteEnabled: storeSettings.site_enabled,
      pauseReason: storeSettings.pause_reason,
    });

    return NextResponse.json(payload, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Cache-Control':
          'public, max-age=0, s-maxage=3, stale-while-revalidate=15',
      },
    });
  } catch (err) {
    console.error('[GET /api/public/cardapio] error:', err);
    return NextResponse.json(
      { error: 'Não foi possível carregar o cardápio no momento.' },
      {
        status: 503,
        headers: {
          ...corsHeaders,
          'Cache-Control': 'no-store',
        },
      }
    );
  }
}
