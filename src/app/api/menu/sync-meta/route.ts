import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import {
  discoverMetaCatalogForAccount,
  getMetaWhatsAppCommerceSettings,
  syncMenuItemsToMetaCatalog,
  syncMetaWhatsAppCommerceSettings,
} from '@/lib/cardapio/meta-catalog-sync';
import {
  isMetaCartOpen,
  loadMenuStoreSettings,
} from '@/lib/cardapio/store-settings';
import type { RawMenuItemRecord } from '@/lib/cardapio/unified-catalog';

export const dynamic = 'force-dynamic';

function getOptionalServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * GET /api/menu/sync-meta
 * Retorna o status atual do catálogo Meta vinculado à WABA da conta,
 * o estado da vitrine/carrinho (`whatsapp_commerce_settings`) e o status da loja.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const db = getOptionalServiceClient() ?? supabase;
    const [discovery, commerceSettings, storeSettings] = await Promise.all([
      discoverMetaCatalogForAccount(db, accountId, {
        persistIfFound: true,
      }),
      getMetaWhatsAppCommerceSettings(db, accountId),
      loadMenuStoreSettings(db, accountId),
    ]);
    return NextResponse.json({
      accountId,
      ...discovery,
      commerceSettings,
      storeSettings,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/menu/sync-meta
 * Opcionalmente salva um `catalogId` informado manualmente, sincroniza
 * todos os produtos ativos de `menu_items` em lote (`items_batch`) com a Meta
 * e alinha a vitrine/carrinho (`whatsapp_commerce_settings`) com o status da loja.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const db = getOptionalServiceClient() ?? supabase;
    const body = (await request.json().catch(() => null)) as {
      catalogId?: unknown;
    } | null;

    const catalogIdOverride =
      body &&
      typeof body.catalogId === 'string' &&
      /^\d{5,30}$/.test(body.catalogId.trim())
        ? body.catalogId.trim()
        : null;

    const [{ data, error }, storeSettings] = await Promise.all([
      db
        .from('menu_items')
        .select('*')
        .eq('account_id', accountId)
        .order('category', { ascending: true })
        .order('name', { ascending: true }),
      loadMenuStoreSettings(db, accountId),
    ]);

    if (error) {
      return NextResponse.json(
        { error: `Falha ao consultar cardápio: ${error.message}` },
        { status: 500 }
      );
    }

    const allRows = (data ?? []) as RawMenuItemRecord[];
    const activeRows = allRows.filter((r) => !r.archived_at);
    const archivedRows = allRows.filter((r) => Boolean(r.archived_at));

    const effectiveCartEnabled = isMetaCartOpen(storeSettings);

    const [upsertResult, commerceResult] = await Promise.all([
      syncMenuItemsToMetaCatalog({
        supabase: db,
        accountId,
        items: activeRows,
        operation: 'UPSERT',
        catalogIdOverride,
        forceOutOfStock: !effectiveCartEnabled,
      }),
      syncMetaWhatsAppCommerceSettings({
        supabase: db,
        accountId,
        isCatalogVisible: storeSettings.meta_catalog_visible,
        isCartEnabled: effectiveCartEnabled,
      }),
    ]);

    if (archivedRows.length > 0 && upsertResult.synced) {
      await syncMenuItemsToMetaCatalog({
        supabase: db,
        accountId,
        items: archivedRows,
        operation: 'DELETE',
        catalogIdOverride: upsertResult.catalogId,
      });
    }

    return NextResponse.json(
      {
        ...upsertResult,
        commerceSettings: commerceResult,
        storeSettings,
      },
      {
        status: upsertResult.status === 'error' ? 502 : 200,
      }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
