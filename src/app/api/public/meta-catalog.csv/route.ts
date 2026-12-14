import { NextResponse, type NextRequest } from 'next/server';
import { loadPublicMenuRows } from '@/lib/cardapio/public-catalog-loader';
import { buildMetaCatalogCsv } from '@/lib/cardapio/unified-catalog';

export async function GET(request: NextRequest) {
  try {
    const requestedAccountId = request.nextUrl.searchParams.get('account_id');
    const { rows } = await loadPublicMenuRows({
      accountId: requestedAccountId,
    });

    const csv = buildMetaCatalogCsv(rows);

    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'inline; filename="meta-catalog.csv"',
        'Cache-Control':
          'public, max-age=30, s-maxage=60, stale-while-revalidate=300',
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
