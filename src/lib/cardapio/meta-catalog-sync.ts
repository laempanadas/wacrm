/**
 * Sincronização em tempo real com o Catálogo Nativo da Meta (WhatsApp Shopping)
 * via Graph API `/{catalog_id}/items_batch` e controle de vitrine/carrinho
 * via `/{phone_number_id}/whatsapp_commerce_settings`.
 *
 * Regras de segurança (delivery-core.md):
 * - Usa exclusivamente o `whatsapp_config` da própria conta (`account_id`),
 *   descriptografando `access_token` com `decrypt()` — nunca aceita token
 *   de outra conta nem fallback global.
 * - Nunca loga tokens ou URLs autenticadas.
 * - Caso a conta ainda não tenha `meta_catalog_id` salvo, tenta descobrir
 *   automaticamente via `GET /{waba_id}/product_catalogs` e persiste na conta.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt } from '@/lib/whatsapp/encryption';
import {
  DEFAULT_PRODUCT_PLACEHOLDER_IMAGE,
  SITE_BASE_URL,
  normalizeUnifiedMenuItem,
  type NormalizedUnifiedMenuItem,
  type RawMenuItemRecord,
} from './unified-catalog';

const META_GRAPH_VERSION = 'v21.0';
const META_GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
const META_ITEMS_BATCH_MAX_SIZE = 250;

export interface MetaCatalogDiscoveryResult {
  catalogId: string | null;
  catalogName?: string;
  catalogs: Array<{ id: string; name?: string }>;
  reason?:
    | 'ok'
    | 'no_whatsapp_config'
    | 'missing_waba_id'
    | 'token_decrypt_error'
    | 'no_catalog_attached'
    | 'meta_permission_or_api_error';
  error?: string;
}

export interface MetaBatchSyncResult {
  synced: boolean;
  status: 'synced' | 'skipped' | 'error';
  catalogId: string | null;
  handles?: string[];
  itemCount: number;
  error?: string;
}

export interface MetaWhatsAppCommerceSettingsResult {
  available: boolean;
  updated?: boolean;
  isCatalogVisible: boolean | null;
  isCartEnabled: boolean | null;
  error?: string;
}

interface AccountWhatsAppCatalogCredentials {
  accessToken: string;
  wabaId: string | null;
  phoneNumberId: string | null;
  metaCatalogId: string | null;
}

async function loadAccountCatalogCredentials(
  supabase: SupabaseClient,
  accountId: string
): Promise<
  | { ok: true; creds: AccountWhatsAppCatalogCredentials }
  | {
      ok: false;
      reason: 'no_whatsapp_config' | 'token_decrypt_error';
      error: string;
    }
> {
  let row: {
    access_token?: string | null;
    waba_id?: string | null;
    phone_number_id?: string | null;
    meta_catalog_id?: string | null;
  } | null = null;

  const primary = await supabase
    .from('whatsapp_config')
    .select('access_token, waba_id, phone_number_id, meta_catalog_id')
    .eq('account_id', accountId)
    .maybeSingle();

  if (primary.error && /meta_catalog_id/i.test(primary.error.message || '')) {
    const fallback = await supabase
      .from('whatsapp_config')
      .select('access_token, waba_id, phone_number_id')
      .eq('account_id', accountId)
      .maybeSingle();
    row = fallback.data;
  } else {
    row = primary.data;
  }

  if (!row?.access_token) {
    return {
      ok: false,
      reason: 'no_whatsapp_config',
      error: 'Configuração do WhatsApp não conectada nesta conta.',
    };
  }

  try {
    const accessToken = decrypt(row.access_token);
    return {
      ok: true,
      creds: {
        accessToken,
        wabaId: row.waba_id?.trim() || null,
        phoneNumberId: row.phone_number_id?.trim() || null,
        metaCatalogId: row.meta_catalog_id?.trim() || null,
      },
    };
  } catch {
    return {
      ok: false,
      reason: 'token_decrypt_error',
      error: 'Não foi possível descriptografar o token da conta WhatsApp.',
    };
  }
}

export async function persistMetaCatalogIdBestEffort(
  supabase: SupabaseClient,
  accountId: string,
  catalogId: string
): Promise<void> {
  if (!/^\d{5,30}$/.test(catalogId.trim())) return;
  try {
    await supabase
      .from('whatsapp_config')
      .update({ meta_catalog_id: catalogId.trim() })
      .eq('account_id', accountId);
  } catch {
    // Coluna meta_catalog_id pode ainda não existir antes da migration 052.
  }
}

export async function discoverMetaCatalogForAccount(
  supabase: SupabaseClient,
  accountId: string,
  options?: { persistIfFound?: boolean }
): Promise<MetaCatalogDiscoveryResult> {
  const loaded = await loadAccountCatalogCredentials(supabase, accountId);
  if (!loaded.ok) {
    return {
      catalogId: null,
      catalogs: [],
      reason: loaded.reason,
      error: loaded.error,
    };
  }

  const { accessToken, wabaId, metaCatalogId } = loaded.creds;
  if (!wabaId) {
    return {
      catalogId: metaCatalogId,
      catalogs: metaCatalogId ? [{ id: metaCatalogId }] : [],
      reason: metaCatalogId ? 'ok' : 'missing_waba_id',
      error: metaCatalogId
        ? undefined
        : 'WABA ID não preenchido nas configurações do WhatsApp.',
    };
  }

  try {
    const response = await fetch(
      `${META_GRAPH_BASE}/${encodeURIComponent(wabaId)}/product_catalogs?fields=id,name`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    const payload = (await response.json().catch(() => ({}))) as {
      data?: Array<{ id?: string; name?: string }>;
      error?: { message?: string };
    };

    if (!response.ok) {
      return {
        catalogId: metaCatalogId,
        catalogs: metaCatalogId ? [{ id: metaCatalogId }] : [],
        reason: 'meta_permission_or_api_error',
        error:
          payload.error?.message ||
          `Meta Graph API retornou status ${response.status} ao consultar catálogos da WABA.`,
      };
    }

    const catalogs = (payload.data ?? [])
      .filter((c): c is { id: string; name?: string } => Boolean(c?.id))
      .map((c) => ({ id: c.id, name: c.name }));

    const resolvedId = metaCatalogId || catalogs[0]?.id || null;
    if (!resolvedId) {
      return {
        catalogId: null,
        catalogs: [],
        reason: 'no_catalog_attached',
        error:
          'Nenhum catálogo de produtos vinculado a esta WABA no Gerenciador de Negócios da Meta.',
      };
    }

    if (options?.persistIfFound !== false && resolvedId !== metaCatalogId) {
      await persistMetaCatalogIdBestEffort(supabase, accountId, resolvedId);
    }

    const matched = catalogs.find((c) => c.id === resolvedId);
    return {
      catalogId: resolvedId,
      catalogName: matched?.name,
      catalogs,
      reason: 'ok',
    };
  } catch (err) {
    return {
      catalogId: metaCatalogId,
      catalogs: metaCatalogId ? [{ id: metaCatalogId }] : [],
      reason: 'meta_permission_or_api_error',
      error:
        err instanceof Error
          ? err.message
          : 'Falha de rede ao consultar catálogo na Meta.',
    };
  }
}

export async function getMetaWhatsAppCommerceSettings(
  supabase: SupabaseClient,
  accountId: string
): Promise<MetaWhatsAppCommerceSettingsResult> {
  const loaded = await loadAccountCatalogCredentials(supabase, accountId);
  if (!loaded.ok) {
    return {
      available: false,
      isCatalogVisible: null,
      isCartEnabled: null,
      error: loaded.error,
    };
  }
  const { accessToken, phoneNumberId } = loaded.creds;
  if (!phoneNumberId) {
    return {
      available: false,
      isCatalogVisible: null,
      isCartEnabled: null,
      error: 'Phone Number ID não configurado na conta WhatsApp.',
    };
  }

  try {
    const response = await fetch(
      `${META_GRAPH_BASE}/${encodeURIComponent(phoneNumberId)}/whatsapp_commerce_settings`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    const payload = (await response.json().catch(() => ({}))) as {
      data?: Array<{
        is_catalog_visible?: boolean;
        is_cart_enabled?: boolean;
      }>;
      is_catalog_visible?: boolean;
      is_cart_enabled?: boolean;
      error?: { message?: string };
    };

    if (!response.ok || payload.error) {
      return {
        available: false,
        isCatalogVisible: null,
        isCartEnabled: null,
        error:
          payload.error?.message ||
          `Meta Graph API retornou status ${response.status} ao consultar whatsapp_commerce_settings.`,
      };
    }

    const first = payload.data?.[0];
    const isCatalogVisible =
      typeof first?.is_catalog_visible === 'boolean'
        ? first.is_catalog_visible
        : typeof payload.is_catalog_visible === 'boolean'
          ? payload.is_catalog_visible
          : null;
    const isCartEnabled =
      typeof first?.is_cart_enabled === 'boolean'
        ? first.is_cart_enabled
        : typeof payload.is_cart_enabled === 'boolean'
          ? payload.is_cart_enabled
          : null;

    return {
      available: true,
      isCatalogVisible,
      isCartEnabled,
    };
  } catch (err) {
    return {
      available: false,
      isCatalogVisible: null,
      isCartEnabled: null,
      error:
        err instanceof Error
          ? err.message
          : 'Erro de rede ao consultar whatsapp_commerce_settings na Meta.',
    };
  }
}

export async function syncMetaWhatsAppCommerceSettings(args: {
  supabase: SupabaseClient;
  accountId: string;
  isCatalogVisible: boolean;
  isCartEnabled: boolean;
}): Promise<MetaWhatsAppCommerceSettingsResult> {
  const { supabase, accountId, isCatalogVisible, isCartEnabled } = args;
  const loaded = await loadAccountCatalogCredentials(supabase, accountId);
  if (!loaded.ok) {
    return {
      available: false,
      updated: false,
      isCatalogVisible: null,
      isCartEnabled: null,
      error: loaded.error,
    };
  }
  const { accessToken, phoneNumberId } = loaded.creds;
  if (!phoneNumberId) {
    return {
      available: false,
      updated: false,
      isCatalogVisible: null,
      isCartEnabled: null,
      error: 'Phone Number ID não configurado na conta WhatsApp.',
    };
  }

  try {
    const response = await fetch(
      `${META_GRAPH_BASE}/${encodeURIComponent(phoneNumberId)}/whatsapp_commerce_settings`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          is_catalog_visible: Boolean(isCatalogVisible),
          is_cart_enabled: Boolean(isCartEnabled),
        }),
      }
    );
    const payload = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      error?: { message?: string };
    };

    if (!response.ok || payload.error || payload.success === false) {
      return {
        available: false,
        updated: false,
        isCatalogVisible,
        isCartEnabled,
        error:
          payload.error?.message ||
          `Meta Graph API retornou status ${response.status} ao atualizar whatsapp_commerce_settings.`,
      };
    }

    return {
      available: true,
      updated: true,
      isCatalogVisible,
      isCartEnabled,
    };
  } catch (err) {
    return {
      available: false,
      updated: false,
      isCatalogVisible,
      isCartEnabled,
      error:
        err instanceof Error
          ? err.message
          : 'Erro de rede ao atualizar whatsapp_commerce_settings na Meta.',
    };
  }
}

export function buildMetaItemsBatchRequests(
  items: NormalizedUnifiedMenuItem[],
  operation: 'UPSERT' | 'DELETE',
  siteBaseUrl: string = SITE_BASE_URL,
  options?: { forceOutOfStock?: boolean }
): Array<Record<string, unknown>> {
  const cleanSiteUrl = siteBaseUrl.replace(/\/+$/, '');
  const forceOutOfStock = Boolean(options?.forceOutOfStock);

  if (operation === 'DELETE') {
    return items.map((item) => ({
      method: 'DELETE',
      data: {
        id: item.sku,
      },
    }));
  }

  return items
    .filter((item) => item.price > 0)
    .map((item) => {
      const imageLink = /^https?:\/\//i.test(item.image_url)
        ? item.image_url
        : DEFAULT_PRODUCT_PLACEHOLDER_IMAGE;
      const effectiveAvailable = forceOutOfStock ? false : item.is_available;

      return {
        method: 'UPDATE',
        data: {
          id: item.sku,
          title: item.name,
          description: item.description || item.name,
          availability: effectiveAvailable ? 'in stock' : 'out of stock',
          condition: 'new',
          price: `${item.price.toFixed(2)} BRL`,
          link: `${cleanSiteUrl}/#cardapio`,
          image_link: imageLink,
          brand: 'La Empanadas',
        },
      };
    });
}

async function persistItemSyncOutcome(
  supabase: SupabaseClient,
  accountId: string,
  itemIds: string[],
  outcome: {
    status: 'synced' | 'error' | 'skipped';
    error?: string | null;
  }
): Promise<void> {
  if (itemIds.length === 0) return;
  try {
    await supabase
      .from('menu_items')
      .update({
        meta_sync_status: outcome.status,
        meta_synced_at:
          outcome.status === 'synced' ? new Date().toISOString() : null,
        meta_last_error: outcome.error ?? null,
      })
      .eq('account_id', accountId)
      .in('id', itemIds);
  } catch {
    // Colunas de status podem ainda não existir antes da migration 052.
  }
}

export async function syncMenuItemsToMetaCatalog(args: {
  supabase: SupabaseClient;
  accountId: string;
  items: RawMenuItemRecord[];
  operation?: 'UPSERT' | 'DELETE';
  catalogIdOverride?: string | null;
  forceOutOfStock?: boolean;
}): Promise<MetaBatchSyncResult> {
  const {
    supabase,
    accountId,
    items,
    operation = 'UPSERT',
    catalogIdOverride,
    forceOutOfStock = false,
  } = args;
  const normalized = items.map(normalizeUnifiedMenuItem);
  const itemIds = normalized.map((i) => i.id).filter(Boolean);

  if (normalized.length === 0) {
    return {
      synced: false,
      status: 'skipped',
      catalogId: null,
      itemCount: 0,
    };
  }

  const loaded = await loadAccountCatalogCredentials(supabase, accountId);
  if (!loaded.ok) {
    return {
      synced: false,
      status: 'skipped',
      catalogId: null,
      itemCount: 0,
      error: loaded.error,
    };
  }

  const overrideClean =
    typeof catalogIdOverride === 'string' &&
    /^\d{5,30}$/.test(catalogIdOverride.trim())
      ? catalogIdOverride.trim()
      : null;

  if (overrideClean) {
    await persistMetaCatalogIdBestEffort(supabase, accountId, overrideClean);
  }

  let catalogId = overrideClean || loaded.creds.metaCatalogId;
  if (!catalogId) {
    const discovered = await discoverMetaCatalogForAccount(
      supabase,
      accountId,
      { persistIfFound: true }
    );
    catalogId = discovered.catalogId;
    if (!catalogId) {
      await persistItemSyncOutcome(supabase, accountId, itemIds, {
        status: 'skipped',
        error: discovered.error ?? 'Catálogo Meta não configurado.',
      });
      return {
        synced: false,
        status: 'skipped',
        catalogId: null,
        itemCount: 0,
        error: discovered.error,
      };
    }
  }

  const requests = buildMetaItemsBatchRequests(
    normalized,
    operation,
    SITE_BASE_URL,
    { forceOutOfStock }
  );
  if (requests.length === 0) {
    return {
      synced: false,
      status: 'skipped',
      catalogId,
      itemCount: 0,
    };
  }

  try {
    const allHandles: string[] = [];
    for (
      let offset = 0;
      offset < requests.length;
      offset += META_ITEMS_BATCH_MAX_SIZE
    ) {
      const batchSlice = requests.slice(
        offset,
        offset + META_ITEMS_BATCH_MAX_SIZE
      );
      const response = await fetch(
        `${META_GRAPH_BASE}/${encodeURIComponent(catalogId)}/items_batch`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${loaded.creds.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            allow_upsert: true,
            item_type: 'PRODUCT_ITEM',
            requests: batchSlice,
          }),
        }
      );

      const payload = (await response.json().catch(() => ({}))) as {
        handles?: string[];
        validation_status?: Array<{
          retailer_id?: string;
          errors?: Array<{ message?: string }>;
        }>;
        error?: { message?: string };
      };

      const validationErrors = (payload.validation_status ?? [])
        .flatMap((entry) =>
          (entry.errors ?? []).map((e) =>
            entry.retailer_id ? `${entry.retailer_id}: ${e.message}` : e.message
          )
        )
        .filter((msg): msg is string => Boolean(msg));

      if (!response.ok || payload.error || validationErrors.length > 0) {
        const errMsg =
          payload.error?.message ||
          validationErrors.join('; ') ||
          `Meta Graph API retornou status ${response.status} no items_batch.`;

        if (operation === 'UPSERT') {
          await persistItemSyncOutcome(supabase, accountId, itemIds, {
            status: 'error',
            error: errMsg,
          });
        }
        return {
          synced: false,
          status: 'error',
          catalogId,
          itemCount: requests.length,
          error: errMsg,
        };
      }

      if (Array.isArray(payload.handles)) {
        allHandles.push(...payload.handles);
      }
    }

    if (operation === 'UPSERT') {
      await persistItemSyncOutcome(supabase, accountId, itemIds, {
        status: 'synced',
        error: null,
      });
    }

    return {
      synced: true,
      status: 'synced',
      catalogId,
      handles: allHandles,
      itemCount: requests.length,
    };
  } catch (err) {
    const errMsg =
      err instanceof Error
        ? err.message
        : 'Erro de rede ao sincronizar com o catálogo da Meta.';
    if (operation === 'UPSERT') {
      await persistItemSyncOutcome(supabase, accountId, itemIds, {
        status: 'error',
        error: errMsg,
      });
    }
    return {
      synced: false,
      status: 'error',
      catalogId,
      itemCount: requests.length,
      error: errMsg,
    };
  }
}
