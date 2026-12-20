import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { loadOrderCatalog } from '@/lib/orders/order-catalog';
import {
  missingComboFlavorsCount,
  orderSummary,
  type OrderDraft,
} from '@/lib/orders/order-draft';
import { isCompleteDeliveryAddress } from '@/lib/orders/text-order-parser';
import { createOrderWithMercadoPago } from '@/lib/orders/create-order-with-mercado-pago';
import { createOrderDeal } from '@/lib/orders/create-order';
import {
  STORE_PICKUP_ADDRESS,
  buildSafePaymentMessageBody,
} from '@/lib/orders/delivery-templates';
import { decrypt } from '@/lib/whatsapp/encryption';
import { normalizePhone } from '@/lib/whatsapp/phone-utils';
import { sendTextMessage } from '@/lib/whatsapp/meta-api';
import { sendWhatsAppPaymentMessage } from '@/lib/whatsapp/payment-message';

export async function GET(request: Request) {
  try {
    const ctx = await requireRole('agent');
    const { searchParams } = new URL(request.url);
    const conversationId = searchParams.get('conversationId')?.trim() ?? '';
    if (!conversationId) {
      return NextResponse.json(
        { error: 'conversationId obrigatório.' },
        { status: 400 }
      );
    }

    const admin = supabaseAdmin();
    const { data: conv } = await admin
      .from('conversations')
      .select('id')
      .eq('account_id', ctx.accountId)
      .eq('id', conversationId)
      .maybeSingle();
    if (!conv) {
      return NextResponse.json(
        { error: 'Conversa não encontrada.' },
        { status: 404 }
      );
    }

    const { data: row, error } = await admin
      .from('order_drafts')
      .select('state, updated_at')
      .eq('account_id', ctx.accountId)
      .eq('conversation_id', conversationId)
      .maybeSingle();
    if (error) throw error;

    const draft = (row?.state as OrderDraft | undefined) ?? null;
    const actionable =
      draft &&
      Array.isArray(draft.items) &&
      draft.items.length > 0 &&
      draft.stage !== 'payment_created';

    return NextResponse.json({
      draft: actionable ? draft : null,
      updatedAt: row?.updated_at ?? null,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('agent');
    const body = (await request.json().catch(() => null)) as {
      conversationId?: unknown;
      mode?: unknown;
    } | null;

    const conversationId =
      typeof body?.conversationId === 'string'
        ? body.conversationId.trim()
        : '';
    const mode =
      body?.mode === 'retirada_balcao' ? 'retirada_balcao' : 'online_payment';

    if (!conversationId) {
      return NextResponse.json(
        { error: 'conversationId obrigatório.' },
        { status: 400 }
      );
    }

    const admin = supabaseAdmin();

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

    const { data: contact, error: contactErr } = await admin
      .from('contacts')
      .select('id, name, phone')
      .eq('account_id', ctx.accountId)
      .eq('id', conversation.contact_id)
      .maybeSingle();
    if (contactErr) throw contactErr;
    if (!contact?.phone) {
      return NextResponse.json(
        { error: 'Telefone do cliente não encontrado.' },
        { status: 400 }
      );
    }

    const { data: draftRow, error: draftErr } = await admin
      .from('order_drafts')
      .select('id, state')
      .eq('account_id', ctx.accountId)
      .eq('conversation_id', conversationId)
      .maybeSingle();
    if (draftErr) throw draftErr;

    const draft = (draftRow?.state as OrderDraft | undefined) ?? null;
    if (!draft || !Array.isArray(draft.items) || draft.items.length === 0) {
      return NextResponse.json(
        { error: 'Nenhum rascunho de pedido com itens encontrado nesta conversa.' },
        { status: 400 }
      );
    }
    if (draft.stage === 'payment_created') {
      return NextResponse.json(
        { error: 'O pagamento deste pedido já foi gerado e enviado.' },
        { status: 409 }
      );
    }
    if (Array.isArray(draft.unresolved) && draft.unresolved.length > 0) {
      return NextResponse.json(
        {
          error: `Existem itens ou observações não confirmados neste pedido (${draft.unresolved.join('; ')}). Esclareça com o cliente ou envie a cobrança completa pelo botão Gerar Link.`,
        },
        { status: 409 }
      );
    }
    const missingFlavors = missingComboFlavorsCount(draft);
    if (missingFlavors > 0) {
      return NextResponse.json(
        {
          error: `Faltam ${missingFlavors} sabor(es) para completar o combo antes de gerar o pagamento.`,
        },
        { status: 409 }
      );
    }

    // Revalida preços e disponibilidade no catálogo oficial da conta
    const catalog = await loadOrderCatalog(admin, ctx.accountId);
    const verifiedItems = [];
    for (const item of draft.items) {
      const entry = catalog.find(
        (c) =>
          c.id === item.id ||
          c.nome.toLocaleLowerCase('pt-BR') ===
            item.title.trim().toLocaleLowerCase('pt-BR')
      );
      if (!entry) {
        return NextResponse.json(
          {
            error: `O item "${item.title}" está pausado/indisponível no cardápio. Combine a substituição com o cliente antes de enviar o pagamento.`,
          },
          { status: 409 }
        );
      }
      verifiedItems.push({
        ...item,
        id: entry.id,
        title: entry.nome,
        unitPrice: entry.preco,
        totalPrice: (Math.round(entry.preco * 100) * item.quantity) / 100,
      });
    }

    const recomputedTotal =
      verifiedItems.reduce(
        (sum, item) => sum + Math.round(item.totalPrice * 100),
        0
      ) / 100;
    const resolvedDeliveryKind = draft.deliveryKind ?? 'delivery';
    if (
      resolvedDeliveryKind === 'delivery' &&
      !isCompleteDeliveryAddress(draft.deliveryAddress || '')
    ) {
      return NextResponse.json(
        {
          error:
            'Endereço de entrega incompleto. Peça Rua, Número e Bairro ao cliente antes de enviar o pagamento.',
        },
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
    const customerName = contact.name?.trim() || 'Cliente';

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

    const updatedDraft: OrderDraft = {
      ...draft,
      items: verifiedItems,
      total: recomputedTotal,
      unresolved: [],
    };
    const itemsText = orderSummary(updatedDraft);
    const totalFormatted = `R$ ${recomputedTotal.toFixed(2).replace('.', ',')}`;

    if (mode === 'retirada_balcao' && resolvedDeliveryKind === 'retirada') {
      const deal = await createOrderDeal(
        admin,
        { accountId: ctx.accountId, userId: ctx.userId },
        {
          contactId: contact.id,
          customerName,
          deliveryKind: 'retirada',
          paymentMethod: 'na_retirada',
          total: recomputedTotal,
          paidOnline: false,
          conversationId,
        }
      );

      const confirmText =
        `✅ *Sabores confirmados pela cozinha!*\n` +
        `${itemsText}\n` +
        `🛍️ *Retirada na loja:* ${STORE_PICKUP_ADDRESS}\n` +
        `💵 *Pagamento na retirada: ${totalFormatted}*\n\n` +
        `🥟 Seu pedido já entrou em preparo! Avisamos por aqui assim que estiver pronto.`;

      const sent = await sendTextMessage({
        phoneNumberId: waConfig.phone_number_id,
        accessToken,
        to: toPhone,
        text: confirmText,
      });

      updatedDraft.stage = 'payment_created';
      await admin
        .from('order_drafts')
        .update({
          state: updatedDraft,
          processing_message_id: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', draftRow!.id);

      const { data: insertedMsg } = await admin
        .from('messages')
        .insert({
          conversation_id: conversationId,
          sender_type: 'agent',
          sender_id: ctx.userId,
          content_type: 'text',
          content_text: confirmText,
          message_id: sent.messageId ?? null,
          status: 'sent',
        })
        .select('*')
        .maybeSingle();

      return NextResponse.json({
        ok: true,
        dealId: deal.dealId,
        sentMessage: insertedMsg ?? null,
      });
    }

    const reference =
      draft.paymentReference || `TEXT-${draft.id}-${draft.version}`;
    const effectKey = `restaurant-confirm:${reference}`;

    const { data: existingOutbox } = await admin
      .from('order_message_outbox')
      .select('status')
      .eq('account_id', ctx.accountId)
      .eq('effect_key', effectKey)
      .maybeSingle();
    if (existingOutbox) {
      return NextResponse.json(
        { error: 'Cobrança já disparada para este rascunho; verifique o chat.' },
        { status: 409 }
      );
    }

    const mpResult = await createOrderWithMercadoPago(
      { accountId: ctx.accountId, userId: ctx.userId },
      {
        contactId: contact.id,
        customerName,
        deliveryKind: resolvedDeliveryKind,
        deliveryAddress:
          resolvedDeliveryKind === 'retirada'
            ? undefined
            : draft.deliveryAddress,
        items: verifiedItems.map((it) => ({
          id: it.id,
          title: it.title,
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          description: it.notes,
        })),
        conversationId,
        payerPhone: toPhone,
        externalReference: reference,
      },
      admin
    );

    if (!mpResult.ok || !mpResult.link_mercado_pago) {
      return NextResponse.json(
        {
          error:
            mpResult.error ||
            'Não foi possível gerar o link do Mercado Pago.',
        },
        { status: 502 }
      );
    }

    const bodyText = buildSafePaymentMessageBody({
      header: '✅ *Sabores confirmados pela cozinha!*',
      itemsSummary: itemsText,
      totalFormatted,
      deliveryKind: resolvedDeliveryKind,
      deliveryAddress: draft.deliveryAddress,
    });

    await admin.from('order_message_outbox').insert({
      account_id: ctx.accountId,
      conversation_id: conversationId,
      effect_key: effectKey,
      status: 'sending',
      payload: { text: bodyText, paymentUrl: mpResult.link_mercado_pago },
    });

    let sentRecord: Awaited<ReturnType<typeof sendWhatsAppPaymentMessage>>;
    try {
      sentRecord = await sendWhatsAppPaymentMessage({
        phoneNumberId: waConfig.phone_number_id,
        accessToken,
        toPhone,
        bodyText,
        buttonUrl: mpResult.link_mercado_pago,
        buttonText: '💳 Pagar Agora',
        lastCustomerMessageAt: lastCustomerAt,
      });
      await admin
        .from('order_message_outbox')
        .update({
          status: 'sent',
          message_id: sentRecord.messageId,
          payload: sentRecord,
        })
        .eq('account_id', ctx.accountId)
        .eq('effect_key', effectKey);
    } catch (sendErr) {
      await admin
        .from('order_message_outbox')
        .update({ status: 'uncertain' })
        .eq('account_id', ctx.accountId)
        .eq('effect_key', effectKey);
      throw sendErr;
    }

    updatedDraft.stage = 'payment_created';
    updatedDraft.paymentReference = mpResult.externalReference ?? reference;
    await admin
      .from('order_drafts')
      .update({
        state: updatedDraft,
        processing_message_id: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', draftRow!.id);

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
      orderId: mpResult.orderId,
      dealId: mpResult.dealId,
      paymentUrl: mpResult.link_mercado_pago,
      sentMessage: insertedMsg ?? null,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
