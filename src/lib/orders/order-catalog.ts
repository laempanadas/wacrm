import type { SupabaseClient } from '@supabase/supabase-js';
import {
  aliasesForCatalogName,
  type ProductCatalogEntry,
} from './text-order-parser';

export interface CatalogRow {
  id: string;
  sku?: string | null;
  name: string;
  price: number | string;
  is_available: boolean;
  aliases?: readonly string[] | null;
  combo_flavors_count?: number | string | null;
  archived_at?: string | null;
}

export function catalogEntries(rows: CatalogRow[]): ProductCatalogEntry[] {
  const activeRows = rows.filter((row) => !row.archived_at);
  const all = activeRows.map((row) => ({
    row,
    aliases: aliasesForCatalogName(row.name, row.aliases),
  }));
  const owners = new Map<string, Set<string>>();
  for (const entry of all)
    for (const alias of entry.aliases) {
      const ids = owners.get(alias) ?? new Set<string>();
      ids.add(entry.row.id);
      owners.set(alias, ids);
    }
  return all
    .filter(
      ({ row }) =>
        row.is_available &&
        Number.isFinite(Number(row.price)) &&
        Number(row.price) > 0
    )
    .map(({ row, aliases }) => {
      const sku = typeof row.sku === 'string' && row.sku.trim() ? row.sku.trim() : undefined;
      const comboCount = Number(row.combo_flavors_count);
      return {
        id: row.id,
        ...(sku ? { sku } : {}),
        nome: row.name,
        preco: Number(row.price),
        aliases: aliases.filter((alias) => owners.get(alias)?.size === 1),
        ...(Number.isInteger(comboCount) && comboCount > 0
          ? { comboFlavorsCount: comboCount }
          : {}),
      };
    });
}

export async function loadOrderCatalog(
  db: SupabaseClient,
  accountId: string
): Promise<ProductCatalogEntry[]> {
  const { data, error } = await db
    .from('menu_items')
    .select('*')
    .eq('account_id', accountId);
  if (error)
    throw new Error(`Não foi possível validar o catálogo: ${error.message}`);
  // No mock/static fallback for commerce: an empty catalog requires human help.
  return catalogEntries((data ?? []) as CatalogRow[]);
}
