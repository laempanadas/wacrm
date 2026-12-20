// ============================================================
// /api/menu/[id] — update or delete/archive a menu item + Meta Catalog sync
// ============================================================

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import {
  DEFAULT_EMPANADA_IMAGE,
  type DynamicMenuItem,
} from '@/lib/cardapio/menu';
import {
  parseAliasesInput,
  type RawMenuItemRecord,
} from '@/lib/cardapio/unified-catalog';
import { syncMenuItemsToMetaCatalog } from '@/lib/cardapio/meta-catalog-sync';
import {
  isMetaCartOpen,
  loadMenuStoreSettings,
} from '@/lib/cardapio/store-settings';

function getOptionalServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function isMissingExtendedColumnError(message?: string | null): boolean {
  if (!message) return false;
  return /sku|aliases|combo_flavors_count|sort_order|archived_at|meta_sync/i.test(
    message
  );
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as {
      is_available?: unknown;
      name?: unknown;
      price?: unknown;
      category?: unknown;
      description?: unknown;
      image_url?: unknown;
      sku?: unknown;
      aliases?: unknown;
      combo_flavors_count?: unknown;
      sort_order?: unknown;
    } | null;

    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Corpo da requisição inválido.' },
        { status: 400 }
      );
    }

    const updates: Partial<DynamicMenuItem> = {};

    if (body.is_available !== undefined) {
      updates.is_available = Boolean(body.is_available);
    }

    if (typeof body.name === 'string') {
      const trimmed = body.name.trim();
      if (!trimmed) {
        return NextResponse.json(
          { error: 'Nome não pode ser vazio.' },
          { status: 400 }
        );
      }
      updates.name = trimmed;
    }

    if (body.price !== undefined) {
      const priceNum =
        typeof body.price === 'number'
          ? body.price
          : typeof body.price === 'string'
            ? parseFloat(body.price.replace(',', '.'))
            : NaN;
      if (isNaN(priceNum) || priceNum < 0) {
        return NextResponse.json({ error: 'Preço inválido.' }, { status: 400 });
      }
      updates.price = priceNum;
    }

    if (typeof body.category === 'string') {
      const cat = body.category.trim();
      if (!cat) {
        return NextResponse.json(
          { error: 'Categoria não pode ser vazia.' },
          { status: 400 }
        );
      }
      updates.category = cat;
    }

    if (body.description !== undefined) {
      updates.description =
        typeof body.description === 'string'
          ? body.description.trim() || null
          : null;
    }

    if (body.image_url !== undefined) {
      updates.image_url =
        typeof body.image_url === 'string'
          ? body.image_url.trim() || DEFAULT_EMPANADA_IMAGE
          : DEFAULT_EMPANADA_IMAGE;
    }

    if (typeof body.sku === 'string' && body.sku.trim()) {
      updates.sku = body.sku.trim();
    }

    if (body.aliases !== undefined) {
      updates.aliases = parseAliasesInput(body.aliases);
    }

    if (body.combo_flavors_count !== undefined) {
      const count = Number(body.combo_flavors_count);
      if (!Number.isInteger(count) || count < 0 || count > 30) {
        return NextResponse.json(
          { error: 'Quantidade de sabores do combo deve ser entre 0 e 30.' },
          { status: 400 }
        );
      }
      updates.combo_flavors_count = count;
    }

    if (body.sort_order !== undefined) {
      const sortNum = Number(body.sort_order);
      if (Number.isFinite(sortNum)) {
        updates.sort_order = Math.trunc(sortNum);
      }
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json(
        { error: 'Nenhum campo para atualizar informado.' },
        { status: 400 }
      );
    }

    let updatedItem: DynamicMenuItem | null = null;
    let resolvedAccountId: string | null = null;

    try {
      const { supabase, accountId } = await getCurrentAccount();
      resolvedAccountId = accountId;

      let { data: updated, error } = await supabase
        .from('menu_items')
        .update(updates)
        .eq('id', id)
        .eq('account_id', accountId)
        .select('*')
        .single();

      if (error && isMissingExtendedColumnError(error.message)) {
        const legacyUpdates: Record<string, unknown> = { ...updates };
        delete legacyUpdates.sku;
        delete legacyUpdates.aliases;
        delete legacyUpdates.combo_flavors_count;
        delete legacyUpdates.sort_order;
        if (Object.keys(legacyUpdates).length > 0) {
          const retry = await supabase
            .from('menu_items')
            .update(legacyUpdates)
            .eq('id', id)
            .eq('account_id', accountId)
            .select('*')
            .single();
          updated = retry.data;
          error = retry.error;
        }
      }

      if (!error && updated) {
        updatedItem = {
          ...updated,
          price: Number(updated.price),
          is_available: Boolean(updated.is_available),
          image_url: updated.image_url || DEFAULT_EMPANADA_IMAGE,
        };
      }
    } catch (dbErr) {
      console.warn('[PATCH /api/menu/[id]] DB update fallback:', dbErr);
    }

    if (!updatedItem) {
      updatedItem = {
        id,
        ...updates,
        price: updates.price !== undefined ? Number(updates.price) : 8.5,
        is_available:
          updates.is_available !== undefined
            ? Boolean(updates.is_available)
            : true,
        image_url: updates.image_url || DEFAULT_EMPANADA_IMAGE,
        category: updates.category || 'Empanadas Salgadas',
        name: updates.name || 'Item Atualizado',
      };
    } else if (resolvedAccountId) {
      const adminDb = getOptionalServiceClient();
      if (adminDb) {
        const storeSettings = await loadMenuStoreSettings(
          adminDb,
          resolvedAccountId
        );
        const syncRes = await syncMenuItemsToMetaCatalog({
          supabase: adminDb,
          accountId: resolvedAccountId,
          forceOutOfStock: !isMetaCartOpen(storeSettings),
          items: [updatedItem as RawMenuItemRecord],
          operation: 'UPSERT',
        });
        updatedItem.meta_sync_status = syncRes.status;
        updatedItem.meta_last_error = syncRes.error ?? null;
      }
    }

    return NextResponse.json({ item: updatedItem });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    try {
      const { supabase, accountId } = await getCurrentAccount();
      const adminDb = getOptionalServiceClient();

      let existingRow: RawMenuItemRecord | null = null;
      let hasHistoricalOrders = false;

      if (adminDb) {
        const { data } = await adminDb
          .from('menu_items')
          .select('*')
          .eq('id', id)
          .eq('account_id', accountId)
          .maybeSingle();
        existingRow = (data as RawMenuItemRecord | null) ?? null;

        if (existingRow) {
          const { count } = await adminDb
            .from('orders')
            .select('id', { count: 'exact', head: true })
            .eq('account_id', accountId)
            .ilike('items_summary', `%${existingRow.name}%`);
          hasHistoricalOrders = (count ?? 0) > 0;
        }
      }

      if (adminDb && existingRow && hasHistoricalOrders) {
        const archiveRes = await adminDb
          .from('menu_items')
          .update({
            archived_at: new Date().toISOString(),
            is_available: false,
          })
          .eq('id', id)
          .eq('account_id', accountId);

        if (archiveRes.error) {
          await supabase
            .from('menu_items')
            .delete()
            .eq('id', id)
            .eq('account_id', accountId);
        }
      } else {
        await supabase
          .from('menu_items')
          .delete()
          .eq('id', id)
          .eq('account_id', accountId);
      }

      if (adminDb && existingRow) {
        await syncMenuItemsToMetaCatalog({
          supabase: adminDb,
          accountId,
          items: [existingRow],
          operation: 'DELETE',
        });
      }
    } catch (dbErr) {
      console.warn('[DELETE /api/menu/[id]] DB delete fallback:', dbErr);
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
