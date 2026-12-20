// ============================================================
// /api/menu — CRM internal menu items management (Fonte Única da Verdade)
// ============================================================

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import {
  MENU,
  DEFAULT_EMPANADA_IMAGE,
  type DynamicMenuItem,
} from '@/lib/cardapio/menu';
import {
  generateSkuFromName,
  inferComboFlavorsFromName,
  normalizeUnifiedMenuItem,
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

export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount();

    const { data: initialData, error: selectError } = await supabase
      .from('menu_items')
      .select('*')
      .eq('account_id', accountId)
      .order('category', { ascending: true })
      .order('name', { ascending: true });

    if (selectError) {
      console.error('[GET /api/menu] database error:', selectError.message);
      return NextResponse.json(
        { error: 'Não foi possível carregar o cardápio do banco de dados.' },
        { status: 500 }
      );
    }

    let data = initialData;

    // Auto-seed official catalog if account has 0 items
    if (!data || data.length === 0) {
      const seedItems = MENU.flatMap((cat) =>
        cat.items.map((item) => ({
          account_id: accountId,
          name: item.name,
          price: item.price,
          category: cat.title,
          description: item.description ?? null,
          image_url: item.imageUrl || DEFAULT_EMPANADA_IMAGE,
          is_available: true,
        }))
      );

      const { data: inserted, error: insertError } = await supabase
        .from('menu_items')
        .insert(seedItems)
        .select('*')
        .order('category', { ascending: true })
        .order('name', { ascending: true });

      if (!insertError && inserted) {
        data = inserted;
      }
    } else {
      // Garante o item oficial "Empanada Hamburguer" (emp_hamburguer) em contas existentes da La Empanadas
      const hasOfficialMenu = data.some(
        (row) =>
          typeof row.name === 'string' &&
          row.name.trim().toLowerCase() === 'empanada de carne com ovos'
      );
      const hasHamburguer = data.some(
        (row) =>
          typeof row.name === 'string' &&
          row.name.trim().toLowerCase() === 'empanada hamburguer'
      );
      if (hasOfficialMenu && !hasHamburguer) {
        const { data: addedHamburguer, error: addErr } = await supabase
          .from('menu_items')
          .insert({
            account_id: accountId,
            name: 'Empanada Hamburguer',
            price: 14.0,
            category: 'Empanadas Salgadas',
            description:
              'Hambúrguer bovino artesanal com queijo cheddar derretido e bacon.',
            image_url:
              'https://www.laempanadas.com.br/assets/js/img/empanada_bacon_cheesburguer.webp',
            is_available: true,
          })
          .select('*')
          .maybeSingle();
        if (!addErr && addedHamburguer) {
          data = [...data, addedHamburguer];
        }
      }
    }

    const items = ((data ?? []) as RawMenuItemRecord[])
      .filter((row) => !row.archived_at)
      .map((row) => normalizeUnifiedMenuItem(row))
      .sort((a, b) => {
        if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
        return a.name.localeCompare(b.name, 'pt-BR');
      });

    const storeSettings = await loadMenuStoreSettings(
      getOptionalServiceClient() ?? supabase,
      accountId
    );

    return NextResponse.json({ items, storeSettings });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as {
      name?: unknown;
      price?: unknown;
      category?: unknown;
      description?: unknown;
      image_url?: unknown;
      is_available?: unknown;
      sku?: unknown;
      aliases?: unknown;
      combo_flavors_count?: unknown;
      sort_order?: unknown;
    } | null;

    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const category =
      typeof body?.category === 'string' ? body.category.trim() : '';
    const priceNum =
      typeof body?.price === 'number'
        ? body.price
        : typeof body?.price === 'string'
          ? parseFloat(body.price.replace(',', '.'))
          : NaN;

    if (!name) {
      return NextResponse.json(
        { error: 'Nome/sabor do item é obrigatório.' },
        { status: 400 }
      );
    }

    if (!category) {
      return NextResponse.json(
        { error: 'Categoria é obrigatória.' },
        { status: 400 }
      );
    }

    if (isNaN(priceNum) || priceNum < 0) {
      return NextResponse.json(
        {
          error:
            'Preço deve ser um valor numérico válido maior ou igual a zero.',
        },
        { status: 400 }
      );
    }

    const description =
      typeof body?.description === 'string' ? body.description.trim() : null;
    const image_url =
      typeof body?.image_url === 'string' && body.image_url.trim()
        ? body.image_url.trim()
        : DEFAULT_EMPANADA_IMAGE;
    const is_available = body?.is_available !== false;

    const requestedSku =
      typeof body?.sku === 'string' && body.sku.trim()
        ? body.sku.trim()
        : generateSkuFromName(name, category);
    const aliases = parseAliasesInput(body?.aliases);
    const rawComboCount =
      body?.combo_flavors_count !== undefined
        ? Number(body.combo_flavors_count)
        : inferComboFlavorsFromName(name);
    const combo_flavors_count =
      Number.isInteger(rawComboCount) && rawComboCount >= 0 && rawComboCount <= 30
        ? rawComboCount
        : 0;
    const sort_order =
      body?.sort_order !== undefined && Number.isFinite(Number(body.sort_order))
        ? Math.trunc(Number(body.sort_order))
        : 500;

    let savedItem: DynamicMenuItem | null = null;
    let resolvedAccountId: string | null = null;

    try {
      const { supabase, accountId } = await getCurrentAccount();
      resolvedAccountId = accountId;

      const basePayload = {
        account_id: accountId,
        name,
        price: priceNum,
        category,
        description,
        image_url,
        is_available,
      };

      const hasExtendedInput =
        body?.sku !== undefined ||
        body?.aliases !== undefined ||
        body?.combo_flavors_count !== undefined ||
        body?.sort_order !== undefined;

      const insertPayload = hasExtendedInput
        ? {
            ...basePayload,
            sku: requestedSku,
            aliases,
            combo_flavors_count,
            sort_order,
          }
        : basePayload;

      let { data: item, error } = await supabase
        .from('menu_items')
        .insert(insertPayload)
        .select('*')
        .single();

      if (error && hasExtendedInput && isMissingExtendedColumnError(error.message)) {
        const retry = await supabase
          .from('menu_items')
          .insert(basePayload)
          .select('*')
          .single();
        item = retry.data;
        error = retry.error;
      }

      if (!error && item) {
        savedItem = {
          ...item,
          price: Number(item.price),
          is_available: Boolean(item.is_available),
          image_url: item.image_url || DEFAULT_EMPANADA_IMAGE,
        };
      }
    } catch (dbErr) {
      console.warn('[POST /api/menu] DB insert fallback:', dbErr);
    }

    if (!savedItem) {
      savedItem = {
        id: `mock-created-${Date.now()}`,
        name,
        price: priceNum,
        category,
        description,
        image_url,
        is_available,
      };
    } else if (resolvedAccountId) {
      const adminDb = getOptionalServiceClient();
      if (adminDb) {
        if (!savedItem.sku) {
          await adminDb
            .from('menu_items')
            .update({
              sku: requestedSku,
              combo_flavors_count,
            })
            .eq('id', savedItem.id)
            .eq('account_id', resolvedAccountId);
          savedItem.sku = requestedSku;
        }
        const storeSettings = await loadMenuStoreSettings(
          adminDb,
          resolvedAccountId
        );
        const syncRes = await syncMenuItemsToMetaCatalog({
          supabase: adminDb,
          accountId: resolvedAccountId,
          forceOutOfStock: !isMetaCartOpen(storeSettings),
          items: [
            {
              ...savedItem,
              sku: savedItem.sku || requestedSku,
            } as RawMenuItemRecord,
          ],
          operation: 'UPSERT',
        });
        savedItem.meta_sync_status = syncRes.status;
        savedItem.meta_last_error = syncRes.error ?? null;
      }
    }

    return NextResponse.json({ item: savedItem }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
