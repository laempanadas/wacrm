/**
 * src/lib/orders/order-history.ts
 *
 * Gerenciamento centralizado de histórico de pedidos, normalização em order_items,
 * sincronização atômica de perfil/custom_fields e inteligência de recompra.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  aliasesForCatalogName,
  CATALOG_PRODUCTS,
  type ProductCatalogEntry,
} from './text-order-parser';
import { saveContactOrderFields } from './custom-fields';

export interface SummaryCatalogItem {
  id?: string;
  name?: string;
  nome?: string;
}

export interface OrderItemInput {
  id?: string;
  menu_item_id?: string;
  name?: string;
  title?: string;
  quantity: number;
  unitPrice?: number;
  unit_price?: number;
  totalPrice?: number;
  total_price?: number;
  notes?: string;
  description?: string;
}

export interface RecordOrderConfirmationInput {
  accountId: string;
  contactId: string;
  orderId: string;
  channel?: 'whatsapp' | 'site' | 'catalogo';
  deliveryKind: 'delivery' | 'retirada';
  deliveryAddress?: string | null;
  pickupTime?: string | null;
  paymentMethod?: string | null;
  total: number;
  items: OrderItemInput[];
  customerName?: string | null;
  externalReference?: string | null;
  preferenceId?: string | null;
  paymentUrl?: string | null;
  conversationId?: string | null;
  dealId?: string | null;
}

export interface RecordOrderConfirmationResult {
  ok: boolean;
  orderId: string;
  orderNumber?: string;
  totalOrders?: number;
  itemsSummary?: string;
  addressSaved?: boolean;
  error?: string;
}

export interface CustomerLastOrder {
  orderId: string;
  orderNumber?: string;
  total: number;
  deliveryKind: 'delivery' | 'retirada';
  deliveryAddress?: string | null;
  pickupTime?: string | null;
  paymentMethod?: string | null;
  createdAt: string;
  items: Array<{
    id?: string;
    menuItemId?: string;
    title: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    notes?: string;
  }>;
  itemsSummary: string;
  isStructuredItems?: boolean;
}

export type ReorderValidationResult =
  | {
      ok: true;
      items: Array<{
        id: string;
        title: string;
        quantity: number;
        unitPrice: number;
        totalPrice: number;
        description?: string;
      }>;
      total: number;
      deliveryKind: 'delivery' | 'retirada';
      deliveryAddress?: string;
      summary: string;
    }
  | {
      ok: false;
      reason: 'item_paused' | 'item_missing' | 'empty_order' | 'unrecognized_items';
      item?: string;
      summary?: string;
      availableAlternatives?: string[];
    };

/**
 * Normaliza um texto para busca e matching sem diacríticos.
 */
function normalizeText(text: string): string {
  return (text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

const LEGACY_INTERNAL_CODE_NAMES: Record<string, string> = {
  emp_carne: 'Empanada de Carne com Ovos',
  emp_hamburguer: 'Empanada de Carne com Ovos',
  emp_frango: 'Empanada de Frango com Espinafre e Cheddar',
  emp_calabresa: 'Empanada de Calabresa com Cream Cheese',
  empcalabresa: 'Empanada de Calabresa com Cream Cheese',
  emp_espinafre: 'Empanada de Espinafre com Ricota e Tomate Seco',
  emp_escarola: 'Empanada de Escarola com Queijo',
  emp_bacon: 'Empanada Bacon Cheeseburger',
  emp_atum: 'Empanada de Atum com Queijo',
  emp_chocolate: 'Empanada de Chocolate ao Leite com Morango',
  empchocolate: 'Empanada de Chocolate ao Leite com Morango',
  emp_palmito: 'Empanada de Palmito',
  emp_romeu: 'Empanada Romeu e Julieta',
  emp_queijo_cebola: 'Empanada de Queijo com Cebola Caramelizada',
  emp_queijo_tomate: 'Empanada de Queijo, Tomate, Manjericão e Orégano',
};

function isInternalProductCode(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (LEGACY_INTERNAL_CODE_NAMES[lower]) return true;
  if (CATALOG_PRODUCTS.some((p) => p.id.toLowerCase() === lower)) return true;
  return /^(?:emp_|empcalabresa$|empchocolate$|beb_|vin_|combo_)[a-z0-9_]+$/i.test(trimmed);
}

function resolveCatalogItemName(
  codeOrTitle: string,
  catalog?: SummaryCatalogItem[]
): string | null {
  const trimmed = (codeOrTitle || '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  if (catalog && catalog.length > 0) {
    const byId = catalog.find((c) => c.id && c.id.toLowerCase() === lower);
    if (byId) return (byId.name || byId.nome || '').trim() || null;
  }

  const staticEntry = CATALOG_PRODUCTS.find((p) => p.id.toLowerCase() === lower);
  const canonicalFallback = LEGACY_INTERNAL_CODE_NAMES[lower] || staticEntry?.nome;

  if (canonicalFallback && catalog && catalog.length > 0) {
    const targetAliases = new Set(aliasesForCatalogName(canonicalFallback));
    const matchedMenu = catalog.find((c) => {
      const label = (c.name || c.nome || '').trim();
      if (!label) return false;
      if (normalizeText(label) === normalizeText(canonicalFallback)) return true;
      return aliasesForCatalogName(label).some((a) => targetAliases.has(a));
    });
    if (matchedMenu) {
      return (matchedMenu.name || matchedMenu.nome || canonicalFallback).trim();
    }
  }

  if (canonicalFallback) return canonicalFallback;

  if (catalog && catalog.length > 0) {
    const norm = normalizeText(trimmed);
    const byName = catalog.find(
      (c) => normalizeText(c.name || c.nome || '') === norm
    );
    if (byName) return (byName.name || byName.nome || '').trim() || null;
  }

  return null;
}

function truncateSummary(text: string, maxLen = 200): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 3).trimEnd().replace(/,\s*$/, '')}...`;
}

function cleanFreeTextSummary(
  raw: string,
  catalog?: SummaryCatalogItem[]
): string {
  if (!raw) return '';
  let text = raw
    .replace(/<br\s*\/?>/gi, ', ')
    .replace(/[\r\n]+/g, ', ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/(?:\s*[—–\-]\s*)?R\$\s*\d+(?:[.,]\d{1,2})?/gi, '')
    .replace(/[•●▪▸*]+/g, ' ')
    .replace(/\s*[—–]\s*/g, ' ')
    .replace(/(^|,\s*)-+\s*/g, '$1')
    .replace(/(^|,\s*)1\s*x\s+(?=\d+\s*x\b)/gi, '$1');

  text = text.replace(
    /\b(emp_[a-zA-Z0-9_]+|empcalabresa|empchocolate|beb_[a-zA-Z0-9_]+|vin_[a-zA-Z0-9_]+|combo_[a-zA-Z0-9_]+)\b/g,
    (match) => resolveCatalogItemName(match, catalog) || match
  );

  text = text
    .replace(/(\d),(\d)/g, '$1\u0000$2')
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/,(?:\s*,)+/g, ',')
    .replace(/(?:^,\s*)+|(?:\s*,)+$/g, '')
    .replace(/\u0000/g, ',')
    .trim();

  return truncateSummary(text, 200);
}

function isDirtyItemTitleBlob(rawTitle: string, quantity: number): boolean {
  const trimmed = (rawTitle || '').trim();
  if (!trimmed) return true;
  if (/<br|[\r\n]|[•●]|R\$\s*\d/i.test(trimmed)) return true;
  if (quantity === 1 && /^\d+\s*x\b/i.test(trimmed)) return true;
  return false;
}

/**
 * Formata e higieniza de forma única o resumo de itens de um pedido:
 * - Aceita array estruturado de itens ou texto livre (string).
 * - Resolve códigos internos (ex.: emp_carne) via menu_items / catálogo.
 * - Descarta HTML (<br>), bullets (•), preços (R$ ...) e prefixo duplicado ("1x ").
 * - Trunca texto livre longo em ~200 caracteres.
 */
export function formatOrderSummary(
  items: unknown,
  catalog?: SummaryCatalogItem[]
): string {
  if (!items) return '';
  if (typeof items === 'string') {
    return cleanFreeTextSummary(items, catalog);
  }
  if (!Array.isArray(items) || items.length === 0) {
    return '';
  }

  const formattedParts: string[] = [];

  for (const rawEntry of items) {
    if (typeof rawEntry === 'string') {
      const cleaned = cleanFreeTextSummary(rawEntry, catalog);
      if (cleaned) formattedParts.push(cleaned);
      continue;
    }
    if (!rawEntry || typeof rawEntry !== 'object') continue;

    const entry = rawEntry as Record<string, unknown>;
    const rawQty = Number(entry.quantity ?? 1);
    const qty = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 1;
    const rawCode = String(
      entry.menu_item_id ?? entry.menuItemId ?? entry.id ?? ''
    ).trim();
    const rawTitle = String(entry.title ?? entry.name ?? '').trim();

    let resolvedTitle: string | null = null;
    if (rawCode && (!rawTitle || rawTitle === 'Item' || isInternalProductCode(rawTitle))) {
      resolvedTitle = resolveCatalogItemName(rawCode, catalog);
    }
    if (!resolvedTitle && rawTitle && isInternalProductCode(rawTitle)) {
      resolvedTitle = resolveCatalogItemName(rawTitle, catalog);
    }
    if (!resolvedTitle && rawCode) {
      const fromCode = resolveCatalogItemName(rawCode, catalog);
      if (fromCode && !isDirtyItemTitleBlob(rawTitle, qty) && !rawTitle) {
        resolvedTitle = fromCode;
      }
    }

    const cleanedTitle = cleanFreeTextSummary(
      resolvedTitle || rawTitle || rawCode,
      catalog
    );
    if (!cleanedTitle) continue;

    if (/^\d+\s*x\b/i.test(cleanedTitle)) {
      const dedupSameQty = cleanedTitle.replace(
        new RegExp(`^${qty}\\s*x\\s+`, 'i'),
        ''
      );
      if (qty === 1 && !new RegExp(`^1\\s*x\\s+`, 'i').test(cleanedTitle)) {
        formattedParts.push(cleanedTitle);
      } else {
        formattedParts.push(`${qty}x ${dedupSameQty}`);
      }
    } else {
      formattedParts.push(`${qty}x ${cleanedTitle}`);
    }
  }

  return truncateSummary(formattedParts.join(', '), 200);
}

async function loadMenuItemsForSummary(
  db: SupabaseClient,
  accountId: string
): Promise<SummaryCatalogItem[] | undefined> {
  try {
    if (!db || typeof db.from !== 'function') return undefined;
    const query = db
      .from('menu_items')
      .select('id, name')
      .eq('account_id', accountId);
    const res = await query;
    const data = (res as { data?: unknown } | null)?.data;
    if (!Array.isArray(data) || data.length === 0) return undefined;
    return data
      .filter((r): r is { id?: string; name?: string } => Boolean(r && typeof r === 'object'))
      .map((r) => ({
        id: typeof r.id === 'string' ? r.id : undefined,
        name: typeof r.name === 'string' ? r.name : undefined,
      }));
  } catch {
    return undefined;
  }
}

/**
 * Detecta se a mensagem do cliente expressa intenção de repetir o último pedido ("o mesmo de sempre").
 */
export function isRepeatOrderIntent(text: string): boolean {
  if (!text) return false;
  const norm = normalizeText(text);

  const patterns = [
    /\b(?:o\s+)?mesmo(?:\s+de\s+sempre)?\b/,
    /\b(?:o\s+)?de\s+sempre\b/,
    /\brepetir(?:\s+(?:o\s+)?(?:ultimo\s+)?pedido)?\b/,
    /\bquero\s+(?:o\s+)?mesmo\b/,
    /\bpode\s+ser\s+(?:o\s+)?(?:de\s+sempre|mesmo)\b/,
    /\brepete(?:\s+ai|\s+o\s+pedido)?\b/,
    /\bmanda\s+(?:o\s+)?mesmo\b/,
    /\bigual(?:\s+ao\s+ultimo)?\b/,
    /\bmesmo\s+pedido\b/,
    /\bquero\s+repetir\b/,
  ];

  return patterns.some((p) => p.test(norm));
}

/**
 * Chama a RPC transacional confirm_and_record_order no Supabase com fallback seguro.
 * Não quebra se a migration ainda não tiver sido aplicada no banco.
 */
export async function recordOrderConfirmation(
  db: SupabaseClient,
  input: RecordOrderConfirmationInput
): Promise<RecordOrderConfirmationResult> {
  const menuItems = await loadMenuItemsForSummary(db, input.accountId);
  const jsonItems = input.items.map((it) => {
    const rawCode = it.id || it.menu_item_id || '';
    const rawTitle = it.title || it.name || '';
    const resolvedTitle =
      (rawTitle && isInternalProductCode(rawTitle)
        ? resolveCatalogItemName(rawTitle, menuItems)
        : null) ||
      (rawCode && (!rawTitle || isInternalProductCode(rawTitle))
        ? resolveCatalogItemName(rawCode, menuItems)
        : null) ||
      cleanFreeTextSummary(rawTitle, menuItems) ||
      'Item';
    return {
      id: it.id || it.menu_item_id,
      title: resolvedTitle,
      name: resolvedTitle,
      quantity: it.quantity,
      unitPrice: it.unitPrice ?? it.unit_price ?? 0,
      unit_price: it.unit_price ?? it.unitPrice ?? 0,
      totalPrice: it.totalPrice ?? it.total_price ?? (it.unitPrice ?? it.unit_price ?? 0) * it.quantity,
      total_price: it.total_price ?? it.totalPrice ?? (it.unit_price ?? it.unitPrice ?? 0) * it.quantity,
      description: it.description || it.notes || undefined,
      notes: it.notes || it.description || undefined,
    };
  });
  const cleanSummary = formatOrderSummary(jsonItems, menuItems);

  try {
    // 1. Tenta executar via RPC atômica transacional (Migration 047) se disponível
    if (typeof db?.rpc === 'function') {
      const { data: rpcData, error: rpcErr } = await db.rpc(
        'confirm_and_record_order',
        {
          p_account_id: input.accountId,
          p_contact_id: input.contactId,
          p_order_id: input.orderId,
          p_channel: input.channel || 'whatsapp',
          p_delivery_kind: input.deliveryKind,
          p_delivery_address: input.deliveryAddress || null,
          p_pickup_time: input.pickupTime || null,
          p_payment_method: input.paymentMethod || 'mercado_pago',
          p_total: input.total,
          p_items: jsonItems,
          p_customer_name: input.customerName || null,
          p_external_reference: input.externalReference || null,
          p_preference_id: input.preferenceId || null,
          p_payment_url: input.paymentUrl || null,
          p_conversation_id: input.conversationId || null,
          p_deal_id: input.dealId || null,
        }
      );

      if (!rpcErr && rpcData?.success) {
        return {
          ok: true,
          orderId: input.orderId,
          orderNumber: rpcData.order_number,
          totalOrders: rpcData.total_orders,
          itemsSummary: formatOrderSummary(rpcData.items_summary || jsonItems, menuItems) || cleanSummary,
          addressSaved: rpcData.address_saved,
        };
      }
    }
  } catch (rpcCatch) {
    console.warn(
      '[recordOrderConfirmation] RPC confirm_and_record_order indisponível, usando fallback direto:',
      rpcCatch
    );
  }

  // 2. Fallback direto caso a RPC ainda não exista no banco (compatibilidade retroativa)
  try {
    const summary = cleanSummary;

    // Salva perfil e custom fields
    await saveContactOrderFields(db, input.accountId, input.contactId, {
      endereco: input.deliveryKind !== 'retirada' ? input.deliveryAddress ?? undefined : undefined,
      enderecoCompleto: input.deliveryKind !== 'retirada' ? input.deliveryAddress ?? undefined : undefined,
      formaPagamento: input.paymentMethod ?? undefined,
      itens: summary,
      itensUltimoPedido: summary,
      nomeCliente: input.customerName ?? undefined,
    });

    // Se houver endereço válido, persiste em orders
    if (input.deliveryAddress && input.deliveryKind !== 'retirada') {
      await db
        .from('orders')
        .update({
          delivery_address: input.deliveryAddress,
          delivery_kind: input.deliveryKind,
          total: input.total,
          items: jsonItems,
        })
        .eq('id', input.orderId)
        .eq('account_id', input.accountId);
    }

    // Tenta gravar em order_items se a tabela existir
    try {
      const orderItemsRows = jsonItems.map((it) => ({
        order_id: input.orderId,
        name: it.title,
        quantity: it.quantity,
        unit_price: it.unitPrice,
        total_price: it.totalPrice,
        notes: it.description,
      }));
      await db.from('order_items').insert(orderItemsRows);
    } catch {
      // Ignora se tabela ainda não existe
    }

    return {
      ok: true,
      orderId: input.orderId,
      itemsSummary: summary,
      addressSaved: Boolean(input.deliveryAddress && input.deliveryKind !== 'retirada'),
    };
  } catch (fallbackErr) {
    console.error('[recordOrderConfirmation] Falha ao persistir confirmação de pedido:', fallbackErr);
    return {
      ok: false,
      orderId: input.orderId,
      error: fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
    };
  }
}

/**
 * Busca o último pedido de um cliente no servidor com itens e modalidade estruturados.
 */
export async function getCustomerLastOrder(
  db: SupabaseClient,
  accountId: string,
  contactId: string
): Promise<CustomerLastOrder | null> {
  try {
    // Busca o último pedido válido: status pago/confirmado ou presencial comprovado
    const { data: order, error } = await db
      .from('orders')
      .select('id, order_number, total, items, delivery_address, delivery_kind, payment_method, created_at, status')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .in('status', ['paid', 'payment_approved', 'completed'])
      .not('items', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (
      error ||
      !order ||
      !(
        (Array.isArray(order.items) && order.items.length > 0) ||
        (typeof order.items === 'string' && order.items.trim().length > 0)
      )
    ) {
      return null;
    }

    const menuItems = await loadMenuItemsForSummary(db, accountId);

    // Tenta carregar order_items normalizados se existirem
    let itemsNormalized: CustomerLastOrder['items'] = [];
    let isStructuredItems = false;

    try {
      const { data: dbItems } = await db
        .from('order_items')
        .select('id, menu_item_id, name, quantity, unit_price, total_price, notes')
        .eq('order_id', order.id);

      if (dbItems && dbItems.length > 0) {
        itemsNormalized = dbItems.map((it) => ({
          id: it.id,
          menuItemId: it.menu_item_id,
          title: it.name,
          quantity: it.quantity,
          unitPrice: Number(it.unit_price),
          totalPrice: Number(it.total_price),
          notes: it.notes ?? undefined,
        }));
        isStructuredItems = itemsNormalized.every(
          (it) =>
            Number.isFinite(it.quantity) &&
            it.quantity > 0 &&
            !isDirtyItemTitleBlob(it.title, it.quantity)
        );
      }
    } catch {
      // Ignora se order_items não existir
    }

    if (itemsNormalized.length === 0 && Array.isArray(order.items)) {
      const rawArray = order.items as unknown[];
      const allObjects = rawArray.every(
        (it) => Boolean(it && typeof it === 'object' && !Array.isArray(it))
      );
      if (allObjects) {
        itemsNormalized = (rawArray as Array<Record<string, unknown>>).map((it) => {
          const title = String(it.title || it.name || '').trim();
          const quantity = Number(it.quantity || 1);
          const unitPrice = Number(it.unitPrice || it.unit_price || 0);
          const totalPrice = Number(
            it.totalPrice || it.total_price || unitPrice * quantity
          );
          return {
            id: typeof it.id === 'string' ? it.id : undefined,
            menuItemId: typeof it.menu_item_id === 'string' ? it.menu_item_id : undefined,
            title: title || 'Item',
            quantity,
            unitPrice,
            totalPrice,
            notes: typeof it.description === 'string' ? it.description : undefined,
          };
        });
        isStructuredItems = itemsNormalized.every(
          (it) =>
            it.title !== 'Item' &&
            Number.isFinite(it.quantity) &&
            it.quantity > 0 &&
            !isDirtyItemTitleBlob(it.title, it.quantity)
        );
      }
    }

    const itemsSummary = formatOrderSummary(
      itemsNormalized.length > 0 ? itemsNormalized : order.items,
      menuItems
    );

    return {
      orderId: order.id,
      orderNumber: order.order_number ?? undefined,
      total: Number(order.total),
      deliveryKind: (order.delivery_kind as 'delivery' | 'retirada') || 'delivery',
      deliveryAddress: order.delivery_address,
      paymentMethod: order.payment_method,
      createdAt: order.created_at,
      items: itemsNormalized,
      itemsSummary,
      isStructuredItems,
    };
  } catch (err) {
    console.warn('[getCustomerLastOrder] Erro ao buscar último pedido:', err);
    return null;
  }
}

/**
 * Valida a repetição do último pedido contra o cardápio atual (menu_items):
 * - Recalcula preços unitários e total com base na tabela atual.
 * - Detecta se algum sabor está pausado ou indisponível.
 */
export function rebuildOrderFromLastOrder(
  lastOrder: CustomerLastOrder,
  catalog: ProductCatalogEntry[],
  unavailableCatalog: ProductCatalogEntry[] = []
): ReorderValidationResult {
  if (!Array.isArray(lastOrder.items) || lastOrder.items.length === 0) {
    return lastOrder.itemsSummary
      ? { ok: false, reason: 'unrecognized_items', summary: lastOrder.itemsSummary }
      : { ok: false, reason: 'empty_order' };
  }

  if (lastOrder.isStructuredItems === false) {
    return {
      ok: false,
      reason: 'unrecognized_items',
      summary: lastOrder.itemsSummary || formatOrderSummary(lastOrder.items, catalog),
    };
  }

  const rebuiltItems: Array<{
    id: string;
    title: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    description?: string;
  }> = [];

  for (const item of lastOrder.items) {
    if (
      !item ||
      typeof item.title !== 'string' ||
      !Number.isFinite(item.quantity) ||
      item.quantity <= 0 ||
      isDirtyItemTitleBlob(item.title, item.quantity)
    ) {
      return {
        ok: false,
        reason: 'unrecognized_items',
        item: item?.title,
        summary: lastOrder.itemsSummary || formatOrderSummary(lastOrder.items, catalog),
      };
    }

    const resolvedCodeTitle =
      resolveCatalogItemName(item.menuItemId || item.id || '', catalog) ||
      (isInternalProductCode(item.title)
        ? resolveCatalogItemName(item.title, catalog)
        : null);
    const effectiveTitle = resolvedCodeTitle || item.title;
    const itemNorm = normalizeText(effectiveTitle);

    // 1. Verifica se o item está na lista de pausados / indisponíveis
    const paused = unavailableCatalog.find((un) => {
      return (
        (item.id && un.id === item.id) ||
        (item.menuItemId && un.id === item.menuItemId) ||
        normalizeText(un.nome) === itemNorm ||
        un.aliases.some((a) => normalizeText(a) === itemNorm)
      );
    });

    if (paused) {
      return {
        ok: false,
        reason: 'item_paused',
        item: paused.nome,
        summary: lastOrder.itemsSummary || formatOrderSummary(lastOrder.items, catalog),
        availableAlternatives: catalog.slice(0, 5).map((c) => c.nome),
      };
    }

    // 2. Busca o produto no catálogo ativo atual
    const product = catalog.find((p) => {
      return (
        (item.id && p.id === item.id) ||
        (item.menuItemId && p.id === item.menuItemId) ||
        normalizeText(p.nome) === itemNorm ||
        p.aliases.some((a) => normalizeText(a) === itemNorm)
      );
    });

    if (!product) {
      return {
        ok: false,
        reason: 'item_missing',
        item: item.title,
        summary: lastOrder.itemsSummary || formatOrderSummary(lastOrder.items, catalog),
        availableAlternatives: catalog.slice(0, 5).map((c) => c.nome),
      };
    }

    const unitPrice = product.preco;
    const totalPrice = Math.round(unitPrice * 100 * item.quantity) / 100;

    rebuiltItems.push({
      id: product.id,
      title: product.nome,
      quantity: item.quantity,
      unitPrice,
      totalPrice,
      description: item.notes,
    });
  }

  const total = rebuiltItems.reduce(
    (sum, it) => sum + Math.round(it.totalPrice * 100),
    0
  ) / 100;

  const summary = formatOrderSummary(rebuiltItems, catalog);

  return {
    ok: true,
    items: rebuiltItems,
    total,
    deliveryKind: lastOrder.deliveryKind,
    deliveryAddress: lastOrder.deliveryAddress ?? undefined,
    summary,
  };
}
