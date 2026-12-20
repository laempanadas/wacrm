import type { SupabaseClient } from '@supabase/supabase-js';
import { getSavedCustomerAddress } from '@/lib/orders/custom-fields';
import { orderSummary, type OrderDraft } from '@/lib/orders/order-draft';
import { catalogEntries } from '@/lib/orders/order-catalog';
import {
  formatOrderSummary,
  getCustomerLastOrder,
  rebuildOrderFromLastOrder,
} from '@/lib/orders/order-history';
import {
  DEFAULT_STORE_PAUSE_MESSAGE,
  formatStorePausedCustomerNotice,
  isWhatsAppOrderingOpen,
  loadMenuStoreSettings,
} from '@/lib/cardapio/store-settings';

export interface StructuredMenuSnapshot {
  available: Array<{ id: string; name: string; price: number }>;
  unavailable: Array<{ id: string; name: string; price: number }>;
}

/**
 * Load live available and paused products from `menu_items` for an account.
 * Safe against partial test mocks and non-seeded test databases.
 */
export async function loadStructuredCatalogForAi(
  db: SupabaseClient,
  accountId: string
): Promise<StructuredMenuSnapshot | null> {
  try {
    const res = await db
      .from('menu_items')
      .select('*')
      .eq('account_id', accountId);
    const raw = (res as { data?: unknown } | null)?.data;
    if (!Array.isArray(raw) || raw.length === 0) return null;

    const rows = raw as Array<{
      id?: unknown;
      name?: unknown;
      price?: unknown;
      is_available?: unknown;
      archived_at?: unknown;
    }>;

    const available: Array<{ id: string; name: string; price: number }> = [];
    const unavailable: Array<{ id: string; name: string; price: number }> = [];

    for (const r of rows) {
      if (r.archived_at) continue;
      if (typeof r.name !== 'string') continue;
      const price = Number(r.price);
      const id = typeof r.id === 'string' ? r.id : r.name;
      if (r.is_available === true && Number.isFinite(price) && price > 0) {
        available.push({ id, name: r.name, price });
      } else if (r.is_available === false) {
        unavailable.push({
          id,
          name: r.name,
          price: Number.isFinite(price) && price > 0 ? price : 0,
        });
      }
    }

    if (available.length === 0 && unavailable.length === 0) return null;
    return { available, unavailable };
  } catch {
    return null;
  }
}

/**
 * Human-readable catalog summary injected into both live WhatsApp auto-reply
 * and the CRM Playground so test runs reflect real DB availability and prices.
 */
export async function loadMenuSummaryForAi(
  db: SupabaseClient,
  accountId: string
): Promise<string | null> {
  const [catalog, storeSettings] = await Promise.all([
    loadStructuredCatalogForAi(db, accountId),
    loadMenuStoreSettings(db, accountId),
  ]);
  const storeOpen = isWhatsAppOrderingOpen(storeSettings);
  if (!catalog && storeOpen) return null;

  const sections: string[] = [];
  if (!storeOpen) {
    const pauseNotice = formatStorePausedCustomerNotice(storeSettings);
    sections.push(
      `STATUS ATUAL DA LOJA NO CRM: PEDIDOS PAUSADOS (${storeSettings.pause_reason || DEFAULT_STORE_PAUSE_MESSAGE}).\nNÃO aceite novos pedidos, NÃO monte nem altere rascunho de carrinho novo agora. Avise educadamente ao cliente: "${pauseNotice}". Se o cliente já possuir um pedido/pagamento aberto anterior, apenas oriente sobre esse pedido sem criar nova cobrança.`
    );
  }
  if (catalog && catalog.available.length > 0 && storeOpen) {
    sections.push(
      `Cardápio oficial disponível agora (valores reais do banco — frete sempre GRÁTIS R$ 0,00, sem mínimo):\n${catalog.available
        .map(
          (r) =>
            `- ${r.name}: R$ ${r.price.toFixed(2).replace('.', ',')}`
        )
        .join('\n')}`
    );
  }
  if (catalog && catalog.unavailable.length > 0) {
    sections.push(
      `Itens temporariamente pausados/indisponíveis (NÃO aceitar pedidos nem oferecer estes sabores agora):\n${catalog.unavailable
        .map((r) => `- ${r.name} (INDISPONÍVEL no momento)`)
        .join('\n')}`
    );
  }
  return sections.length > 0 ? sections.join('\n\n') : null;
}

/**
 * Best-effort snapshot of the customer's name, saved address, active cart draft,
 * and latest order status so the AI attendant never asks redundant questions or
 * hallucinates payment approval.
 */
export async function loadCustomerSnapshotForAi(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  conversationId: string
): Promise<string | null> {
  try {
    const lines: string[] = [];

    const contactRes = await db
      .from('contacts')
      .select('name')
      .eq('account_id', accountId)
      .eq('id', contactId)
      .maybeSingle();
    const contactName = (
      contactRes as { data?: { name?: unknown } | null } | null
    )?.data?.name;
    if (typeof contactName === 'string' && contactName.trim()) {
      lines.push(`Nome do cliente: ${contactName.trim()}`);
    }

    const savedAddress = await getSavedCustomerAddress(
      db,
      accountId,
      contactId
    ).catch(() => null);
    if (savedAddress) {
      lines.push(`Endereço salvo em cadastro: ${savedAddress}`);
    }

    const draftRes = await db
      .from('order_drafts')
      .select('state')
      .eq('account_id', accountId)
      .eq('conversation_id', conversationId)
      .maybeSingle();
    const rawDraft = (draftRes as { data?: { state?: unknown } | null } | null)
      ?.data?.state as Partial<OrderDraft> | undefined;

    if (
      rawDraft &&
      Array.isArray(rawDraft.items) &&
      (rawDraft.items.length > 0 ||
        (Array.isArray(rawDraft.unresolved) && rawDraft.unresolved.length > 0) ||
        rawDraft.stage === 'payment_created')
    ) {
      const safeDraft: OrderDraft = {
        id: typeof rawDraft.id === 'string' ? rawDraft.id : 'draft',
        version: typeof rawDraft.version === 'number' ? rawDraft.version : 0,
        items: rawDraft.items,
        unresolved: Array.isArray(rawDraft.unresolved)
          ? rawDraft.unresolved
          : [],
        stage: rawDraft.stage ?? 'collecting',
        deliveryKind: rawDraft.deliveryKind,
        deliveryAddress: rawDraft.deliveryAddress,
        paymentReference: rawDraft.paymentReference,
        total: typeof rawDraft.total === 'number' ? rawDraft.total : 0,
      };
      const cartText =
        safeDraft.items.length > 0 ? orderSummary(safeDraft) : '(vazio)';
      lines.push(
        `Rascunho atual do pedido (estágio=${safeDraft.stage}, total_servidor=R$ ${safeDraft.total.toFixed(2).replace('.', ',')}, modalidade=${safeDraft.deliveryKind ?? 'não escolhida'}, endereço=${safeDraft.deliveryAddress ?? 'não informado'}):\n${cartText}`
      );
      if (safeDraft.unresolved.length > 0) {
        lines.push(`Pendências para revisão: ${safeDraft.unresolved.join('; ')}`);
      }
    }

    const [lastOrder, storeSettings] = await Promise.all([
      getCustomerLastOrder(db, accountId, contactId),
      loadMenuStoreSettings(db, accountId),
    ]);
    if (lastOrder) {
      const storeOpen = isWhatsAppOrderingOpen(storeSettings);
      const catalogSnapshot = await loadStructuredCatalogForAi(db, accountId);
      const allMenuItems = catalogSnapshot
        ? [...catalogSnapshot.available, ...catalogSnapshot.unavailable]
        : undefined;
      const cleanSummary =
        formatOrderSummary(
          lastOrder.items.length > 0 ? lastOrder.items : lastOrder.itemsSummary,
          allMenuItems
        ) || lastOrder.itemsSummary;

      const orderTotal = Number(lastOrder.total);
      const formattedTotal =
        Number.isFinite(orderTotal) && orderTotal > 0
          ? `R$ ${orderTotal.toFixed(2).replace('.', ',')}`
          : '';
      lines.push(
        `Último pedido do cliente: #${lastOrder.orderNumber || lastOrder.orderId} (${cleanSummary}${formattedTotal ? ` — Total: ${formattedTotal}` : ''}, modalidade=${lastOrder.deliveryKind}).`
      );
      if (lastOrder.deliveryAddress && !savedAddress) {
        lines.push(`Endereço habitual de entrega: ${lastOrder.deliveryAddress}`);
      }

      const activeCatalog = catalogSnapshot
        ? catalogEntries(
            catalogSnapshot.available.map((r) => ({
              id: r.id,
              name: r.name,
              price: r.price,
              is_available: true,
            }))
          )
        : [];
      const pausedCatalog = catalogSnapshot
        ? catalogEntries(
            catalogSnapshot.unavailable.map((r) => ({
              id: r.id,
              name: r.name,
              price: r.price > 0 ? r.price : 1,
              is_available: true,
            }))
          )
        : [];
      const canAutoRepeat =
        storeOpen &&
        activeCatalog.length > 0 &&
        rebuildOrderFromLastOrder(lastOrder, activeCatalog, pausedCatalog).ok;

      const displayName =
        typeof contactName === 'string' && contactName.trim()
          ? contactName.trim()
          : 'Cliente';

      if (!storeOpen) {
        lines.push(
          `Instrução de Recompra: A loja está com pedidos pausados no CRM agora; NÃO ofereça repetir pedido nem abrir novo carrinho.`
        );
      } else if (canAutoRepeat) {
        lines.push(
          `Instrução de Recompra: Se o cliente iniciar conversa sem enviar novos itens, cumprimente pelo nome ("${displayName}") e ofereça: "Quer repetir o último pedido (${cleanSummary}) ou fazer um novo?" e confirme se a entrega é no endereço habitual. Se ele aceitar repetir ("o mesmo", "repetir", "sim"), chame a ferramenta atualizar_rascunho_pedido com esses mesmos itens e endereço.`
        );
      } else {
        lines.push(
          `Instrução de Recompra: O último pedido (${cleanSummary}) possui itens não estruturados ou não reconhecidos no cardápio ativo; NÃO tente repetir automaticamente. Mostre o resumo "${cleanSummary}" e pergunte ao cliente ("${displayName}") o que ele gostaria de pedir hoje.`
        );
      }
    }

    return lines.length > 0
      ? `Estado factual do cliente/pedido no CRM (fonte confiável):\n${lines.join('\n')}`
      : null;
  } catch {
    return null;
  }
}
