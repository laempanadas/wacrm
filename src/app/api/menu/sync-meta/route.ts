import { NextResponse } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import {
  discoverMetaCatalogForAccount,
  syncMenuItemsToMetaCatalog,
} from '@/lib/cardapio/meta-catalog-sync';
import type { RawMenuItemRecord } from '@/lib/cardapio/unified-catalog';

export const dynamic = 'force-dynamic';

/**
 * GET /api/menu/sync-meta
 * Retorna o status atual do catálogo Meta vinculado à WABA da conta
 * (auto-detectando `meta_catalog_id` se possível).
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const discovery = await discoverMetaCatalogForAccount(supabase, accountId, {
      persistIfFound: true,
    });
    return NextResponse.json({
      accountId,
      ...discovery,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/menu/sync-meta
 * Opcionalmente salva um `catalogId` informado manualmente e sincroniza
 * todos os produtos ativos de `menu_items` em lote (`items_batch`) com a Meta.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const body = (await request.json().catch(() => null)) as {
      catalogId?: unknown;
    } | null;

    if (
      body &&
      typeof body.catalogId === 'string' &&
      /^\d{5,30}$/.test(body.catalogId.trim())
    ) {
      await supabase
        .from('whatsapp_config')
        .update({ meta_catalog_id: body.catalogId.trim() })
        .eq('account_id', accountId);
    }

    const { data, error } = await supabase
      .from('menu_items')
      .select('*')
      .eq('account_id', accountId)
      .order('category', { ascending: true })
      .order('name', { ascending: true });

    if (error) {
      return NextResponse.json(
        { error: `Falha ao consultar cardápio: ${error.message}` },
        { status: 500 }
      );
    }

    const allRows = (data ?? []) as RawMenuItemRecord[];
    const activeRows = allRows.filter((r) => !r.archived_at);
    const archivedRows = allRows.filter((r) => Boolean(r.archived_at));

    const upsertResult = await syncMenuItemsToMetaCatalog({
      supabase,
      accountId,
      items: activeRows,
      operation: 'UPSERT',
    });

    if (archivedRows.length > 0 && upsertResult.synced) {
      await syncMenuItemsToMetaCatalog({
        supabase,
        accountId,
        items: archivedRows,
        operation: 'DELETE',
      });
    }

    return NextResponse.json(upsertResult, {
      status: upsertResult.status === 'error' ? 502 : 200,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
