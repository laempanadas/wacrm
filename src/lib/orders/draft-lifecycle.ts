import { parseTextOrder } from './text-order-parser';
import {
  isSiteOrderMessage,
  parseSiteOrderToJson,
} from './site-order-parser';
import type { OrderDraft } from './order-draft';

const EXPLICIT_NEW_ORDER_PREFIX =
  /^(?:novo pedido|outro pedido|quero (?:fazer )?(?:um )?novo pedido)\s*[:,-]?\s*/i;

export function isExplicitNewOrder(text: string): boolean {
  const trimmed = text.trim();
  if (isSiteOrderMessage(trimmed)) return true;
  return EXPLICIT_NEW_ORDER_PREFIX.test(trimmed);
}

export function newOrderText(text: string): string {
  const trimmed = text.trim();
  return EXPLICIT_NEW_ORDER_PREFIX.test(trimmed)
    ? trimmed.replace(EXPLICIT_NEW_ORDER_PREFIX, '')
    : text;
}

export function shouldStartNewDraft(
  draft: OrderDraft,
  text: string,
  paymentStatus: string | null,
  lastCartActivity: number,
  now = Date.now()
): boolean {
  if (
    paymentStatus === 'checkout_processing' ||
    paymentStatus === 'checkout_uncertain'
  )
    return false;
  if (!hasFreshOrderIntent(text)) return false;
  if (isExplicitNewOrder(text)) return true;
  if (
    paymentStatus &&
    ['paid', 'payment_approved', 'completed', 'cancelled'].includes(
      paymentStatus
    )
  )
    return true;
  if (paymentStatus || draft.stage === 'payment_created') return false;
  return (
    Number.isFinite(lastCartActivity) &&
    now - lastCartActivity >= 24 * 60 * 60 * 1000
  );
}

export function hasFreshOrderIntent(text: string): boolean {
  const stripped = newOrderText(text).trim();
  if (isSiteOrderMessage(stripped)) {
    return (parseSiteOrderToJson(stripped)?.items.length ?? 0) > 0;
  }
  return (
    /^(?:quero|vou querer|gostaria(?: de)?|manda|envia|\d+)\b/i.test(
      stripped
    ) && parseTextOrder(stripped).hasItems
  );
}
