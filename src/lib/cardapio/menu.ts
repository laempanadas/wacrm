/**
 * Cardápio — fonte única de verdade do menu do La Empanadas (laempanadas.com.br).
 */

import {
  OFFICIAL_CATALOG_ITEMS,
  SITE_CATEGORY_DEFINITIONS,
} from './unified-catalog';

export const DEFAULT_EMPANADA_IMAGE =
  'https://images.unsplash.com/photo-1604382355076-af4b0eb60143?w=500&auto=format&fit=crop&q=60';

export interface MenuItem {
  sku?: string;
  imageUrl?: string;
  name: string;
  description?: string;
  price: number;
  comboFlavorsCount?: number;
  aliases?: string[];
}

export interface MenuCategory {
  title: string;
  emoji: string;
  subtitle?: string;
  items: MenuItem[];
}

export const MENU: MenuCategory[] = SITE_CATEGORY_DEFINITIONS.map((catDef) => ({
  title: catDef.nome,
  emoji: catDef.emoji,
  items: OFFICIAL_CATALOG_ITEMS.filter(
    (item) => item.category === catDef.nome
  ).map((item) => ({
    sku: item.sku,
    name: item.name,
    description: item.description,
    price: item.price,
    imageUrl: item.imageUrl,
    comboFlavorsCount: item.comboFlavorsCount,
    aliases: item.aliases,
  })),
}));

/** Formata um preço em BRL (ex.: 14 -> "R$ 14,00"). */
export function formatBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value);
}

export interface DynamicMenuItem {
  id: string;
  account_id?: string;
  sku?: string | null;
  name: string;
  price: number;
  category: string;
  is_available: boolean;
  image_url?: string | null;
  description?: string | null;
  aliases?: string[];
  combo_flavors_count?: number;
  sort_order?: number;
  archived_at?: string | null;
  meta_sync_status?: 'pending' | 'synced' | 'error' | 'skipped';
  meta_synced_at?: string | null;
  meta_last_error?: string | null;
  created_at?: string;
  updated_at?: string;
}

/**
 * Retorna os 26 itens oficiais apenas para seed inicial de contas vazias ou preview offline.
 * Nunca utiliza preços fictícios antigos.
 */
export function getMockMenuItems(): DynamicMenuItem[] {
  return OFFICIAL_CATALOG_ITEMS.map((item, idx) => ({
    id: `official-${idx + 1}`,
    sku: item.sku,
    name: item.name,
    price: item.price,
    category: item.category,
    is_available: true,
    image_url: item.imageUrl,
    description: item.description,
    aliases: item.aliases,
    combo_flavors_count: item.comboFlavorsCount,
    sort_order: item.sortOrder,
  }));
}

/**
 * Gera o texto do cardápio formatado para envio no WhatsApp.
 */
export function buildWhatsappMenuText(customItems?: DynamicMenuItem[]): string {
  const sourceItems = (
    !customItems || customItems.length === 0 ? getMockMenuItems() : customItems
  ).filter((item) => !item.archived_at);

  const lines: string[] = [];
  lines.push('🫔 *La Empanadas — Cardápio* 🫔');
  lines.push('');

  const categoriesMap = new Map<string, DynamicMenuItem[]>();
  for (const item of sourceItems) {
    const cat = item.category || 'Outros';
    const list = categoriesMap.get(cat) ?? [];
    list.push(item);
    categoriesMap.set(cat, list);
  }

  for (const [catName, items] of categoriesMap.entries()) {
    const knownCat = MENU.find(
      (c) => c.title.toLowerCase() === catName.toLowerCase()
    );
    const emoji = knownCat?.emoji || '🥟';
    lines.push(`${emoji} *${catName}*`);

    for (const item of items) {
      const desc = item.description ? ` (${item.description})` : '';
      const statusNote = item.is_available ? '' : ' _(Esgotado)_';
      lines.push(
        `• ${item.name}${desc} — ${formatBRL(item.price)}${statusNote}`
      );
    }
    lines.push('');
  }

  lines.push('📲 Faça seu pedido pelo WhatsApp — Entrega GRÁTIS!');
  return lines.join('\n').trim();
}
