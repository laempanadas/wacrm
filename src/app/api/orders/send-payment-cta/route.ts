import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { buildSafePaymentMessageBody } from '@/lib/orders/delivery-templates';
import type { OrderDraft } from '@/lib/orders/order-draft';
import { decrypt } from '@/lib/whatsapp/encryption';
import { normalizePhone } from '@/lib/whatsapp/phone-utils';
import { sendWhatsAppPaymentMessage } from '@/lib/whatsapp/payment-message';
import { resolveOrCreateConversation } from '@/lib/whatsapp/resolve-conversation';

function cleanDeliveryAddress(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/^[*_\s]+|[*_\s]+$/g, '').trim();
  if (!cleaned) return undefined;
  if (/^(?:frete\s+)?gr[aá]tis$/i.test(cleaned)) return undefined;
  if (/^(?:retirada|na loja)$/i.test(cleaned)) return undefined;
  return cleaned;
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('agent');
    const body = (await request.json().catch(() => null)) as {
      conversationId?: unknown;
      contactId?: unknown;
      paymentUrl?: unknown;
      itemsSummary?: unknown;
      deliveryKind?: unknown;
      deliveryAddress?: unknown;
      total?: unknown;
    } | null;

    const paymentUrl =
      typeof body?.paymentUrl === 'string' ? body.paymentUrl.trim() : '';
    const requestedConversationId =
      typeof body?.conversationId === 'string'
        ? body.conversationId.trim()
        : '';
    const requestedContactId =
      typeof body?.contactId === 'string' ? body.contactId.trim() : '';

    if (!paymentUrl || (!requestedConversationId && !requestedContactId)) {
      return NextResponse.json(
        {
          error:
            'paymentUrl e conversationId (ou contactId) são obrigatórios.',
        },
        { status: 400 }
      );
    }

    const admin = supabaseAdmin();

    // Valida que a URL de pagamento pertence a um pedido real desta conta
    const { data: verifiedOrder, error: orderErr } = await admin
      .from('orders')
      .select(
        'id, account_id, contact_id, external_reference, payment_url, total, delivery_kind, delivery_address'
      )
      .eq('account_id', ctx.accountId)
      .eq('payment_url', paymentUrl)
      .maybeSingle();
    if (orderErr) throw orderErr;
    if (!verifiedOrder || !verifiedOrder.payment_url) {
      return NextResponse.json(
        {
          error:
            'Link de pagamento não encontrado ou não pertence a esta conta.',
        },
        { status: 404 }
      );
    }

    let conversationId = requestedConversationId;
    let contactId = requestedContactId;

    if (conversationId) {
      const { data: conversation, error: convErr } = await admin
        .from('conversations')
        .select('id, account_id, contact_id')
        .eq('account_id', ctx.accountId)
        .eq('id', conversationId)
        .maybeSingle();
      if (convErr) throw convErr;
      if (!conversation?.contact_id) {
        return NextResponse.json(
          { error: 'Conversa ou contato não encontrado.' },
          { status: 404 }
        );
      }
      contactId = String(conversation.contact_id);
    } else {
      const { data: contactRow, error: contactLookupErr } = await admin
        .from('contacts')
        .select('id')
        .eq('account_id', ctx.accountId)
        .eq('id', contactId)
        .maybeSingle();
      if (contactLookupErr) throw contactLookupErr;
      if (!contactRow) {
        return NextResponse.json(
          { error: 'Contato não encontrado.' },
          { status: 404 }
        );
      }
      const resolved = await resolveOrCreateConversation(admin, {
        accountId: ctx.accountId,
        userId: ctx.userId,
        contactId,
      });
      conversationId = resolved.conversation.id;
    }

    if (
      verifiedOrder.contact_id &&
      String(verifiedOrder.contact_id) !== contactId
    ) {
      return NextResponse.json(
        {
          error:
            'O link de pagamento pertence a outro contato e não pode ser enviado nesta conversa.',
        },
        { status: 409 }
      );
    }

    const { data: contact, error: contactErr } = await admin
      .from('contacts')
      .select('id, name, phone')
      .eq('account_id', ctx.accountId)
      .eq('id', contactId)
      .maybeSingle();
    if (contactErr) throw contactErr;
    if (!contact?.phone) {
      return NextResponse.json(
        { error: 'Telefone do cliente não encontrado.' },
        { status: 400 }
      );
    }

    const { data: waConfig, error: waErr } = await admin
      .from('whatsapp_config')
      .select('phone_number_id, access_token')
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (waErr) throw waErr;
    if (!waConfig?.phone_number_id || !waConfig.access_token) {
      return NextResponse.json(
        { error: 'WhatsApp da conta não configurado.' },
        { status: 503 }
      );
    }

    const accessToken = decrypt(waConfig.access_token);
    const toPhone = normalizePhone(contact.phone);

    const { data: lastCustomerMsg } = await admin
      .from('messages')
      .select('created_at')
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const lastCustomerAt =
      lastCustomerMsg?.created_at || new Date().toISOString();

    const resolvedTotal = Number(verifiedOrder.total ?? body?.total ?? 0);
    const totalFormatted = `R$ ${resolvedTotal.toFixed(2).replace('.', ',')}`;
    const deliveryKind: 'delivery' | 'retirada' =
      body?.deliveryKind === 'retirada' ||
      verifiedOrder.delivery_kind === 'retirada'
        ? 'retirada'
        : 'delivery';

    const deliveryAddress =
      deliveryKind === 'retirada'
        ? undefined
        : (cleanDeliveryAddress(body?.deliveryAddress) ??
          cleanDeliveryAddress(verifiedOrder.delivery_address));

    const rawItemsSummary =
      typeof body?.itemsSummary === 'string' && body.itemsSummary.trim()
        ? body.itemsSummary.trim()
        : undefined;
    const itemsSummary =
      rawItemsSummary &&
      !/^pedido\s+la\s+empanadas$/i.test(rawItemsSummary)
        ? rawItemsSummary
        : undefined;

    const bodyText = buildSafePaymentMessageBody({
      header: '✅ *Sabores confirmados pela cozinha!*',
      itemsSummary,
      totalFormatted,
      deliveryKind,
      deliveryAddress,
    });

    const sentRecord = await sendWhatsAppPaymentMessage({
      phoneNumberId: waConfig.phone_number_id,
      accessToken,
      toPhone,
      bodyText,
      buttonUrl: String(verifiedOrder.payment_url),
      buttonText: '💳 Pagar Agora',
      lastCustomerMessageAt: lastCustomerAt,
    });

    // Sincroniza eventual rascunho aberto da conversa para apontar para esta cobrança ativa
    const { data: existingDraftRow } = await admin
      .from('order_drafts')
      .select('id, state')
      .eq('account_id', ctx.accountId)
      .eq('conversation_id', conversationId)
      .maybeSingle();

    if (existingDraftRow?.id && existingDraftRow.state) {
      const currentDraft = existingDraftRow.state as OrderDraft;
      const syncedDraft: OrderDraft = {
        ...currentDraft,
        stage: 'payment_created',
        ...(typeof verifiedOrder.external_reference === 'string' &&
        verifiedOrder.external_reference
          ? { paymentReference: verifiedOrder.external_reference }
          : {}),
        ...(deliveryAddress ? { deliveryAddress } : {}),
        deliveryKind,
      };
      await admin
        .from('order_drafts')
        .update({
          state: syncedDraft,
          processing_message_id: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', existingDraftRow.id);
    }

    const nowIso = new Date().toISOString();
    await admin
      .from('conversations')
      .update({
        last_message_text: sentRecord.formattedText,
        last_message_at: nowIso,
        last_agent_message_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', conversationId)
      .eq('account_id', ctx.accountId);

    const { data: insertedMsg } = await admin
      .from('messages')
      .insert({
        conversation_id: conversationId,
        sender_type: 'agent',
        sender_id: ctx.userId,
        content_type: sentRecord.contentType,
        content_text: sentRecord.formattedText,
        interactive_payload: sentRecord.interactivePayload ?? null,
        message_id: sentRecord.messageId,
        status: 'sent',
      })
      .select('*')
      .maybeSingle();

    return NextResponse.json({
      ok: true,
      orderId: verifiedOrder.id,
      paymentUrl: verifiedOrder.payment_url,
      sentMessage: insertedMsg ?? null,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
