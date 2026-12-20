import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import {
  syncMenuItemsToMetaCatalog,
  syncMetaWhatsAppCommerceSettings,
} from '@/lib/cardapio/meta-catalog-sync';
import {
  isMetaCartOpen,
  loadMenuStoreSettings,
  upsertMenuStoreSettings,
} from '@/lib/cardapio/store-settings';
import {
  normalizeUnifiedMenuItem,
  type RawMenuItemRecord,
} from '@/lib/cardapio/unified-catalog';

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
 * POST /api/menu/bulk
 * Controle centralizado omnichannel a partir do CRM (`/cardapio`):
 * 1. `action: 'set_items_availability'` — pausa ou ativa todos os itens ou uma categoria inteira
 *    (atualiza banco + Site + Meta Catalog `items_batch` + Robô/IA).
 * 2. `action: 'update_store_settings'` — abre ou pausa a loja inteira (ou canais individuais:
 *    Site, Vitrine Meta, Carrinho Meta, Robô/IA WhatsApp) preservando o estoque individual
 *    dos itens que já estavam esgotados.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const db = getOptionalServiceClient() ?? supabase;

    const body = (await request.json().catch(() => null)) as {
      action?: unknown;
      is_available?: unknown;
      category?: unknown;
      is_store_open?: unknown;
      pause_reason?: unknown;
      site_enabled?: unknown;
      meta_catalog_visible?: unknown;
      meta_cart_enabled?: unknown;
      whatsapp_orders_enabled?: unknown;
      also_pause_all_items?: unknown;
      catalogId?: unknown;
    } | null;

    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Corpo da requisição inválido.' },
        { status: 400 }
      );
    }

    const catalogIdOverride =
      typeof body.catalogId === 'string' &&
      /^\d{5,30}$/.test(body.catalogId.trim())
        ? body.catalogId.trim()
        : null;

    if (body.action === 'set_items_availability') {
      if (typeof body.is_available !== 'boolean') {
        return NextResponse.json(
          { error: 'Informe is_available (true ou false).' },
          { status: 400 }
        );
      }

      const targetCategory =
        typeof body.category === 'string' && body.category.trim()
          ? body.category.trim()
          : null;

      let updateQuery = supabase
        .from('menu_items')
        .update({ is_available: body.is_available })
        .eq('account_id', accountId);

      if (targetCategory) {
        updateQuery = updateQuery.eq('category', targetCategory);
      }

      const { error: updateErr } = await updateQuery;
      if (updateErr) {
        return NextResponse.json(
          { error: `Falha ao atualizar itens: ${updateErr.message}` },
          { status: 500 }
        );
      }

      const [{ data: allData, error: fetchErr }, storeSettings] =
        await Promise.all([
          db
            .from('menu_items')
            .select('*')
            .eq('account_id', accountId)
            .order('category', { ascending: true })
            .order('name', { ascending: true }),
          loadMenuStoreSettings(db, accountId),
        ]);

      if (fetchErr) {
        return NextResponse.json(
          { error: `Falha ao recarregar cardápio: ${fetchErr.message}` },
          { status: 500 }
        );
      }

      const activeRows = ((allData ?? []) as RawMenuItemRecord[]).filter(
        (r) => !r.archived_at
      );
      const affectedRows = targetCategory
        ? activeRows.filter((r) => r.category === targetCategory)
        : activeRows;

      const metaSync = await syncMenuItemsToMetaCatalog({
        supabase: db,
        accountId,
        items: affectedRows,
        operation: 'UPSERT',
        catalogIdOverride,
        forceOutOfStock: !isMetaCartOpen(storeSettings),
      });

      const items = activeRows
        .map((row) => {
          const norm = normalizeUnifiedMenuItem(row);
          if (
            !targetCategory ||
            row.category === targetCategory
          ) {
            norm.meta_sync_status = metaSync.status;
            norm.meta_last_error = metaSync.error ?? null;
          }
          return norm;
        })
        .sort((a, b) => {
          if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
          return a.name.localeCompare(b.name, 'pt-BR');
        });

      return NextResponse.json({
        items,
        storeSettings,
        metaSync,
        updatedCount: affectedRows.length,
      });
    }

    if (body.action === 'update_store_settings') {
      const patch = {
        ...(typeof body.is_store_open === 'boolean'
          ? { is_store_open: body.is_store_open }
          : {}),
        ...(body.pause_reason !== undefined
          ? {
              pause_reason:
                typeof body.pause_reason === 'string'
                  ? body.pause_reason
                  : null,
            }
          : {}),
        ...(typeof body.site_enabled === 'boolean'
          ? { site_enabled: body.site_enabled }
          : {}),
        ...(typeof body.meta_catalog_visible === 'boolean'
          ? { meta_catalog_visible: body.meta_catalog_visible }
          : {}),
        ...(typeof body.meta_cart_enabled === 'boolean'
          ? { meta_cart_enabled: body.meta_cart_enabled }
          : {}),
        ...(typeof body.whatsapp_orders_enabled === 'boolean'
          ? { whatsapp_orders_enabled: body.whatsapp_orders_enabled }
          : {}),
      };

      const savedStore = await upsertMenuStoreSettings(db, accountId, patch);
      const nextSettings = savedStore.settings;

      // Caso a tabela menu_store_settings ainda não tenha sido criada no banco
      // OU o operador tenha pedido explicitamente `also_pause_all_items`,
      // podemos opcionalmente pausar todos os itens em `menu_items`.
      if (body.also_pause_all_items === true && body.is_store_open === false) {
        await supabase
          .from('menu_items')
          .update({ is_available: false })
          .eq('account_id', accountId);
      }

      const { data: allData } = await db
        .from('menu_items')
        .select('*')
        .eq('account_id', accountId)
        .order('category', { ascending: true })
        .order('name', { ascending: true });

      const activeRows = ((allData ?? []) as RawMenuItemRecord[]).filter(
        (r) => !r.archived_at
      );

      const effectiveCartEnabled = isMetaCartOpen(nextSettings);

      const [commerceSettings, metaSync] = await Promise.all([
        syncMetaWhatsAppCommerceSettings({
          supabase: db,
          accountId,
          isCatalogVisible: nextSettings.meta_catalog_visible,
          isCartEnabled: effectiveCartEnabled,
        }),
        syncMenuItemsToMetaCatalog({
          supabase: db,
          accountId,
          items: activeRows,
          operation: 'UPSERT',
          catalogIdOverride,
          forceOutOfStock: !effectiveCartEnabled,
        }),
      ]);

      const items = activeRows
        .map(normalizeUnifiedMenuItem)
        .sort((a, b) => {
          if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
          return a.name.localeCompare(b.name, 'pt-BR');
        });

      return NextResponse.json({
        storeSettings: nextSettings,
        persisted: savedStore.persisted,
        warning: savedStore.error ?? null,
        commerceSettings,
        metaSync,
        items,
      });
    }

    return NextResponse.json(
      { error: 'Ação inválida em /api/menu/bulk.' },
      { status: 400 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
