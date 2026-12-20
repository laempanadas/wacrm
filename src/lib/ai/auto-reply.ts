import { supabaseAdmin } from './admin-client';
import { loadAiConfig } from './config';
import { buildConversationContext } from './context';
import { retrieveKnowledge } from './knowledge';
import { generateReply } from './generate';
import { buildSystemPrompt } from './defaults';
import { latestUserMessage } from './query';
import {
  loadCustomerSnapshotForAi,
  loadMenuSummaryForAi,
} from './menu-summary';
import {
  ATTENDANT_TOOLS,
  createAttendantToolExecutor,
} from './attendant-tools';
import { engineSendText, engineSendPayment } from '@/lib/flows/meta-send';
import {
  AI_PAYMENT_CLARIFICATION,
  parseAiTotal,
  resolveAiPayment,
} from './auto-payment';
import { checkZeroTokenMatch, hasOrderIntent } from './fast-path';
import {
  STORE_PICKUP_ADDRESS,
  STORE_PIX_HOLDER,
  STORE_PIX_KEY,
  TEMPLATE_LIMIT_REACHED,
} from '@/lib/orders/delivery-templates';
import {
  handleConversationHandoff,
  hasActiveHuman,
  sendHandoffNotice,
} from '@/lib/whatsapp/handoff';

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string;
  conversationId: string;
  contactId: string;
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string;
  /** Meta inbound message ID for durable turn locking when tools mutate order_drafts. */
  inboundMessageId?: string;
  /** Customer display name from WhatsApp / contacts. */
  contactName?: string;
}

export type AiAutoReplyOutcome =
  | 'sent'
  | 'handoff'
  | 'skipped'
  | 'provider_failed';

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * Eligibility gates (any → silent no-op):
 *   - AI off / auto-reply disabled for the account
 *   - a human agent is assigned AND active (< 30 min since last agent message)
 *     UNLESS customer has been inactive > 4h (configurable)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *   - the per-conversation reply cap is reached
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs
): Promise<AiAutoReplyOutcome> {
  const {
    accountId,
    conversationId,
    contactId,
    configOwnerUserId,
    inboundMessageId,
    contactName,
  } = args;

  let releaseOnError: (() => Promise<void>) | null = null;

  try {
    const db = supabaseAdmin();

    const config = await loadAiConfig(db, accountId);
    if (!config || !config.autoReplyEnabled) {
      console.log(
        '[ai auto-reply] blocked: config missing or auto-reply disabled',
        {
          accountId,
          conversationId,
          hasConfig: !!config,
          autoReplyEnabled: config?.autoReplyEnabled ?? false,
        }
      );
      return 'skipped';
    }

    // Deterministic, user-configured responders win over the LLM — the
    // caller already excludes messages a Flow consumed. Message-level
    // automations (`new_message_received` / `keyword_match`) are
    // dispatched independently for this same inbound and may send their
    // own reply, so if the account has any active one we stand down to
    // avoid double-texting the customer. (Relationship triggers like
    // `first_inbound_message` don't count — they're not per-message
    // auto-responders.)
    const { data: autoResponders } = await db
      .from('automations')
      .select('id')
      .eq('account_id', accountId)
      .eq('is_active', true)
      .in('trigger_type', ['new_message_received', 'keyword_match'])
      .limit(1);
    if (autoResponders && autoResponders.length > 0) {
      console.log('[ai auto-reply] blocked: active message automation', {
        accountId,
        conversationId,
        autoResponderCount: autoResponders.length,
      });
      return 'skipped';
    }

    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select(
        'status, assigned_agent_id, ai_autoreply_disabled, ai_reply_count, last_agent_message_at, bot_order_resumed_at, bot_pause_reason, bot_resume_after'
      )
      .eq('id', conversationId)
      .maybeSingle();
    if (convErr || !conv) {
      console.log('[ai auto-reply] blocked: conversation missing', {
        accountId,
        conversationId,
        convErr: convErr?.message,
      });
      return 'skipped';
    }

    // Closed conversations are intentionally left for a human to reopen
    // when a fresh inbound arrives from the customer.
    if (conv.status === 'closed') {
      console.log('[ai auto-reply] blocked: conversation closed', {
        accountId,
        conversationId,
        status: conv.status,
      });
      return 'skipped';
    }

    if (
      hasActiveHuman(
        conv.last_agent_message_at,
        Date.now(),
        conv.bot_order_resumed_at
      )
    ) {
      return 'skipped';
    }

    // Auto-resume recoverable pauses after 30 minutes (human_active, technical_error,
    // order_review, or non-open-checkout payment_review), while keeping manual,
    // unconfirmed customer_request, and open-checkout payment_review blocked.
    if (conv.ai_autoreply_disabled || conv.status === 'pending') {
      const resumeAtMs = Date.parse(conv.bot_resume_after ?? '');
      const canAutoResume =
        Number.isFinite(resumeAtMs) &&
        resumeAtMs <= Date.now() &&
        conv.bot_pause_reason !== 'manual' &&
        conv.bot_pause_reason !== 'customer_request';

      if (!canAutoResume) {
        return 'skipped';
      }

      const { data: handoffDecision, error: handoffErr } = await db.rpc(
        'handle_conversation_handoff',
        {
          p_account_id: accountId,
          p_conversation_id: conversationId,
          p_contact_id: contactId,
          p_request: false,
          p_reason: conv.bot_pause_reason ?? 'human_active',
          p_resume: false,
          p_new_order: false,
        }
      );

      if (
        handoffErr ||
        !handoffDecision ||
        (handoffDecision as { blocked?: boolean }).blocked !== false
      ) {
        return 'skipped';
      }
    }

    // Cheap early-out; the authoritative cap check is the atomic claim
    // below (this read can race a concurrent inbound).
    if (conv.ai_reply_count >= config.autoReplyMaxPerConversation) {
      console.log('[ai auto-reply] blocked: cap reached', {
        accountId,
        conversationId,
        ai_reply_count: conv.ai_reply_count,
        max: config.autoReplyMaxPerConversation,
      });

      // COST-CAP: Envia apenas o link do cardápio sem consumir tokens da LLM
      // e pausa de forma recuperável (30 min) para nunca travar a conversa para sempre.
      try {
        const { data: limitSent } = await db
          .from('conversations')
          .select('id')
          .eq('id', conversationId)
          .eq('ai_autoreply_disabled', true)
          .maybeSingle();

        if (!limitSent) {
          await engineSendText({
            accountId,
            userId: configOwnerUserId,
            conversationId,
            contactId,
            text: TEMPLATE_LIMIT_REACHED,
          });

          const pausedAt = new Date();
          await db
            .from('conversations')
            .update({
              ai_autoreply_disabled: true,
              status: 'pending',
              bot_pause_reason: 'order_review',
              bot_paused_at: pausedAt.toISOString(),
              bot_resume_after: new Date(
                pausedAt.getTime() + 30 * 60 * 1000
              ).toISOString(),
            })
            .eq('id', conversationId);

          console.log(
            '[ai auto-reply] cost-cap: sent fallback template and set recoverable pause',
            {
              accountId,
              conversationId,
            }
          );
        }
      } catch (err) {
        console.warn(
          '[ai auto-reply] cost-cap: failed to send fallback template:',
          err
        );
      }

      return 'skipped';
    }

    const messages = await buildConversationContext(db, conversationId);
    if (messages.length === 0) {
      console.log('[ai auto-reply] blocked: empty conversation context', {
        accountId,
        conversationId,
      });
      return 'skipped';
    }

    const latestText = latestUserMessage(messages);

    // Ground the reply in live menu availability, customer snapshot & knowledge base.
    const [knowledge, menuSummary, customerSnapshot] = await Promise.all([
      retrieveKnowledge(db, accountId, config, latestText),
      loadMenuSummaryForAi(db, accountId),
      loadCustomerSnapshotForAi(db, accountId, contactId, conversationId),
    ]);
    const groundedKnowledge = [
      menuSummary,
      customerSnapshot,
      ...knowledge,
    ].filter((x): x is string => Boolean(x));

    const toolExecutor = createAttendantToolExecutor({
      db,
      accountId,
      conversationId,
      contactId,
      contactName,
      inboundMessageId,
      inboundText: latestText,
    });
    releaseOnError = toolExecutor.releaseTurnLockIfNeeded;

    const systemPrompt =
      buildSystemPrompt({
        userPrompt: config.systemPrompt,
        mode: 'auto_reply',
        knowledge: groundedKnowledge,
      }) +
      '\n\nAttendant workflow & tools:\n' +
      '- Whenever the customer orders items, removes/changes items, asks for delivery/retirada or provides an address, call `atualizar_rascunho_pedido` so the server calculates exact prices from `menu_items` with frete GRÁTIS (R$ 0,00). Never do price math manually.\n' +
      '- Use `consultar_cardapio` if you need live catalog details or confirmed store policies. Never offer paused/unavailable items and never invent hours, delivery ETA, Pluxee/VR or cash-on-delivery.\n' +
      '- Follow a natural, welcoming 3-step attendant flow: (1) Greeting & flavor/combo selection — welcome the customer warmly and help choose flavors/combos WITHOUT mentioning payment, Pix, or card machines on the initial greeting (unless the customer explicitly asks how to pay); if they order a Combo without naming its flavors, ask which 4 (or 8) flavors they want; (2) Delivery mode & address — show items + subtotal and ask clearly if they prefer ENTREGA (frete GRÁTIS) or RETIRADA no balcão WITHOUT mentioning any street address in the choice prompt (only mention the pickup address ' +
      `${STORE_PICKUP_ADDRESS} AFTER they choose RETIRADA; when asking for a delivery address, ask for Rua, Número e Bairro without using a real street example, and if they already sent Rua + Número only ask for the missing Bairro); (3) Order closing (\`awaiting_confirmation\`) — ONLY once items and address/mode are ready, present the verified summary, frete GRÁTIS, exact total, and the structured payment options (Link Oficial Seguro Mercado Pago — Cartão ou Pix Copia e Cola — or Chave Pix ` +
      `${STORE_PIX_KEY} — ${STORE_PIX_HOLDER}, politely noting that for delivery payment is completed before dispatch because our delivery partner only delivers and does not carry a card machine), and ask the customer to send \`CONFIRMO O PEDIDO\` so the kitchen confirms flavor availability and sends the payment.\n` +
      '- For audio messages without transcription, politely explain you read only text and ask the customer to type their order/question without closing the cart. For image/receipt messages without confirmation, acknowledge receipt and call `transferir_atendente(reason: "payment_review")` if payment verification is needed — never mark payment approved from customer messages or images.\n\n' +
      'Payment control: when an existing confirmed order total (stage=payment_created) is explicitly requested to resend, you may append exactly one [TOTAL:xxx.xx] using positive BRL with two decimal digits and no spaces. Never append [TOTAL:xxx.xx] before the customer confirms an order. This is only a validation request, never authorization or proof of payment. Never invent totals, checkout URLs, items, address or customer consent. For missing items, address or confirmation, ask one clarifying question instead of handing off solely for missing order information. The server alone validates and sends the real payment button.';

    let text: string;
    let handoff: boolean;
    try {
      const generated = await generateReply({
        config,
        systemPrompt,
        messages,
        tools: ATTENDANT_TOOLS,
        onToolCall: toolExecutor.onToolCall,
      });
      text = generated.text;
      handoff = generated.handoff;
    } catch (genErr) {
      await toolExecutor.releaseTurnLockIfNeeded();
      const toolStateOnErr = toolExecutor.getState();
      // Check the entire trailing customer burst so a "Boa noite" sent right
      // after a site/text order never masks `hasOrderIntent` with a greeting.
      let trailingUserBurst = '';
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role !== 'user') break;
        trailingUserBurst = trailingUserBurst
          ? `${messages[i].content}\n${trailingUserBurst}`
          : messages[i].content;
      }
      const fallback = hasOrderIntent(trailingUserBurst)
        ? { matched: false, response: null }
        : checkZeroTokenMatch(latestText);
      const lastAssistantMsg = [...messages]
        .reverse()
        .find((m) => m.role === 'assistant');
      if (
        !toolStateOnErr.draftChanged &&
        fallback.matched &&
        fallback.response
      ) {
        if (
          lastAssistantMsg &&
          lastAssistantMsg.content.trim() === fallback.response.trim()
        ) {
          return 'skipped';
        }
        console.warn(
          '[ai auto-reply] provider failed, using resilient template fallback:',
          genErr instanceof Error ? genErr.message : genErr
        );
        text = fallback.response;
        handoff = false;
      } else {
        console.warn(
          '[ai auto-reply] provider failed:',
          genErr instanceof Error ? genErr.message : genErr
        );
        return 'provider_failed';
      }
    }

    const toolState = toolExecutor.getState();
    const totalControl = parseAiTotal(text);
    const explicitToolHandoff = toolState.handoffRequest;
    const draftNeedsHuman = toolState.draftStage === 'needs_human';

    if (
      explicitToolHandoff ||
      draftNeedsHuman ||
      (totalControl.kind === 'none' && (handoff || !totalControl.text))
    ) {
      await toolExecutor.completeTurnIfClaimed();
      const handoffReason =
        explicitToolHandoff?.reason ??
        (draftNeedsHuman ? 'order_review' : 'order_review');
      const customWaitText =
        totalControl.text && (explicitToolHandoff || draftNeedsHuman)
          ? `${totalControl.text}\nUm atendente já vai te responder.`
          : undefined;
      await handleConversationHandoff({
        db,
        accountId,
        conversationId,
        contactId,
        text: explicitToolHandoff?.summary || latestText,
        messageId: inboundMessageId
          ? `ai:${conversationId}:${inboundMessageId}`
          : `ai:${conversationId}`,
        reason: handoffReason,
        send: (key, notice) =>
          sendHandoffNotice(
            db,
            accountId,
            conversationId,
            key,
            customWaitText ?? notice,
            (body) =>
              engineSendText({
                accountId,
                userId: configOwnerUserId,
                conversationId,
                contactId,
                text: body,
              })
          ),
      });
      return 'handoff';
    }

    // Atomically claim a reply slot: the cap check + increment happen in
    // one UPDATE, so concurrent inbounds can never overshoot the cap.
    const { data: claimed, error: claimErr } = await db.rpc(
      'claim_ai_reply_slot',
      {
        conversation_id: conversationId,
        max_replies: config.autoReplyMaxPerConversation,
      }
    );
    if (claimErr || claimed !== true) {
      await toolExecutor.releaseTurnLockIfNeeded();
      return 'skipped';
    }

    if (totalControl.kind !== 'none') {
      const resolution =
        totalControl.kind === 'valid' && !handoff
          ? await resolveAiPayment(
              db,
              { accountId, conversationId, contactId },
              totalControl.cents
            )
          : { kind: 'clarify' as const, text: AI_PAYMENT_CLARIFICATION };
      if (resolution.kind === 'payment') {
        await engineSendPayment({
          accountId,
          userId: configOwnerUserId,
          conversationId,
          contactId,
          bodyText: `Total: R$ ${(resolution.cents / 100).toFixed(2).replace('.', ',')}\nEste é o mesmo pagamento do seu pedido. Escolha Pix ou cartão no checkout.`,
          buttonUrl: resolution.url,
          buttonText: 'Pagar pedido',
          effectKey: `ai-payment:${conversationId}:${resolution.reference}`,
        });
      } else {
        await engineSendText({
          accountId,
          userId: configOwnerUserId,
          conversationId,
          contactId,
          text: resolution.text,
        });
      }
      await toolExecutor.completeTurnIfClaimed();
      return 'sent';
    }

    await engineSendText({
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
      text,
    });
    await toolExecutor.completeTurnIfClaimed();
    return 'sent';
  } catch (err) {
    if (releaseOnError) await releaseOnError();
    console.error('[ai auto-reply] dispatch failed:', err);
    return 'provider_failed';
  }
}
