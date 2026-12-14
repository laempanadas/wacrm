import type { SupabaseClient } from '@supabase/supabase-js';
import {
  aliasesForCatalogName,
  type ProductCatalogEntry,
} from './text-order-parser';

interface MenuItemRow {
  id: string;
  sku?: string | null;
  name: string;
  price: number | string;
  is_available: boolean;
  aliases?: readonly string[] | null;
  archived_at?: string | null;
}

/**
 * Derive catalog entries for items marked `is_available = false`, keeping
 * only aliases not owned by an available item so unavailable products never
 * shadow active menu entries. Archived items are excluded.
 */
export function unavailableCatalogEntries(
  rows: MenuItemRow[]
): ProductCatalogEntry[] {
  const availableAliases = new Set<string>();
  const unavailableRows: Array<{
    row: MenuItemRow;
    aliases: string[];
  }> = [];

  for (const row of rows) {
    if (row.archived_at) continue;
    const aliases = aliasesForCatalogName(row.name, row.aliases);
    if (row.is_available) {
      for (const alias of aliases) availableAliases.add(alias);
    } else {
      unavailableRows.push({ row, aliases });
    }
  }

  const owners = new Map<string, Set<string>>();
  for (const entry of unavailableRows) {
    for (const alias of entry.aliases) {
      if (availableAliases.has(alias)) continue;
      const ids = owners.get(alias) ?? new Set<string>();
      ids.add(entry.row.id);
      owners.set(alias, ids);
    }
  }

  return unavailableRows.map(({ row, aliases }) => ({
    id: row.id,
    ...(typeof row.sku === 'string' && row.sku.trim()
      ? { sku: row.sku.trim() }
      : {}),
    nome: row.name,
    preco: Number.isFinite(Number(row.price)) ? Number(row.price) : 0,
    aliases: aliases.filter(
      (alias) => !availableAliases.has(alias) && owners.get(alias)?.size === 1
    ),
  }));
}

/** Best-effort lookup of paused (`is_available = false`) menu items for messaging. */
export async function loadUnavailableMenuEntries(
  db: SupabaseClient,
  accountId: string
): Promise<ProductCatalogEntry[]> {
  try {
    const { data, error } = await db
      .from('menu_items')
      .select('*')
      .eq('account_id', accountId);
    if (error || !Array.isArray(data)) return [];
    return unavailableCatalogEntries(data as MenuItemRow[]);
  } catch {
    return [];
  }
}
