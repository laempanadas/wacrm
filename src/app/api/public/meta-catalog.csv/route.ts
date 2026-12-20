import { NextResponse, type NextRequest } from 'next/server';
import { loadPublicMenuRows } from '@/lib/cardapio/public-catalog-loader';
import { isMetaCartOpen } from '@/lib/cardapio/store-settings';
import { buildMetaCatalogCsv } from '@/lib/cardapio/unified-catalog';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const requestedAccountId = request.nextUrl.searchParams.get('account_id');
    const { rows, storeSettings } = await loadPublicMenuRows({
      accountId: requestedAccountId,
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
