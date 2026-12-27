import type { SupabaseClient } from '@supabase/supabase-js';
import { correctFlowCheckout } from '@/lib/flows/checkout-consent';
import {
  hasOrderIntent,
  isCompleteDeliveryAddress,
  isOrderOpeningWithoutItems,
} from './text-order-parser';
import { loadOrderCatalog } from './order-catalog';
import { loadUnavailableMenuEntries } from './unavailable-menu';
import { groundCatalogOrder } from '@/lib/flows/catalog-order';
import { hasValidatedQuantifiedOrderIntent } from './order-intent';
import {
  advanceOrderDraft,
  orderSummary,
  type OrderDraft,
} from './order-draft';
import { isSiteOrderMessage } from './site-order-parser';
import {
  DELIVERY_PAYMENT_POLICY_SHORT,
  STORE_PICKUP_ADDRESS,
  buildSafePaymentMessageBody,
} from './delivery-templates';
import { createOrderWithMercadoPago } from './create-order-with-mercado-pago';
import {
  getSavedCustomerAddress,
  saveContactOrderFields,
} from './custom-fields';
import {
  formatOrderSummary,
  getCustomerLastOrder,
  isRepeatOrderIntent,
  rebuildOrderFromLastOrder,
} from './order-history';
import { applyContactTag, TAG_HUMANO } from './create-order';
import { sendTextMessage } from '@/lib/whatsapp/meta-api';
import { sendWhatsAppPaymentMessage } from '@/lib/whatsapp/payment-message';
import { getExistingPaymentLink } from '@/lib/payments/mercado-pago';
import { exactBrlCents } from '@/lib/payments/payment-identity';
import { classifyFaq, faqResponse } from './store-faq';
import {
  handleConversationHandoff,
  hasActiveHuman,
  isHumanRequest,
  type HandoffReason,
} from '@/lib/whatsapp/handoff';
import {
  isExplicitNewOrder,
  newOrderText,
  shouldStartNewDraft,
} from './draft-lifecycle';
import {
  formatStorePausedCustomerNotice,
  isWhatsAppOrderingOpen,
  loadMenuStoreSettings,
} from '@/lib/cardapio/store-settings';

export {
  STANDARD_DELIVERY_CUSTOM_FIELDS,
  type StandardDeliveryCustomField,
  type ContactOrderFieldsInput,
  parseAddressComponents,
  getSavedCustomerAddress,
  saveContactOrderFields,
} from './custom-fields';

export interface TextOrderFlowContext {
  supabase: SupabaseClient;
  accountId: string;
  userId: string;
  contactRecord: { id: string; name?: string | null; phone: string };
  contactName: string;
  senderPhone: string;
  conversationId: string;
  inboundText: string;
  inboundMessageId: string;
  inboundTimestamp: string;
  phoneNumberId: string;
  accessToken: string;
  /**
   * When true (AI attendant active in webhook), keep deterministic guards for
   * duplicates, handoffs, active catalog flows, payment_created orders, and
   * explicit checkout confirmations (`CONFIRMO O PEDIDO`), while letting
   * conversational order-building route through AI tool-calling first.
   */
  deferToAiAttendant?: boolean;
  /**
   * When true, customer confirmation parks the order in `awaiting_restaurant`
   * and notifies the restaurant to confirm flavor availability in 1 click
   * before generating and sending the Mercado Pago / Pix payment.
   */
  requireRestaurantConfirmation?: boolean;
}
export interface TextOrderFlowResult {
  handled: boolean;
  outcome?:
    | 'order_created'
    | 'awaiting_restaurant_confirmation'
    | 'address_requested'
    | 'confirmation_requested'
    | 'payment_resent'
    | 'payment_already_created'
    | 'faq_answered'
    | 'unavailable_items'
    | 'store_paused'
    | 'bot_resumed'
    | 'needs_human'
    | 'duplicate';
  error?: string;
}

export const TECHNICAL_ERROR_CUSTOMER_NOTICE =
  'Recebi sua mensagem! Já vou te passar para a equipe confirmar.';

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    const maybe = error as {
      message?: unknown;
      code?: unknown;
      details?: unknown;
    };
    if (typeof maybe.message === 'string' && maybe.message) {
      return typeof maybe.code === 'string' && maybe.code
        ? `${maybe.code}: ${maybe.message}`
        : maybe.message;
    }
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

function formatErrorDetail(error: unknown): string {
  const detail =
    error instanceof Error && error.stack
      ? error.stack
      : extractErrorMessage(error);
  return detail.slice(0, 2000);
}

export async function recordOrderInboundError(
  db: SupabaseClient,
  input: {
    accountId: string;
    conversationId: string;
    inboundMessageId?: string;
    inboundText?: string;
    ownsTurn?: boolean;
    error: unknown;
  }
): Promise<void> {
  if (!input.inboundMessageId) return;
  const errorDetail = formatErrorDetail(input.error);
  try {
    if (input.ownsTurn) {
      await db
        .from('order_inbound_events')
        .update({ status: 'failed', error_detail: errorDetail })
        .eq('account_id', input.accountId)
        .eq('meta_message_id', input.inboundMessageId);
      return;
    }
    const { error: insertError } = await db
      .from('order_inbound_events')
      .insert({
        account_id: input.accountId,
        meta_message_id: input.inboundMessageId,
        conversation_id: input.conversationId,
        raw_text: input.inboundText ?? '',
        status: 'failed',
        error_detail: errorDetail,
      });
    if (insertError?.code === '23505') {
      await db
        .from('order_inbound_events')
        .update({ status: 'failed', error_detail: errorDetail })
        .eq('account_id', input.accountId)
        .eq('meta_message_id', input.inboundMessageId);
    }
  } catch (logError) {
    console.error('[text-order-flow] failed to record error_detail:', logError);
  }
}

// Cheap lookup gate only: this never grants priority without catalog parsing.
const QUANTITY_CANDIDATE =
  /\d|\b(?:um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|d[uú]zia)\b/i;

const SETTLED_ORDER_STATUSES = [
  'paid',
  'payment_approved',
  'completed',
  'cancelled',
];

function isGreetingOrNewOrderOpening(text: string): boolean {
  const norm = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  if (!norm) return false;
  if (
    /^(?:oi|ola|opa|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem|td\s+bem|tb(?:\s+com\s+(?:vcs?|voces))?)(?:[,!.\s]+(?:tudo\s+bem|td\s+bem|com\s+(?:vcs?|voces)))*[.!?]*$/.test(
      norm
    )
  ) {
    return true;
  }
  if (/^(?:novo\s+pedido|outro\s+pedido)[.!]*$/.test(norm)) {
    return true;
  }
  return isOrderOpeningWithoutItems(text);
}

async function resolveEffectiveDraftPaymentStatus(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  draft: Partial<OrderDraft>,
  fallbackUpdatedAt?: string | null
): Promise<string | null> {
  const reference =
    draft.paymentReference ||
    (draft.id && draft.version !== undefined
      ? `TEXT-${draft.id}-${draft.version}`
      : '');

  let linkedStatus: string | null = null;
  let linkedCreatedAt: string | null = null;
  if (reference) {
    const { data: linkedOrder, error: linkedError } = await db
      .from('orders')
      .select('status, created_at')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .eq('external_reference', reference)
      .maybeSingle();
    if (linkedError) throw linkedError;
    linkedStatus =
      typeof linkedOrder?.status === 'string' ? linkedOrder.status : null;
    linkedCreatedAt =
      typeof (linkedOrder as { created_at?: unknown } | null)?.created_at ===
      'string'
        ? ((linkedOrder as { created_at: string }).created_at ?? null)
        : null;
  }

  if (
    linkedStatus === 'checkout_processing' ||
    linkedStatus === 'checkout_uncertain' ||
    (linkedStatus && SETTLED_ORDER_STATUSES.includes(linkedStatus))
  ) {
    return linkedStatus;
  }

  // Se um pagamento posterior (ex.: link manual PED-* gerado pelo atendente) já
  // foi quitado após este rascunho/cobrança antiga, o ciclo anterior está encerrado.
  const baselineMs = Date.parse(
    linkedCreatedAt || draft.cartUpdatedAt || fallbackUpdatedAt || ''
  );
  if (Number.isFinite(baselineMs)) {
    try {
      const baseQuery = db
        .from('orders')
        .select('status, created_at')
        .eq('account_id', accountId)
        .eq('contact_id', contactId);
      if (
        typeof (baseQuery as unknown as { in?: unknown }).in === 'function' &&
        typeof (baseQuery as unknown as { order?: unknown }).order ===
          'function'
      ) {
        const { data: latestSettled } = await baseQuery
          .in('status', ['paid', 'payment_approved', 'completed'])
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        const settledStatus =
          typeof latestSettled?.status === 'string'
            ? latestSettled.status
            : null;
        const settledAtMs = Date.parse(
          typeof (latestSettled as { created_at?: unknown } | null)
            ?.created_at === 'string'
            ? (latestSettled as { created_at: string }).created_at
            : ''
        );
        if (
          settledStatus &&
          SETTLED_ORDER_STATUSES.includes(settledStatus) &&
          Number.isFinite(settledAtMs) &&
          settledAtMs > baselineMs
        ) {
          return settledStatus;
        }
      }
    } catch {
      // Mocks parciais de testes unitários sem suporte a .in/.order mantêm linkedStatus
    }
  }

  return linkedStatus;
}

async function handoff(
  context: TextOrderFlowContext,
  reason: HandoffReason = 'order_review',
  summary?: string,
  onMetaAccepted?: () => void,
  suppressWaitingSuffix = false
): Promise<void> {
  await handleConversationHandoff({
    db: context.supabase,
    accountId: context.accountId,
    conversationId: context.conversationId,
    contactId: context.contactRecord.id,
    text: context.inboundText,
    messageId: context.inboundMessageId,
    reason,
    send: async (key, text) => {
      if (summary !== undefined) {
        const body =
          reason === 'technical_error' || suppressWaitingSuffix
            ? summary || text
            : summary
              ? `${summary}\n${text}`
              : text;
        await sendAndRecord(context, key, body, undefined, onMetaAccepted);
      }
    },
  });
  await applyContactTag(context.supabase, context, context.contactRecord.id, TAG_HUMANO);
}

/** Shared by text and native-catalog inbounds before automation or checkout. */
export async function processInboundHandoff(
  ctx: TextOrderFlowContext,
  nativeOrder?: {
    items: Parameters<typeof groundCatalogOrder>[0];
    notes?: string;
  }
): Promise<boolean> {
  const { data: conversation, error } = await ctx.supabase
    .from('conversations')
    .select(
      'ai_autoreply_disabled, last_agent_message_at, bot_order_resumed_at, status'
    )
    .eq('id', ctx.conversationId)
    .eq('account_id', ctx.accountId)
    .maybeSingle();
  if (error) throw error;
  const humanRequested = isHumanRequest(ctx.inboundText);
  const activeHuman = hasActiveHuman(
    conversation?.last_agent_message_at,
    undefined,
    conversation?.bot_order_resumed_at
  );
  if (
    !humanRequested &&
    !conversation?.ai_autoreply_disabled &&
    !activeHuman &&
    conversation?.status !== 'pending'
  )
    return false;
  let orderIntent = false;
  if (
    !humanRequested &&
    (nativeOrder || QUANTITY_CANDIDATE.test(ctx.inboundText))
  ) {
    const [catalog, unavailableCatalog] = await Promise.all([
      loadOrderCatalog(ctx.supabase, ctx.accountId),
      loadUnavailableMenuEntries(ctx.supabase, ctx.accountId),
    ]);
    const accountCatalog = [...catalog, ...unavailableCatalog];
    if (nativeOrder) {
      try {
        // Notes stay on the original inbound/flow for review. Validate the lines
        // against the account catalog (active + paused) here so a cart containing
        // a paused flavor reaches the flow engine to inform the customer which
        // item is out of stock; checkout still validates active items only.
        groundCatalogOrder(nativeOrder.items, accountCatalog);
        orderIntent = true;
      } catch {
        // Invalid cart follows the existing persisted handoff policy.
      }
    } else
      orderIntent = hasValidatedQuantifiedOrderIntent(
        newOrderText(ctx.inboundText),
        accountCatalog
      );
  }
  return handleConversationHandoff({
    db: ctx.supabase,
    accountId: ctx.accountId,
    conversationId: ctx.conversationId,
    contactId: ctx.contactRecord.id,
    text: ctx.inboundText,
    messageId: ctx.inboundMessageId,
    send: async (key, text) => {
      // Do not interrupt an active live human conversation with a robotic
      // "Um atendente já vai te responder." notice unless the customer
      // explicitly asked for a human attendant.
      if (activeHuman && !humanRequested) return;
      await sendAndRecord(ctx, key, text);
    },
    orderIntent,
  });
}

async function saveDraft(
  ctx: TextOrderFlowContext,
  draft: OrderDraft,
  release = false
): Promise<void> {
  const { data, error } = await ctx.supabase
    .from('order_drafts')
    .update({
      state: draft,
      ...(release ? { processing_message_id: null } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('account_id', ctx.accountId)
    .eq('conversation_id', ctx.conversationId)
    .eq('processing_message_id', ctx.inboundMessageId)
    .select('id')
    .single();
  if (error || !data)
    throw new Error(error?.message || 'Order turn lost its durable claim');
}

/** At-most-once outbound effect. Ambiguous sends remain reserved for reconciliation. */
async function sendAndRecord(
  ctx: TextOrderFlowContext,
  effectKey: string,
  text: string,
  paymentUrl?: string,
  onOutboundAttempted?: () => void
): Promise<void> {
  const db = ctx.supabase;
  const { error: claimError } = await db.from('order_message_outbox').insert({
    account_id: ctx.accountId,
    conversation_id: ctx.conversationId,
    effect_key: effectKey,
    status: 'sending',
    payload: { text, paymentUrl },
  });
  if (claimError?.code === '23505') return;
  if (claimError) throw claimError;
  onOutboundAttempted?.();
  try {
    let record: {
      messageId: string;
      contentType: string;
      formattedText: string;
      interactivePayload?: unknown;
    };
    if (paymentUrl)
      record = await sendWhatsAppPaymentMessage({
        phoneNumberId: ctx.phoneNumberId,
        accessToken: ctx.accessToken,
        toPhone: ctx.senderPhone,
        bodyText: text,
        buttonUrl: paymentUrl,
        buttonText: '💳 Pagar Agora',
        lastCustomerMessageAt: ctx.inboundTimestamp,
      });
    else {
      const age = Date.now() - Date.parse(ctx.inboundTimestamp);
      if (!Number.isFinite(age) || age < 0 || age >= 24 * 60 * 60 * 1000)
        throw new Error(
          'Janela de atendimento encerrada; é necessário um template aprovado.'
        );
      const result = await sendTextMessage({
        phoneNumberId: ctx.phoneNumberId,
        accessToken: ctx.accessToken,
        to: ctx.senderPhone,
        text,
      });
      if (!result.messageId)
        throw new Error(
          'Envio sem confirmação da Meta; não repetir automaticamente.'
        );
      record = {
        messageId: result.messageId,
        contentType: 'text',
        formattedText: text,
      };
    }
    // Save the receipt first: DB failure afterwards must never repeat an accepted Meta send.
    const { error: receiptError } = await db
      .from('order_message_outbox')
      .update({ status: 'sent', message_id: record.messageId, payload: record })
      .eq('account_id', ctx.accountId)
      .eq('effect_key', effectKey);
    if (receiptError) throw receiptError;
    const { error: messageError } = await db.from('messages').insert({
      conversation_id: ctx.conversationId,
      sender_type: 'bot',
      content_type: record.contentType,
      content_text: record.formattedText,
      interactive_payload: record.interactivePayload ?? null,
      message_id: record.messageId,
      status: 'sent',
    });
    if (messageError) throw messageError;
  } catch (error) {
    await db
      .from('order_message_outbox')
      .update({ status: 'uncertain' })
      .eq('account_id', ctx.accountId)
      .eq('effect_key', effectKey);
    throw error;
  }
}

async function completeTurn(
  ctx: TextOrderFlowContext,
  draft: OrderDraft
): Promise<void> {
  const { error } = await ctx.supabase
    .from('order_inbound_events')
    .update({ status: 'completed' })
    .eq('account_id', ctx.accountId)
    .eq('meta_message_id', ctx.inboundMessageId);
  if (error) throw error;
  await saveDraft(ctx, draft, true);
}

async function resendExistingPayment(
  ctx: TextOrderFlowContext,
  draft: OrderDraft
): Promise<void> {
  const reference =
    draft.paymentReference || `TEXT-${draft.id}-${draft.version}`;
  const { data: order, error } = await ctx.supabase
    .from('orders')
    .select(
      'id, account_id, contact_id, preference_id, external_reference, total, payment_url, status'
    )
    .eq('account_id', ctx.accountId)
    .eq('contact_id', ctx.contactRecord.id)
    .eq('external_reference', reference)
    .maybeSingle();
  if (
    error ||
    !order?.id ||
    order.account_id !== ctx.accountId ||
    order.contact_id !== ctx.contactRecord.id ||
    order.external_reference !== reference ||
    !order.preference_id ||
    !order.payment_url ||
    order.status !== 'pending' ||
    exactBrlCents(order.total) === null ||
    exactBrlCents(order.total) !== exactBrlCents(draft.total)
  )
    throw new Error(
      'Pedido existente não validado; um atendente deve reconciliar o pagamento.'
    );
  const binding = await ctx.supabase
    .from('orders')
    .select('id, account_id')
    .eq('preference_id', order.preference_id)
    .maybeSingle();
  if (
    binding.error ||
    binding.data?.id !== order.id ||
    binding.data?.account_id !== ctx.accountId
  )
    throw new Error('Vínculo do pagamento existente inválido ou ambíguo.');
  const url = await getExistingPaymentLink(order);
  await sendAndRecord(
    ctx,
    `payment-resend:${ctx.inboundMessageId}`,
    `La Empanadas — Pedido ${order.id}\nTotal: R$ ${draft.total.toFixed(2).replace('.', ',')}\nEste é o mesmo pagamento do seu pedido.\nPara obter o Pix Copia e Cola, escolha Pix no checkout.`,
    url
  );
}

export async function processFreeTextOrderInbound(
  ctx: TextOrderFlowContext
): Promise<TextOrderFlowResult> {
  const db = ctx.supabase;
  let ownsTurn = false;
  let catalogRunOwnsTurn = false;
  let outboundAcceptedInTurn = false;
  let checkoutAttemptedInTurn = false;
  const markOutboundAccepted = () => {
    outboundAcceptedInTurn = true;
  };
  try {
    const priorEvent = await db
      .from('order_inbound_events')
      .select('status')
      .eq('account_id', ctx.accountId)
      .eq('meta_message_id', ctx.inboundMessageId)
      .maybeSingle();
    if (priorEvent.error) throw priorEvent.error;
    if (priorEvent.data) return { handled: true, outcome: 'duplicate' };
    if (await processInboundHandoff(ctx))
      return { handled: true, outcome: 'needs_human' };
    if (/^continuar com o bot[.!?]*$/i.test(ctx.inboundText.trim())) {
      await sendAndRecord(
        ctx,
        `resume:${ctx.inboundMessageId}`,
        'Voltei! Posso ajudar com seu pedido. Nenhuma cobrança foi criada.',
        undefined,
        markOutboundAccepted
      );
      return { handled: true, outcome: 'bot_resumed' };
    }
    const { data: existing, error: readError } = await db
      .from('order_drafts')
      .select('state, updated_at')
      .eq('account_id', ctx.accountId)
      .eq('conversation_id', ctx.conversationId)
      .maybeSingle();
    if (readError) throw readError;
    const existingState = existing?.state as Partial<OrderDraft> | undefined;
    const hasActiveDraft = Boolean(
      existingState &&
        ((Array.isArray(existingState.items) && existingState.items.length > 0) ||
          (Array.isArray(existingState.unresolved) &&
            existingState.unresolved.length > 0) ||
          existingState.stage === 'payment_created' ||
          Boolean(existingState.deliveryAddress))
    );
    const repeatRequested = isRepeatOrderIntent(ctx.inboundText);
    if (
      existingState?.stage === 'payment_created' &&
      !repeatRequested &&
      !hasOrderIntent(ctx.inboundText) &&
      isGreetingOrNewOrderOpening(ctx.inboundText)
    ) {
      const settledCheck = await resolveEffectiveDraftPaymentStatus(
        db,
        ctx.accountId,
        ctx.contactRecord.id,
        existingState,
        existing?.updated_at ?? null
      );
      if (settledCheck && SETTLED_ORDER_STATUSES.includes(settledCheck)) {
        return { handled: false };
      }
    }
    const storeSettings = await loadMenuStoreSettings(db, ctx.accountId);
    const storeOpen = isWhatsAppOrderingOpen(storeSettings);
    if (
      !storeOpen &&
      existingState?.stage !== 'payment_created' &&
      existingState?.stage !== 'awaiting_restaurant'
    ) {
      let isOrderAttemptWhilePaused =
        isSiteOrderMessage(ctx.inboundText) ||
        repeatRequested ||
        hasOrderIntent(ctx.inboundText) ||
        hasActiveDraft;

      if (!isOrderAttemptWhilePaused && QUANTITY_CANDIDATE.test(ctx.inboundText)) {
        const [activeEntries, pausedEntries] = await Promise.all([
          loadOrderCatalog(db, ctx.accountId),
          loadUnavailableMenuEntries(db, ctx.accountId),
        ]);
        isOrderAttemptWhilePaused = hasValidatedQuantifiedOrderIntent(
          newOrderText(ctx.inboundText),
          [...activeEntries, ...pausedEntries]
        );
      }

      if (!isOrderAttemptWhilePaused) {
        return { handled: false };
      }

      await sendAndRecord(
        ctx,
        `store-paused:${ctx.inboundMessageId}`,
        formatStorePausedCustomerNotice(storeSettings),
        undefined,
        markOutboundAccepted
      );
      return { handled: true, outcome: 'store_paused' };
    }
    if (
      !hasActiveDraft &&
      !repeatRequested &&
      !hasOrderIntent(ctx.inboundText) &&
      (!QUANTITY_CANDIDATE.test(ctx.inboundText) ||
        !hasValidatedQuantifiedOrderIntent(newOrderText(ctx.inboundText), [
          ...(await loadOrderCatalog(db, ctx.accountId)),
          ...(await loadUnavailableMenuEntries(db, ctx.accountId)),
        ]))
    )
      return { handled: false };
    if (!ctx.inboundMessageId)
      throw new Error('Missing inbound Meta message ID');
    const { data: activeFlow, error: flowError } = await db
      .from('flow_runs')
      .select(
        'id, account_id, flow_id, user_id, contact_id, conversation_id, status, current_node_key, consent_revision, vars'
      )
      .eq('account_id', ctx.accountId)
      .eq('conversation_id', ctx.conversationId)
      .eq('status', 'active')
      .maybeSingle();
    if (flowError) throw flowError;
    const catalogOwnsTurn = activeFlow && Array.isArray(activeFlow.vars?.itens);
    catalogRunOwnsTurn = Boolean(catalogOwnsTurn);
    // The new catalog run owns delivery/address/confirmation replies even when
    // an old text draft remains persisted (including payment_created).
    if (catalogOwnsTurn && !hasOrderIntent(ctx.inboundText))
      return { handled: false };

    // Do not steal item corrections from an active catalog order into a new text draft.
    // The original cart remains intact; an attendant reviews the persisted inbound change.
    if (catalogOwnsTurn) {
      await correctFlowCheckout(db, activeFlow, ctx.inboundText);
      await sendAndRecord(
        ctx,
        `turn:${ctx.inboundMessageId}`,
        'Sua alteração foi preservada para revisão. Se o checkout já iniciou, um atendente reconciliará o pedido e o pagamento; não presumimos cancelamento.',
        undefined,
        markOutboundAccepted
      );
      return { handled: true, outcome: 'needs_human' };
    }

    if (ctx.deferToAiAttendant) {
      const normalizedInbound = ctx.inboundText
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim();
      const isExplicitConfirmation =
        /^(?:confirmo(?: o pedido)?|confirmar pedido|sim)[.!?]*$/.test(
          normalizedInbound
        );
      const mustHandleDeterministically =
        isSiteOrderMessage(ctx.inboundText) ||
        existingState?.stage === 'payment_created' ||
        existingState?.stage === 'awaiting_restaurant' ||
        (existingState?.stage === 'awaiting_confirmation' &&
          isExplicitConfirmation) ||
        (existingState?.stage === 'needs_human' &&
          Array.isArray(existingState.items) &&
          existingState.items.length > 0);
      if (!mustHandleDeterministically) {
        return { handled: false };
      }
    }
    const { data: claim, error: claimError } = await db.rpc(
      'claim_order_turn',
      {
        p_account_id: ctx.accountId,
        p_conversation_id: ctx.conversationId,
        p_contact_id: ctx.contactRecord.id,
        p_message_id: ctx.inboundMessageId,
        p_text: ctx.inboundText,
      }
    );
    if (claimError) throw claimError;
    if (claim?.outcome === 'duplicate')
      return { handled: true, outcome: 'duplicate' };
    if (claim?.outcome !== 'claimed') {
      const busyMessage =
        'Outro turno está em processamento; atendimento necessário.';
      console.error('[text-order-flow] busy turn technical_error:', {
        accountId: ctx.accountId,
        conversationId: ctx.conversationId,
        inboundMessageId: ctx.inboundMessageId,
      });
      await db
        .from('order_inbound_events')
        .update({ error_detail: busyMessage })
        .eq('account_id', ctx.accountId)
        .eq('meta_message_id', ctx.inboundMessageId);
      await handoff(
        ctx,
        'technical_error',
        TECHNICAL_ERROR_CUSTOMER_NOTICE,
        markOutboundAccepted
      );
      return {
        handled: true,
        outcome: 'needs_human',
        error: busyMessage,
      };
    }
    ownsTurn = true;
    const initial: OrderDraft = {
      id: claim.id,
      version: 0,
      items: [],
      unresolved: [],
      stage: 'collecting',
      total: 0,
    };
    let previous = claim.state?.id ? (claim.state as OrderDraft) : initial;

    // LÓGICA DE RECOMPRA: Se o cliente pediu "o mesmo de sempre" / repetir pedido
    if (repeatRequested && (previous.items.length === 0 || previous.stage === 'payment_created')) {
      const lastOrder = await getCustomerLastOrder(
        db,
        ctx.accountId,
        ctx.contactRecord.id
      );
      if (lastOrder && (lastOrder.items.length > 0 || lastOrder.itemsSummary)) {
        const catalog = await loadOrderCatalog(db, ctx.accountId);
        const unavailableCatalog = await loadUnavailableMenuEntries(
          db,
          ctx.accountId
        );
        const reorder = rebuildOrderFromLastOrder(
          lastOrder,
          catalog,
          unavailableCatalog
        );

        if (!reorder.ok) {
          if (reorder.reason === 'item_paused') {
            const altText = reorder.availableAlternatives?.length
              ? ` Sabores disponíveis no momento: ${reorder.availableAlternatives.join(', ')}.`
              : '';
            const msg = `O sabor ${reorder.item} do seu pedido anterior está pausado no momento.${altText}\nGostaria de trocar por outro sabor ou fazer um novo pedido?`;
            await sendAndRecord(
              ctx,
              `reorder-paused:${ctx.inboundMessageId}`,
              msg,
              undefined,
              markOutboundAccepted
            );
            await completeTurn(ctx, previous);
            return { handled: true, outcome: 'unavailable_items' };
          }
          const cleanSummary =
            formatOrderSummary(
              lastOrder.items.length > 0 ? lastOrder.items : lastOrder.itemsSummary,
              catalog
            ) || lastOrder.itemsSummary;
          const msg = cleanSummary
            ? `Seu último pedido foi: ${cleanSummary}.\nO que você gostaria de pedir hoje?`
            : 'O que você gostaria de pedir hoje?';
          await sendAndRecord(
            ctx,
            `reorder-missing:${ctx.inboundMessageId}`,
            msg,
            undefined,
            markOutboundAccepted
          );
          await completeTurn(ctx, previous);
          return { handled: true, outcome: 'unavailable_items' };
        }

        // Reordenação aprovada: monta rascunho com preços atuais recalculados e endereço salvo
        const reorderedDraft: OrderDraft = {
          id: previous.id || claim.id,
          version: (previous.version || 0) + 1,
          items: reorder.items,
          unresolved: [],
          stage:
            reorder.deliveryKind === 'retirada' || reorder.deliveryAddress
              ? 'awaiting_confirmation'
              : 'awaiting_address',
          deliveryKind: reorder.deliveryKind,
          deliveryAddress: reorder.deliveryAddress,
          total: reorder.total,
        };
        await saveDraft(ctx, reorderedDraft);
        const modalText =
          reorder.deliveryKind === 'retirada'
            ? 'Modalidade: Retirada no balcão'
            : `Entrega no endereço: ${reorder.deliveryAddress}`;
        const reply = `Montei seu pedido com o mesmo de sempre!\n\n${reorder.summary}\nTotal: R$ ${reorder.total.toFixed(2).replace('.', ',')} (Frete GRÁTIS)\n${modalText}\n\nResponda CONFIRMO O PEDIDO para finalizar e receber o link de pagamento.`;
        await sendAndRecord(
          ctx,
          `reorder-ok:${ctx.inboundMessageId}`,
          reply,
          undefined,
          markOutboundAccepted
        );
        await completeTurn(ctx, reorderedDraft);
        return { handled: true, outcome: 'confirmation_requested' };
      }
    }
    if (
      previous.items.length &&
      hasOrderIntent(newOrderText(ctx.inboundText))
    ) {
      const effectiveStatus = await resolveEffectiveDraftPaymentStatus(
        db,
        ctx.accountId,
        ctx.contactRecord.id,
        previous,
        existing?.updated_at ?? null
      );
      const activity = Date.parse(
        (previous as OrderDraft & { cartUpdatedAt?: string }).cartUpdatedAt ||
          existing?.updated_at ||
          ''
      );
      if (
        shouldStartNewDraft(
          previous,
          ctx.inboundText,
          effectiveStatus,
          activity
        )
      ) {
        const rotated = await db.rpc('rotate_order_draft', {
          p_account_id: ctx.accountId,
          p_conversation_id: ctx.conversationId,
          p_message_id: ctx.inboundMessageId,
          p_snapshot: previous,
          p_explicit_new: isExplicitNewOrder(ctx.inboundText),
        });
        if (rotated.error || !rotated.data?.id)
          throw new Error(rotated.error?.message || 'Draft rotation failed');
        previous = rotated.data as OrderDraft;
      }
    }
    if (previous.stage === 'payment_created') {
      const faq = classifyFaq(ctx.inboundText);
      if (faq) {
        const response = faqResponse(faq, ctx.inboundText);
        await sendAndRecord(
          ctx,
          `faq:${ctx.inboundMessageId}`,
          response.text,
          undefined,
          markOutboundAccepted
        );
        // Unknown store policy is not permission to change the order or lift
        // review. Known FAQs only complete this turn with the frozen draft.
        if (response.needsHandoff) await handoff(ctx, 'payment_review');
        await completeTurn(ctx, previous);
        return {
          handled: true,
          outcome: response.needsHandoff ? 'needs_human' : 'faq_answered',
        };
      }
      const text = ctx.inboundText
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .replace(/[.!?]+$/, '')
        .trim();
      const resend =
        /^(?:(?:por favor|pode|poderia)\s+)?(?:reenvie|reenviar|reenvia|manda|mande|envia|envie)\s+(?:o\s+)?(?:link(?:\s+de\s+pagamento)?|pagamento|botao(?:\s+de\s+pagamento)?)(?:\s+(?:de novo|novamente))?(?:\s+por favor)?$/.test(
          text
        );
      const acknowledgement =
        /^(?:ok|okay|sim|certo|beleza|obrigado|obrigada|valeu|entendi)$/.test(
          text
        );
      if (resend) await resendExistingPayment(ctx, previous);
      else if (!acknowledgement) {
        await handoff(
          ctx,
          'payment_review',
          advanceOrderDraft(previous, ctx.inboundText, []).reply
        );
      }
      await completeTurn(ctx, previous);
      return {
        handled: true,
        outcome: resend
          ? 'payment_resent'
          : acknowledgement
            ? 'payment_already_created'
            : 'needs_human',
      };
    }
    const catalog = await loadOrderCatalog(db, ctx.accountId);
    const unavailableCatalog = await loadUnavailableMenuEntries(
      db,
      ctx.accountId
    );
    const savedAddress = await getSavedCustomerAddress(
      db,
      ctx.accountId,
      ctx.contactRecord.id
    );
    const transition = advanceOrderDraft(
      previous,
      newOrderText(ctx.inboundText),
      catalog,
      savedAddress,
      unavailableCatalog
    );
    const draft = transition.draft;
    if (
      JSON.stringify(previous.items) !== JSON.stringify(draft.items) ||
      previous.deliveryAddress !== draft.deliveryAddress ||
      previous.deliveryKind !== draft.deliveryKind
    )
      (draft as OrderDraft & { cartUpdatedAt: string }).cartUpdatedAt =
        new Date().toISOString();
    else if (!(draft as OrderDraft & { cartUpdatedAt?: string }).cartUpdatedAt)
      (draft as OrderDraft & { cartUpdatedAt: string }).cartUpdatedAt =
        existing?.updated_at || new Date().toISOString();
    await saveDraft(ctx, draft);
    const customerName = ctx.contactRecord.name || ctx.contactName || 'Cliente';
    const resolvedDeliveryKind = draft.deliveryKind ?? 'delivery';
    await saveContactOrderFields(db, ctx.accountId, ctx.contactRecord.id, {
      itens: formatOrderSummary(draft.items),
      endereco:
        resolvedDeliveryKind !== 'retirada' &&
        isCompleteDeliveryAddress(draft.deliveryAddress || '')
          ? draft.deliveryAddress
          : undefined,
      nomeCliente: customerName,
    });
    if (transition.checkout && ctx.requireRestaurantConfirmation) {
      draft.stage = 'awaiting_restaurant';
      await saveDraft(ctx, draft);
      const itemsList = orderSummary(draft);
      const modalLine =
        resolvedDeliveryKind === 'retirada'
          ? `🛍️ *Modalidade:* Retirada na loja (${STORE_PICKUP_ADDRESS})`
          : `🚚 *Entrega:* GRÁTIS\n📍 *Endereço:* ${draft.deliveryAddress}`;
      const awaitingKitchenMsg =
        `✅ *Pedido anotado!*\n` +
        `${itemsList}\n` +
        `${modalLine}\n` +
        `💵 *Total: R$ ${draft.total.toFixed(2).replace('.', ',')}*\n\n` +
        `⏳ *Só um instante!* Vamos confirmar na cozinha se todos os sabores escolhidos ainda estão disponíveis e já enviamos por aqui o *Botão Seguro do Mercado Pago* (Cartão ou Pix Copia e Cola) e nossa *Chave Pix*!\n\n` +
        (resolvedDeliveryKind === 'retirada'
          ? '🔒 _Você poderá pagar online com segurança pelo Mercado Pago/Pix ou na retirada._'
          : DELIVERY_PAYMENT_POLICY_SHORT);
      await sendAndRecord(
        ctx,
        `awaiting-kitchen:${ctx.inboundMessageId}`,
        awaitingKitchenMsg,
        undefined,
        markOutboundAccepted
      );
      await handoff(ctx, 'order_review');
      await completeTurn(ctx, draft);
      return {
        handled: true,
        outcome: 'awaiting_restaurant_confirmation',
      };
    }
    if (transition.checkout) {
      checkoutAttemptedInTurn = true;
      const reference = `TEXT-${draft.id}-${draft.version}`;
      const result = await createOrderWithMercadoPago(
        { accountId: ctx.accountId, userId: ctx.userId },
        {
          contactId: ctx.contactRecord.id,
          customerName,
          deliveryKind: resolvedDeliveryKind,
          deliveryAddress:
            resolvedDeliveryKind === 'retirada'
              ? undefined
              : draft.deliveryAddress,
          items: draft.items.map((item) => ({
            id: item.id,
            title: item.title,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            description: item.notes,
            requestedText: item.requestedText,
          })),
          conversationId: ctx.conversationId,
          payerPhone: ctx.senderPhone,
          externalReference: reference,
        }
      );
      if (!result.ok || !result.link_mercado_pago)
        throw new Error(
          result.error || 'Falha ao criar pagamento; atendimento necessário.'
        );
      draft.stage = 'payment_created';
      if (result.externalReference)
        draft.paymentReference = result.externalReference;
      await saveDraft(ctx, draft);
      await sendAndRecord(
        ctx,
        `payment:${reference}`,
        buildSafePaymentMessageBody({
          header: `🫔 *La Empanadas — Pedido ${result.orderId || result.dealId || draft.id}*`,
          itemsSummary: orderSummary(draft),
          totalFormatted: `R$ ${draft.total.toFixed(2).replace('.', ',')}`,
          deliveryKind: resolvedDeliveryKind,
          deliveryAddress: draft.deliveryAddress,
        }),
        result.link_mercado_pago,
        markOutboundAccepted
      );
    } else {
      const reply =
        draft.stage === 'awaiting_address' &&
        draft.deliveryKind !== 'retirada' &&
        savedAddress
          ? `${transition.reply}\nOu responda SIM para usar o endereço cadastrado: ${savedAddress}`
          : transition.reply;
      if (draft.stage === 'needs_human' || draft.stage === 'payment_created')
        await handoff(ctx, 'order_review', reply, markOutboundAccepted);
      else
        await sendAndRecord(
          ctx,
          `turn:${ctx.inboundMessageId}`,
          reply,
          undefined,
          markOutboundAccepted
        );
    }
    await completeTurn(ctx, draft);
    return {
      handled: true,
      outcome: transition.checkout
        ? 'order_created'
        : draft.stage === 'needs_human' || draft.stage === 'payment_created'
          ? 'needs_human'
          : draft.stage === 'collecting'
            ? 'unavailable_items'
            : draft.stage === 'awaiting_address'
              ? 'address_requested'
              : 'confirmation_requested',
    };
  } catch (error) {
    const message = extractErrorMessage(error);
    console.error('[text-order-flow] technical_error:', {
      accountId: ctx.accountId,
      conversationId: ctx.conversationId,
      inboundMessageId: ctx.inboundMessageId,
      error: message,
    });
    // Only release the durable draft lock when no external side effect (Meta
    // send or payment checkout) was attempted; otherwise keep locked for
    // human reconciliation.
    if (ownsTurn && !outboundAcceptedInTurn && !checkoutAttemptedInTurn) {
      try {
        await db
          .from('order_drafts')
          .update({
            processing_message_id: null,
            updated_at: new Date().toISOString(),
          })
          .eq('account_id', ctx.accountId)
          .eq('conversation_id', ctx.conversationId)
          .eq('processing_message_id', ctx.inboundMessageId);
      } catch (releaseError) {
        console.error(
          '[text-order-flow] failed to release turn lock:',
          releaseError
        );
      }
    }
    // Fail closed: no LLM/legacy payment fallback and no automatic uncertain-effect retry.
    await recordOrderInboundError(db, {
      accountId: ctx.accountId,
      conversationId: ctx.conversationId,
      inboundMessageId: ctx.inboundMessageId,
      inboundText: ctx.inboundText,
      ownsTurn,
      error,
    });
    try {
      // Catalog ownership is exclusively changed by the consent RPC. A failed
      // RPC/notice must not let this stale text worker hand off a newer run.
      if (!catalogRunOwnsTurn) {
        await handoff(
          ctx,
          'technical_error',
          outboundAcceptedInTurn ? undefined : TECHNICAL_ERROR_CUSTOMER_NOTICE
        );
      }
    } catch (handoffError) {
      console.error(
        '[text-order-flow] handoff persistence failed',
        handoffError
      );
    }
    return {
      handled: true,
      outcome: 'needs_human',
      error: message,
    };
  }
}
