import type { SupabaseClient } from '@supabase/supabase-js';

export const DEFAULT_STORE_PAUSE_MESSAGE =
  'Pedidos pausados no momento. Voltamos em breve!';

export interface MenuStoreSettings {
  is_store_open: boolean;
  pause_reason: string | null;
  site_enabled: boolean;
  meta_catalog_visible: boolean;
  meta_cart_enabled: boolean;
  whatsapp_orders_enabled: boolean;
  paused_at: string | null;
  schema_ready: boolean;
}

export const DEFAULT_MENU_STORE_SETTINGS: Readonly<MenuStoreSettings> =
  Object.freeze({
    is_store_open: true,
    pause_reason: null,
    site_enabled: true,
    meta_catalog_visible: true,
    meta_cart_enabled: true,
    whatsapp_orders_enabled: true,
    paused_at: null,
    schema_ready: true,
  });

export function isSiteOrderingOpen(settings: MenuStoreSettings): boolean {
  return Boolean(settings.is_store_open && settings.site_enabled);
}

export function isMetaCartOpen(settings: MenuStoreSettings): boolean {
  return Boolean(settings.is_store_open && settings.meta_cart_enabled);
}

export function isWhatsAppOrderingOpen(settings: MenuStoreSettings): boolean {
  return Boolean(settings.is_store_open && settings.whatsapp_orders_enabled);
}

export function formatStorePausedCustomerNotice(
  settings: Pick<MenuStoreSettings, 'pause_reason'>
): string {
  const detail = settings.pause_reason?.trim() || DEFAULT_STORE_PAUSE_MESSAGE;
  return `⏸️ No momento estamos com os pedidos pausados. ${detail}`;
}

function isMissingStoreSettingsTableError(error: {
  code?: string | null;
  message?: string | null;
} | null): boolean {
  if (!error) return false;
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const msg = error.message || '';
  return /menu_store_settings|does not exist|schema cache/i.test(msg);
}

function normalizeStoreSettingsRow(
  row: Record<string, unknown> | null | undefined,
  schemaReady = true
): MenuStoreSettings {
  if (!row || typeof row !== 'object') {
    return { ...DEFAULT_MENU_STORE_SETTINGS, schema_ready: schemaReady };
  }
  const pauseReason =
    typeof row.pause_reason === 'string' && row.pause_reason.trim()
      ? row.pause_reason.trim()
      : null;
  const pausedAt =
    typeof row.paused_at === 'string' && row.paused_at.trim()
      ? row.paused_at
      : null;

  return {
    is_store_open: row.is_store_open !== false,
    pause_reason: pauseReason,
    site_enabled: row.site_enabled !== false,
    meta_catalog_visible: row.meta_catalog_visible !== false,
    meta_cart_enabled: row.meta_cart_enabled !== false,
    whatsapp_orders_enabled: row.whatsapp_orders_enabled !== false,
    paused_at: pausedAt,
    schema_ready: schemaReady,
  };
}

/**
 * Carrega as configurações globais de abertura/pausa da loja e canais.
 * Seguro contra mocks parciais de testes unitários e bancos onde a migration 053
 * ainda não foi executada.
 */
export async function loadMenuStoreSettings(
  supabase: SupabaseClient | null | undefined,
  accountId: string
): Promise<MenuStoreSettings> {
  if (!supabase || typeof supabase.from !== 'function' || !accountId) {
    return { ...DEFAULT_MENU_STORE_SETTINGS };
  }

  try {
    const tableQuery = supabase.from('menu_store_settings');
    if (!tableQuery || typeof tableQuery.select !== 'function') {
      return { ...DEFAULT_MENU_STORE_SETTINGS };
    }
    const eqQuery = tableQuery.select('*');
    if (!eqQuery || typeof eqQuery.eq !== 'function') {
      return { ...DEFAULT_MENU_STORE_SETTINGS };
    }
    const singleQuery = eqQuery.eq('account_id', accountId);
    if (!singleQuery || typeof singleQuery.maybeSingle !== 'function') {
      return { ...DEFAULT_MENU_STORE_SETTINGS };
    }

    const { data, error } = await singleQuery.maybeSingle();
    if (error) {
      if (isMissingStoreSettingsTableError(error)) {
        return { ...DEFAULT_MENU_STORE_SETTINGS, schema_ready: false };
      }
      return { ...DEFAULT_MENU_STORE_SETTINGS };
    }
    return normalizeStoreSettingsRow(
      (data as Record<string, unknown> | null) ?? null,
      true
    );
  } catch {
    return { ...DEFAULT_MENU_STORE_SETTINGS };
  }
}

export interface UpdateMenuStoreSettingsPatch {
  is_store_open?: boolean;
  pause_reason?: string | null;
  site_enabled?: boolean;
  meta_catalog_visible?: boolean;
  meta_cart_enabled?: boolean;
  whatsapp_orders_enabled?: boolean;
}

export async function upsertMenuStoreSettings(
  supabase: SupabaseClient,
  accountId: string,
  patch: UpdateMenuStoreSettingsPatch
): Promise<{
  settings: MenuStoreSettings;
  persisted: boolean;
  error?: string;
}> {
  const current = await loadMenuStoreSettings(supabase, accountId);

  const nextIsStoreOpen =
    patch.is_store_open !== undefined
      ? Boolean(patch.is_store_open)
      : current.is_store_open;

  const nextPauseReason =
    patch.pause_reason !== undefined
      ? typeof patch.pause_reason === 'string' && patch.pause_reason.trim()
        ? patch.pause_reason.trim()
        : null
      : current.pause_reason;

  const nextSiteEnabled =
    patch.site_enabled !== undefined
      ? Boolean(patch.site_enabled)
      : current.site_enabled;

  const nextMetaCatalogVisible =
    patch.meta_catalog_visible !== undefined
      ? Boolean(patch.meta_catalog_visible)
      : current.meta_catalog_visible;

  const nextMetaCartEnabled =
    patch.meta_cart_enabled !== undefined
      ? Boolean(patch.meta_cart_enabled)
      : current.meta_cart_enabled;

  const nextWhatsAppOrdersEnabled =
    patch.whatsapp_orders_enabled !== undefined
      ? Boolean(patch.whatsapp_orders_enabled)
      : current.whatsapp_orders_enabled;

  const nextPausedAt = !nextIsStoreOpen
    ? current.paused_at || new Date().toISOString()
    : null;

  const desired: MenuStoreSettings = {
    is_store_open: nextIsStoreOpen,
    pause_reason: nextPauseReason,
    site_enabled: nextSiteEnabled,
    meta_catalog_visible: nextMetaCatalogVisible,
    meta_cart_enabled: nextMetaCartEnabled,
    whatsapp_orders_enabled: nextWhatsAppOrdersEnabled,
    paused_at: nextPausedAt,
    schema_ready: current.schema_ready,
  };

  try {
    const payload = {
      account_id: accountId,
      is_store_open: desired.is_store_open,
      pause_reason: desired.pause_reason,
      site_enabled: desired.site_enabled,
      meta_catalog_visible: desired.meta_catalog_visible,
      meta_cart_enabled: desired.meta_cart_enabled,
      whatsapp_orders_enabled: desired.whatsapp_orders_enabled,
      paused_at: desired.paused_at,
    };

    const { data, error } = await supabase
      .from('menu_store_settings')
      .upsert(payload, { onConflict: 'account_id' })
      .select('*')
      .single();

    if (error) {
      if (isMissingStoreSettingsTableError(error)) {
        return {
          settings: { ...desired, schema_ready: false },
          persisted: false,
          error:
            'A tabela menu_store_settings ainda não existe no Supabase. Execute docs/deploy-052-053-cardapio.sql no SQL Editor.',
        };
      }
      return {
        settings: desired,
        persisted: false,
        error: error.message,
      };
    }

    return {
      settings: normalizeStoreSettingsRow(
        (data as Record<string, unknown> | null) ?? payload,
        true
      ),
      persisted: true,
    };
  } catch (err) {
    return {
      settings: desired,
      persisted: false,
      error:
        err instanceof Error
          ? err.message
          : 'Erro ao salvar status da loja no banco.',
    };
  }
}
