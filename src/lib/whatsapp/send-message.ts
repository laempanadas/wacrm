import type { SupabaseClient } from '@supabase/supabase-js';
import {
  sendTextMessage,
  sendTemplateMessage,
  sendMediaMessage,
  type MediaKind,
} from '@/lib/whatsapp/meta-api';
import { decrypt, encrypt, isLegacyFormat } from '@/lib/whatsapp/encryption';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  sanitizePhoneForMeta,
  isValidE164,
  phoneVariants,
  isRecipientNotAllowedError,
} from '@/lib/whatsapp/phone-utils';
import type { MessageTemplate } from '@/types';
import { isMessageTemplate } from '@/lib/whatsapp/template-row-guard';
import { sessionWindow } from '@/lib/whatsapp/session-window';

export const MEDIA_KINDS = ['image', 'video', 'document', 'audio'] as const;
export const VALID_MESSAGE_TYPES = [
  'text',
  'template',
  ...MEDIA_KINDS,
] as const;

export class SendMessageError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'SendMessageError';
    this.code = code;
    this.status = status;
  }
}

export interface SendMessageParams {
  conversationId: string;
  messageType: string;
  contentText?: string | null;
  mediaUrl?: string | null;
  filename?: string | null;
  templateName?: string | null;
  templateLanguage?: string | null;
  templateParams?: string[];
  templateMessageParams?: unknown;
  replyToMessageId?: string | null;
}

export interface SendMessageResult {
  messageId: string;
  whatsappMessageId: string;
}

export function validateSendMessageParams(params: {
  messageType: string;
  contentText?: string | null;
  mediaUrl?: string | null;
  templateName?: string | null;
}): void {
  const { messageType, contentText, mediaUrl, templateName } = params;

  if (!messageType) {
    throw new SendMessageError('bad_request', 'message_type is required', 400);
  }

  const isMediaKind = (MEDIA_KINDS as readonly string[]).includes(messageType);

  if (!(VALID_MESSAGE_TYPES as readonly string[]).includes(messageType)) {
    throw new SendMessageError(
      'bad_request',
      `Unsupported message_type "${messageType}"`,
      400
    );
  }

  if (messageType === 'text' && !contentText) {
    throw new SendMessageError(
      'bad_request',
      'content_text is required for text messages',
      400
    );
  }

  if (messageType === 'template' && !templateName) {
    throw new SendMessageError(
      'bad_request',
      'template_name is required for template messages',
      400
    );
  }

  if (isMediaKind && !mediaUrl) {
    throw new SendMessageError(
      'bad_request',
      `media_url is required for ${messageType} messages`,
      400
    );
  }

  if (
    isMediaKind &&
    messageType !== 'audio' &&
    typeof contentText === 'string' &&
    contentText.length > 1024
  ) {
    throw new SendMessageError(
      'bad_request',
      'Caption exceeds the 1024-character limit',
      400
    );
  }
}

export async function sendMessageToConversation(
  db: SupabaseClient,
  accountId: string,
  params: SendMessageParams
): Promise<SendMessageResult> {
  const {
    conversationId,
    messageType,
    contentText,
    mediaUrl,
    filename,
    templateName,
    templateLanguage,
    templateParams,
    templateMessageParams,
    replyToMessageId,
  } = params;

  if (!conversationId) {
    throw new SendMessageError(
      'bad_request',
      'conversation_id is required',
      400
    );
  }

  validateSendMessageParams({
    messageType,
    contentText,
    mediaUrl,
    templateName,
  });

  const isMediaKind = (MEDIA_KINDS as readonly string[]).includes(messageType);

  const { data: conversation, error: convError } = await db
    .from('conversations')
    .select('*, contact:contacts(*)')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .single();

  if (convError || !conversation) {
    throw new SendMessageError('not_found', 'Conversation not found', 404);
  }

  if (messageType !== 'template') {
    const { data: lastInbound, error: inboundError } = await db
      .from('messages')
      .select('created_at')
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (inboundError) {
      throw new SendMessageError(
        'db_error',
        'Unable to verify customer session',
        500
      );
    }
    if (sessionWindow(lastInbound?.created_at).expired) {
      throw new SendMessageError(
        'session_expired',
        'The 24-hour customer session has expired. Send an approved template instead.',
        409
      );
    }
  }

  const contact = conversation.contact;
  if (!contact?.phone) {
    throw new SendMessageError(
      'bad_request',
      'Contact phone number not found',
      400
    );
  }

  const sanitizedPhone = sanitizePhoneForMeta(contact.phone);
  if (!isValidE164(sanitizedPhone)) {
    throw new SendMessageError(
      'bad_request',
      'Invalid phone number format',
      400
    );
  }

  const { data: config, error: configError } = await db
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', accountId)
    .single();

  if (configError || !config) {
    throw new SendMessageError(
      'whatsapp_not_configured',
      'WhatsApp not configured. Please set up your WhatsApp integration first.',
      400
    );
  }

  const accessToken = decrypt(config.access_token);

  if (isLegacyFormat(config.access_token)) {
    void db
      .from('whatsapp_config')
      .update({ access_token: encrypt(accessToken) })
      .eq('id', config.id)
      .then(({ error }: { error: { message: string } | null }) => {
        if (error) {
          console.warn(
            '[send-message] access_token GCM upgrade failed:',
            error.message
          );
        }
      });
  }

  let contextMessageId: string | undefined;
  if (replyToMessageId) {
    const { data: parent, error: parentError } = await db
      .from('messages')
      .select('message_id, conversation_id')
      .eq('id', replyToMessageId)
      .eq('conversation_id', conversationId)
      .maybeSingle();

    if (parentError || !parent) {
      throw new SendMessageError(
        'bad_request',
        'reply_to_message_id not found in this conversation',
        400
      );
    }
    if (!parent.message_id) {
      console.warn(
        '[send-message] reply target has no Meta message_id; sending without context'
      );
    } else {
      contextMessageId = parent.message_id;
    }
  }

  let templateRow: MessageTemplate | null = null;
  if (messageType === 'template' && templateName) {
    const { data } = await db
      .from('message_templates')
      .select('*')
      .eq('account_id', accountId)
      .eq('name', templateName)
      .eq('language', templateLanguage || 'en_US')
      .maybeSingle();
    if (data && !isMessageTemplate(data)) {
      throw new SendMessageError(
        'template_malformed',
        'Template row is malformed locally — run "Sync from Meta" in Settings to repair it.',
        500
      );
    }
    templateRow = data ?? null;
  }

  const attempt = async (phone: string): Promise<string> => {
    if (messageType === 'template') {
      const result = await sendTemplateMessage({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        templateName: templateName!,
        language: templateLanguage || 'pt_BR',
        template: templateRow ?? undefined,
        messageParams: templateMessageParams ?? undefined,
        params: templateParams || [],
        contextMessageId,
      });
      return result.messageId;
    }
    if (isMediaKind) {
      const result = await sendMediaMessage({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        kind: messageType as MediaKind,
        link: mediaUrl!,
        caption: contentText || undefined,
        filename: filename || undefined,
        contextMessageId,
      });
      return result.messageId;
    }
    const result = await sendTextMessage({
      phoneNumberId: config.phone_number_id,
      accessToken,
      to: phone,
      text: contentText!,
      contextMessageId,
    });
    return result.messageId;
  };

  let waMessageId = '';
  let workingPhone = sanitizedPhone;
  try {
    const variants = phoneVariants(sanitizedPhone);
    let lastError: unknown = null;

    for (const variant of variants) {
      try {
        waMessageId = await attempt(variant);
        workingPhone = variant;
        lastError = null;
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!isRecipientNotAllowedError(message)) {
          throw err;
        }
        lastError = err;
        console.warn(
          `[send-message] variant "${variant}" rejected by Meta, trying next…`
        );
      }
    }

    if (lastError) throw lastError;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unknown Meta API error';
    console.error('[send-message] Meta send failed for all variants:', message);
    throw new SendMessageError('meta_error', `Meta API error: ${message}`, 502);
  }

  if (workingPhone !== sanitizedPhone) {
    console.log(
      `[send-message] Auto-corrected contact phone: ${sanitizedPhone} → ${workingPhone}`
    );
    await db
      .from('contacts')
      .update({ phone: workingPhone })
      .eq('id', contact.id);
  }

  const { data: messageRecord, error: msgError } = await db
    .from('messages')
    .insert({
      conversation_id: conversationId,
      sender_type: 'agent',
      content_type: messageType,
      content_text: contentText || null,
      media_url: mediaUrl || null,
      template_name: templateName || null,
      message_id: waMessageId,
      status: 'sent',
      reply_to_message_id: replyToMessageId || null,
    })
    .select()
    .single();

  if (msgError) {
    console.error('[send-message] error inserting sent message:', msgError);
    throw new SendMessageError(
      'db_error',
      `Message sent to Meta but failed to save to DB: ${msgError.message}`,
      500
    );
  }

  const humanActiveAt = new Date();
  await db
    .from('conversations')
    .update({
      last_message_text: contentText || `[${messageType}]`,
      last_message_at: humanActiveAt.toISOString(),
      updated_at: humanActiveAt.toISOString(),
      last_agent_message_at: humanActiveAt.toISOString(),
      ai_autoreply_disabled: true,
      bot_pause_reason: 'human_active',
      bot_paused_at: humanActiveAt.toISOString(),
      bot_resume_after: new Date(
        humanActiveAt.getTime() + 30 * 60 * 1000
      ).toISOString(),
    })
    .eq('id', conversationId)
    .eq('account_id', accountId);

  try {
    const adminDb = supabaseAdmin();
    const { data: activeRuns } = await adminDb
      .from('flow_runs')
      .select('id, conversation_id, contact_id, vars')
      .eq('account_id', accountId)
      .eq('contact_id', contact.id)
      .eq('status', 'active');

    const { error: pauseErr } = await adminDb
      .from('flow_runs')
      .update({
        status: 'paused_by_agent',
        ended_at: new Date().toISOString(),
        end_reason: 'agent_replied',
      })
      .eq('account_id', accountId)
      .eq('contact_id', contact.id)
      .eq('status', 'active');
    if (pauseErr) {
      console.error('[flows] pause-on-agent-send failed:', pauseErr.message);
    }

    const catalogRun = Array.isArray(activeRuns)
      ? activeRuns.find((r: Record<string, unknown>) => {
          const v = r?.vars as Record<string, unknown> | undefined;
          return (
            v?.catalog_order_version === 1 &&
            Array.isArray(v.itens) &&
            v.itens.length > 0
          );
        })
      : null;

    if (catalogRun) {
      const vars = catalogRun.vars as Record<string, unknown>;
      const rawItems = vars.itens as Array<{
        id?: string;
        title?: string;
        quantity?: number;
        unitPrice?: number;
      }>;
      const targetConvId =
        typeof catalogRun.conversation_id === 'string' &&
        catalogRun.conversation_id
          ? catalogRun.conversation_id
          : conversationId;

      const { data: existingDraft } = await adminDb
        .from('order_drafts')
        .select('id, state, processing_message_id')
        .eq('account_id', accountId)
        .eq('conversation_id', targetConvId)
        .maybeSingle();

      const existingState = existingDraft?.state as
        | { stage?: string }
        | undefined;
      if (
        !existingDraft?.processing_message_id &&
        existingState?.stage !== 'payment_created'
      ) {
        const deliveryKind =
          vars.tipo_entrega === 'retirada' || vars.delivery_type === 'retirada'
            ? ('retirada' as const)
            : ('delivery' as const);
        const deliveryAddress =
          typeof vars.endereco === 'string' && vars.endereco.trim()
            ? vars.endereco.trim()
            : typeof vars.address === 'string' && vars.address.trim()
              ? vars.address.trim()
              : undefined;
        const items = rawItems
          .filter(
            (it) =>
              typeof it?.title === 'string' &&
              Number(it?.quantity) > 0 &&
              Number.isFinite(Number(it?.unitPrice))
          )
          .map((it) => {
            const qty = Math.trunc(Number(it.quantity));
            const unit = Number(it.unitPrice);
            return {
              id: String(it.id || it.title),
              title: String(it.title),
              quantity: qty,
              unitPrice: unit,
              totalPrice: (Math.round(unit * 100) * qty) / 100,
            };
          });
        const total =
          items.reduce((sum, it) => sum + Math.round(it.totalPrice * 100), 0) /
          100;
        const stage =
          vars.pedido_confirmado === 'true'
            ? ('awaiting_restaurant' as const)
            : deliveryKind === 'retirada' || Boolean(deliveryAddress)
              ? ('awaiting_confirmation' as const)
              : ('awaiting_address' as const);
        const notes =
          typeof vars.observacoes === 'string' &&
          vars.observacoes.trim() &&
          vars.observacoes.trim() !== 'Nenhuma'
            ? [vars.observacoes.trim()]
            : [];

        if (items.length > 0) {
          const nowIso = new Date().toISOString();
          const draftPayload = {
            id: String(catalogRun.id),
            version: 1,
            items,
            unresolved: notes,
            stage,
            deliveryKind,
            ...(deliveryAddress ? { deliveryAddress } : {}),
            total,
            cartUpdatedAt: nowIso,
          };
          if (existingDraft?.id) {
            await adminDb
              .from('order_drafts')
              .update({
                contact_id: contact.id,
                state: draftPayload,
                processing_message_id: null,
                updated_at: nowIso,
              })
              .eq('id', existingDraft.id);
          } else {
            await adminDb.from('order_drafts').insert({
              account_id: accountId,
              conversation_id: targetConvId,
              contact_id: contact.id,
              state: draftPayload,
              processing_message_id: null,
              updated_at: nowIso,
            });
          }
        }
      }
    }
  } catch (err) {
    console.error(
      '[flows] pause-on-agent-send threw:',
      err instanceof Error ? err.message : err
    );
  }

  return { messageId: messageRecord.id, whatsappMessageId: waMessageId };
}

// Nova função para confirmação de pagamento via WhatsApp
export async function sendPaymentConfirmationWhatsApp(
  supabase: SupabaseClient, // Passar a instância do Supabase
  accountId: string,
  contactPhone: string,
  orderId: string,
  paymentAmount: number
): Promise<void> {
  const { data: config, error: configError } = await supabase
    .from('whatsapp_config')
    .select('phone_number_id, access_token')
    .eq('account_id', accountId)
    .single();

  if (configError || !config) {
    console.error(
      'Failed to retrieve WhatsApp config for account:',
      accountId,
      configError
    );
    throw new SendMessageError(
      'whatsapp_not_configured',
      'WhatsApp not configured for this account.',
      400
    );
  }

  const accessToken = decrypt(config.access_token);
  const sanitizedPhone = sanitizePhoneForMeta(contactPhone);

  await sendTemplateMessage({
    phoneNumberId: config.phone_number_id,
    accessToken,
    to: sanitizedPhone,
    templateName: 'payment_confirmed_template',
    language: 'pt_BR',
    params: [orderId, paymentAmount.toFixed(2)],
  });
  console.log(
    `[sendPaymentConfirmationWhatsApp] Confirmation template sent to ${contactPhone} for order ${orderId}`
  );
}
