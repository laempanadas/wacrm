/**
 * Carregador público somente-leitura do cardápio unificado (usado por
 * `/api/public/cardapio` e `/api/public/meta-catalog.csv`).
 *
 * Segurança:
 * - Jamais expõe tokens, dados de clientes, pedidos ou campos internos.
 * - Resolve a conta de forma determinística:
 *   1. `?account_id=<uuid>` explícito (quando válido)
 *   2. `process.env.PUBLIC_CATALOG_ACCOUNT_ID` (quando configurado)
 *   3. Conta ativa em `whatsapp_config` (`status = 'connected'`)
 *   4. Conta única em `accounts` (instância single-tenant)
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { RawMenuItemRecord } from './unified-catalog';
import {
  loadMenuStoreSettings,
  type MenuStoreSettings,
} from './store-settings';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createServiceClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('Supabase service credentials not configured.');
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function resolvePublicCatalogAccountId(
  supabase: SupabaseClient,
  requestedAccountId?: string | null
): Promise<string | null> {
  if (requestedAccountId && UUID_REGEX.test(requestedAccountId.trim())) {
    return requestedAccountId.trim();
  }

  const envAccountId = process.env.PUBLIC_CATALOG_ACCOUNT_ID?.trim();
  if (envAccountId && UUID_REGEX.test(envAccountId)) {
    return envAccountId;
  }

  const { data: connectedConfigs } = await supabase
    .from('whatsapp_config')
    .select('account_id')
    .eq('status', 'connected')
    .order('connected_at', { ascending: false })
    .limit(1);

  if (connectedConfigs && connectedConfigs.length > 0) {
    const accId = connectedConfigs[0]?.account_id;
    if (typeof accId === 'string' && accId) return accId;
  }

  const { data: accounts } = await supabase
    .from('accounts')
    .select('id')
    .limit(2);

  if (accounts && accounts.length === 1 && typeof accounts[0]?.id === 'string') {
    return accounts[0].id;
  }

  return null;
}

export async function loadPublicMenuRows(options?: {
  accountId?: string | null;
  supabase?: SupabaseClient;
}): Promise<{
  accountId: string;
  rows: RawMenuItemRecord[];
  storeSettings: MenuStoreSettings;
}> {
  const supabase = options?.supabase ?? createServiceClient();
  const accountId = await resolvePublicCatalogAccountId(
    supabase,
    options?.accountId
  );

  if (!accountId) {
    throw new Error('Nenhuma conta ativa localizada para o cardápio público.');
  }

  const [{ data, error }, storeSettings] = await Promise.all([
    supabase
      .from('menu_items')
      .select('*')
      .eq('account_id', accountId)
      .order('category', { ascending: true })
      .order('name', { ascending: true }),
    loadMenuStoreSettings(supabase, accountId),
  ]);

  if (error) {
    throw new Error(`Falha ao carregar itens do cardápio: ${error.message}`);
  }

  const rows = ((data ?? []) as RawMenuItemRecord[]).filter(
    (row) => !row.archived_at
  );

  return { accountId, rows, storeSettings };
}
