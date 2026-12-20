import type { SupabaseClient } from '@supabase/supabase-js';
import type { AiToolCall, AiToolDefinition, AiToolHandler } from './types';
import { loadStructuredCatalogForAi } from './menu-summary';
import { loadOrderCatalog } from '@/lib/orders/order-catalog';
import { loadUnavailableMenuEntries } from '@/lib/orders/unavailable-menu';
import {
  advanceOrderDraft,
  missingComboFlavorsCount,
  orderSummary,
  type OrderDraft,
} from '@/lib/orders/order-draft';
import {
  getSavedCustomerAddress,
  saveContactOrderFields,
} from '@/lib/orders/custom-fields';
import { formatOrderSummary } from '@/lib/orders/order-history';
import {
  inspectPartialDeliveryAddress,
  isCompleteDeliveryAddress,
} from '@/lib/orders/text-order-parser';
import {
  isExplicitNewOrder,
  newOrderText,
  shouldStartNewDraft,
} from '@/lib/orders/draft-lifecycle';
import { STORE_FAQ } from '@/lib/orders/store-faq-config';
import { STORE_PICKUP_ADDRESS } from '@/lib/orders/delivery-templates';
import {
  formatStorePausedCustomerNotice,
  isWhatsAppOrderingOpen,
  loadMenuStoreSettings,
} from '@/lib/cardapio/store-settings';
import type { HandoffReason } from '@/lib/whatsapp/handoff';

export const ATTENDANT_TOOLS: AiToolDefinition[] = [
  {
    name: 'consultar_cardapio',
    description:
      'Consulta o cardápio oficial em tempo real no banco (sabores disponíveis, preços exatos, itens temporariamente pausados, endereço de retirada e políticas confirmadas da loja). Use sempre que precisar conferir disponibilidade ou valores.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'atualizar_rascunho_pedido',
    description:
      'Valida, adiciona, remove ou altera itens, modalidade (delivery ou retirada) e endereço no rascunho oficial do pedido usando os preços do servidor e frete grátis R$ 0,00. Nunca gera cobrança nem aprova pagamento.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'apply_text',
            'remove_item',
            'set_delivery_kind',
            'set_address',
            'use_saved_address',
            'get_status',
          ],
          description:
            'Ação a executar no carrinho: apply_text (texto com itens/ajustes), remove_item (linha ou sabor), set_delivery_kind (delivery ou retirada), set_address (endereço completo), use_saved_address (reaproveitar endereço salvo), get_status (ler carrinho atual).',
        },
        text: {
          type: 'string',
          description:
            'Texto do cliente com itens, quantidades, alterações ou observações (usado em apply_text).',
        },
        itemIndexOrName: {
          type: 'string',
          description:
            'Número da linha (ex: "1") ou nome/sabor do item a remover (usado em remove_item).',
        },
        deliveryKind: {
          type: 'string',
          enum: ['delivery', 'retirada'],
          description: 'Modalidade escolhida (usado em set_delivery_kind).',
        },
        address: {
          type: 'string',
          description:
            'Endereço completo informado pelo cliente com Rua, Número e Bairro (usado em set_address).',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'transferir_atendente',
    description:
      'Transfere a conversa para um atendente humano quando o cliente pedir explicitamente para falar com humano, enviar comprovante para conferência, pedir observação/item fora do cardápio ou perguntar política não confirmada (horário de funcionamento, prazo de entrega, Pluxee/VR ou pagamento na entrega).',
    inputSchema: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          enum: [
            'customer_request',
            'order_review',
            'payment_review',
            'unconfirmed_store_policy',
          ],
          description: 'Motivo objetivo da transferência.',
        },
        summary: {
          type: 'string',
          description: 'Resumo curto do que precisa de atenção humana.',
        },
      },
      required: ['reason'],
      additionalProperties: false,
    },
  },
];

export interface AttendantToolState {
  draftChanged: boolean;
  draftStage?: OrderDraft['stage'];
  handoffRequest?: { reason: HandoffReason; summary: string };
}

export interface AttendantToolExecutor {
  onToolCall: AiToolHandler;
  getState: () => AttendantToolState;
  completeTurnIfClaimed: () => Promise<void>;
  releaseTurnLockIfNeeded: () => Promise<void>;
}

export function createAttendantToolExecutor(args: {
  db: SupabaseClient;
  accountId: string;
  conversationId: string;
  contactId: string;
  contactName?: string;
  inboundMessageId?: string;
  inboundText: string;
}): AttendantToolExecutor {
  const { db, accountId, conversationId, contactId, contactName, inboundMessageId, inboundText } = args;

  let ownsTurn = false;
  let turnAlreadyHandledError: string | null = null;
  let currentDraft: OrderDraft | null = null;
  let initialDraftLoaded = false;
  let lastDraftUpdatedAt: string | undefined;

  const state: AttendantToolState = {
    draftChanged: false,
  };

  async function ensureDraftOwned(): Promise<OrderDraft | null> {
    if (initialDraftLoaded) return currentDraft;
    initialDraftLoaded = true;

    const { data: existing, error: readErr } = await db
      .from('order_drafts')
      .select('state, updated_at')
      .eq('account_id', accountId)
      .eq('conversation_id', conversationId)
      .maybeSingle();

    if (readErr) {
      throw new Error(`Falha ao ler rascunho: ${readErr.message}`);
    }

    lastDraftUpdatedAt = (existing as { updated_at?: string } | null)?.updated_at;
    const rawState = (existing as { state?: Partial<OrderDraft> } | null)?.state;

    if (inboundMessageId) {
      const { data: claim, error: claimErr } = await db.rpc('claim_order_turn', {
        p_account_id: accountId,
        p_conversation_id: conversationId,
        p_contact_id: contactId,
        p_message_id: inboundMessageId,
        p_text: inboundText,
      });
      if (claimErr) {
        throw new Error(`Falha ao reservar turno: ${claimErr.message}`);
      }
      if (claim?.outcome === 'duplicate') {
        turnAlreadyHandledError = 'duplicate';
        return null;
      }
      if (claim?.outcome !== 'claimed') {
        turnAlreadyHandledError = 'busy';
        return null;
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
      currentDraft = claim.state?.id ? (claim.state as OrderDraft) : initial;
    } else if (rawState?.id) {
      currentDraft = rawState as OrderDraft;
    } else {
      currentDraft = {
        id: conversationId,
        version: 0,
        items: [],
        unresolved: [],
        stage: 'collecting',
        total: 0,
      };
    }

    return currentDraft;
  }

  async function persistDraft(draft: OrderDraft, release = false): Promise<void> {
    if (ownsTurn && inboundMessageId) {
      const { data, error } = await db
        .from('order_drafts')
        .update({
          state: draft,
          ...(release ? { processing_message_id: null } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq('account_id', accountId)
        .eq('conversation_id', conversationId)
        .eq('processing_message_id', inboundMessageId)
        .select('id')
        .single();
      if (error || !data) {
        throw new Error(error?.message || 'Turno perdeu a reserva do rascunho');
      }
      return;
    }

    // Fallback when called without inboundMessageId (e.g., direct test invocation):
    // update existing row if present, or ignore cleanly if none.
    const { data: existing } = await db
      .from('order_drafts')
      .select('id')
      .eq('account_id', accountId)
      .eq('conversation_id', conversationId)
      .maybeSingle();

    if (existing?.id) {
      await db
        .from('order_drafts')
        .update({ state: draft, updated_at: new Date().toISOString() })
        .eq('id', existing.id);
    } else {
      await db.from('order_drafts').insert({
        account_id: accountId,
        conversation_id: conversationId,
        state: draft,
      });
    }
  }

  async function resolveInputTextForAction(input: Record<string, unknown>): Promise<string | null> {
    const action = String(input.action ?? '');
    if (action === 'apply_text') {
      return typeof input.text === 'string' && input.text.trim()
        ? input.text.trim()
        : null;
    }
    if (action === 'remove_item') {
      const target =
        typeof input.itemIndexOrName === 'string'
          ? input.itemIndexOrName.trim()
          : '';
      if (!target) return null;
      return /^\d+$/.test(target) ? `remova linha ${target}` : `remova ${target}`;
    }
    if (action === 'set_delivery_kind') {
      const kind = input.deliveryKind === 'retirada' ? 'retirada' : 'entrega';
      return kind;
    }
    if (action === 'set_address') {
      return typeof input.address === 'string' && input.address.trim()
        ? input.address.trim()
        : null;
    }
    if (action === 'use_saved_address') {
      return 'no mesmo endereço';
    }
    return null;
  }

  function formatDraftForTool(draft: OrderDraft, savedAddress: string | null, extra?: {
    unavailableMessage?: string;
    blockedCheckoutAttempt?: boolean;
  }) {
    const missingComboFlavors = missingComboFlavorsCount(draft);
    return {
      stage: draft.stage,
      version: draft.version,
      items: draft.items.map((item, idx) => ({
        line: idx + 1,
        id: item.id,
        title: item.title,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        notes: item.notes ?? null,
      })),
      summaryText: draft.items.length > 0 ? orderSummary(draft) : '',
      total: draft.total,
      totalFormatted: `R$ ${draft.total.toFixed(2).replace('.', ',')}`,
      deliveryFee: 'R$ 0,00 (GRÁTIS, sem mínimo)',
      deliveryKind: draft.deliveryKind ?? null,
      deliveryAddress: draft.deliveryAddress ?? null,
      pickupAddress: STORE_PICKUP_ADDRESS,
      savedAddress,
      missingComboFlavors,
      unresolved: draft.unresolved,
      needsHuman: draft.stage === 'needs_human',
      paymentCreated: draft.stage === 'payment_created',
      ...(extra?.unavailableMessage
        ? { unavailableMessage: extra.unavailableMessage }
        : {}),
      guidance: (() => {
        if (draft.stage === 'payment_created') {
          return 'Pedido já possui pagamento gerado. Não altere itens; se o cliente pedir o link novamente e o total estiver confirmado no histórico, ou transfira se pedir alteração.';
        }
        if (draft.stage === 'needs_human') {
          return 'Este pedido contém pendências/observações que exigem atenção humana. Explique claramente que nenhuma cobrança foi gerada e aguarde um atendente (ou acione transferir_atendente).';
        }
        if (
          draft.stage === 'awaiting_confirmation' ||
          extra?.blockedCheckoutAttempt
        ) {
          return 'Resumo completo e validado no servidor! Apresente o resumo com o total exato (frete GRÁTIS), explique de forma estruturada as opções de pagamento do delivery (Link Seguro Mercado Pago ou Chave Pix, pois o entregador não leva maquininha) e peça para o cliente responder exatamente: CONFIRMO O PEDIDO.';
        }
        if (draft.items.length === 0) {
          return 'Carrinho vazio. Ajude o cliente a escolher sabores disponíveis do cardápio (sem abordar pagamento na saudação inicial).';
        }
        if (missingComboFlavors > 0) {
          return `Combo anotado! Pergunte ao cliente quais os ${missingComboFlavors} sabores de empanada disponíveis ele deseja escolher para montar o combo antes de pedir o endereço.`;
        }
        const partial = inspectPartialDeliveryAddress(draft.deliveryAddress);
        if (partial.status === 'missing_neighborhood') {
          return `Confirme que já anotou "${partial.formatted}" e peça APENAS o bairro (e complemento opcional, como casa/apto) — não repita pedido genérico de Rua e Número.`;
        }
        if (partial.status === 'missing_number_and_neighborhood') {
          return `Confirme que já anotou "${partial.formatted}" e peça apenas o número do imóvel e o bairro.`;
        }
        if (draft.deliveryKind === 'delivery') {
          return 'Peça o endereço completo (Rua, Número e Bairro) sem citar nome de avenida real como exemplo — ou confirme o endereço salvo se houver.';
        }
        return `Mostre os itens e o total atual ao cliente e pergunte de forma limpa se prefere ENTREGA (frete GRÁTIS) ou RETIRADA no balcão — NÃO cite endereço de rua nessa pergunta para não confundir o cliente (só informe "${STORE_PICKUP_ADDRESS}" depois que o cliente escolher RETIRADA).`;
      })(),
    };
  }

  const onToolCall: AiToolHandler = async (call: AiToolCall): Promise<string> => {
    if (call.name === 'consultar_cardapio') {
      const [snapshot, storeSettings] = await Promise.all([
        loadStructuredCatalogForAi(db, accountId),
        loadMenuStoreSettings(db, accountId),
      ]);
      const storeOpen = isWhatsAppOrderingOpen(storeSettings);
      if (!snapshot && storeOpen) {
        return JSON.stringify({
          error: 'Catálogo indisponível no momento. Não invente preços nem produtos.',
        });
      }
      return JSON.stringify({
        storeOpen,
        ...(storeOpen
          ? {}
          : {
              storePauseMessage: formatStorePausedCustomerNotice(storeSettings),
            }),
        availableItems: storeOpen
          ? (snapshot?.available ?? []).map((item) => ({
              name: item.name,
              price: item.price,
              priceFormatted: `R$ ${item.price.toFixed(2).replace('.', ',')}`,
            }))
          : [],
        unavailableItems: (snapshot?.unavailable ?? []).map((item) => item.name),
        deliveryFee: STORE_FAQ.taxa_entrega,
        pickupAddress: STORE_PICKUP_ADDRESS,
        paymentMethods: STORE_FAQ.como_pagar,
        unconfirmedPolicies: {
          horario: 'Não confirmado no sistema — se perguntado, transfira para atendente.',
          prazo: 'Não confirmado no sistema — se perguntado, transfira para atendente.',
          pagar_na_entrega: 'Não confirmado no sistema — se perguntado, transfira para atendente.',
          pluxee: 'Não confirmado no sistema — se perguntado, transfira para atendente.',
        },
      });
    }

    if (call.name === 'transferir_atendente') {
      const rawReason = String(call.input.reason ?? 'order_review');
      const reason: HandoffReason =
        rawReason === 'customer_request'
          ? 'customer_request'
          : rawReason === 'payment_review'
            ? 'payment_review'
            : 'order_review';
      const summary =
        typeof call.input.summary === 'string' && call.input.summary.trim()
          ? call.input.summary.trim()
          : inboundText;
      state.handoffRequest = { reason, summary };
      return JSON.stringify({
        queued: true,
        reason,
        instruction:
          'Transferência registrada. Escreva uma resposta curta e cordial dizendo que um atendente da equipe já vai responder.',
      });
    }

    if (call.name === 'atualizar_rascunho_pedido') {
      const action = String(call.input.action ?? 'get_status');
      const savedAddress = await getSavedCustomerAddress(
        db,
        accountId,
        contactId
      ).catch(() => null);

      if (action === 'get_status') {
        const { data: existing } = await db
          .from('order_drafts')
          .select('state')
          .eq('account_id', accountId)
          .eq('conversation_id', conversationId)
          .maybeSingle();
        const existingDraft = (existing as { state?: OrderDraft } | null)?.state;
        if (!existingDraft || !existingDraft.id) {
          return JSON.stringify({
            stage: 'collecting',
            items: [],
            total: 0,
            totalFormatted: 'R$ 0,00',
            deliveryFee: 'R$ 0,00 (GRÁTIS, sem mínimo)',
            savedAddress,
            needsHuman: false,
          });
        }
        return JSON.stringify(formatDraftForTool(existingDraft, savedAddress));
      }

      const mutationText = await resolveInputTextForAction(call.input);
      if (!mutationText) {
        return JSON.stringify({
          error: 'Parâmetro ausente para atualizar o pedido.',
        });
      }

      const storeSettings = await loadMenuStoreSettings(db, accountId);
      if (!isWhatsAppOrderingOpen(storeSettings)) {
        const { data: existing } = await db
          .from('order_drafts')
          .select('state')
          .eq('account_id', accountId)
          .eq('conversation_id', conversationId)
          .maybeSingle();
        const existingDraft = (existing as { state?: OrderDraft } | null)?.state;
        if (existingDraft?.stage === 'payment_created') {
          state.draftStage = 'payment_created';
          return JSON.stringify(formatDraftForTool(existingDraft, savedAddress));
        }
        const pauseNotice = formatStorePausedCustomerNotice(storeSettings);
        return JSON.stringify({
          storePaused: true,
          notice: pauseNotice,
          instruction:
            'Os pedidos estão pausados no CRM neste momento. NÃO abra nem altere carrinho; responda educadamente ao cliente com o aviso acima.',
        });
      }

      let previous = await ensureDraftOwned();
      if (!previous) {
        return JSON.stringify({
          error:
            turnAlreadyHandledError === 'duplicate'
              ? 'Mensagem já processada.'
              : 'Outro atendimento está atualizando este pedido no momento.',
        });
      }

      if (previous.stage === 'payment_created') {
        state.draftStage = 'payment_created';
        return JSON.stringify(formatDraftForTool(previous, savedAddress));
      }

      const [catalog, unavailableCatalog] = await Promise.all([
        loadOrderCatalog(db, accountId),
        loadUnavailableMenuEntries(db, accountId),
      ]);
      if (!catalog.length) {
        return JSON.stringify({
          error: 'Catálogo vazio ou indisponível. Transfira para um atendente.',
        });
      }

      // Check 24h expiry / paid order rotation cleanly, matching text-order-flow
      const cleanText = newOrderText(mutationText);
      if (previous.items.length > 0 && inboundMessageId) {
        const ref =
          previous.paymentReference || `TEXT-${previous.id}-${previous.version}`;
        const { data: linkedOrder } = await db
          .from('orders')
          .select('status')
          .eq('account_id', accountId)
          .eq('contact_id', contactId)
          .eq('external_reference', ref)
          .maybeSingle();
        const activity = Date.parse(
          previous.cartUpdatedAt || lastDraftUpdatedAt || ''
        );
        if (
          shouldStartNewDraft(
            previous,
            mutationText,
            (linkedOrder as { status?: string } | null)?.status ?? null,
            activity
          )
        ) {
          const rotated = await db.rpc('rotate_order_draft', {
            p_account_id: accountId,
            p_conversation_id: conversationId,
            p_message_id: inboundMessageId,
            p_snapshot: previous,
            p_explicit_new: isExplicitNewOrder(mutationText),
          });
          if (!rotated.error && rotated.data?.id) {
            previous = rotated.data as OrderDraft;
          }
        }
      }

      const transition = advanceOrderDraft(
        previous,
        cleanText,
        catalog,
        savedAddress,
        unavailableCatalog
      );
      const nextDraft = transition.draft;

      // Guardrail: never create checkout from LLM tool call; explicit confirmation
      // is handled deterministically by text-order-flow.
      const blockedCheckoutAttempt = transition.checkout === true;
      if (
        JSON.stringify(previous.items) !== JSON.stringify(nextDraft.items) ||
        previous.deliveryAddress !== nextDraft.deliveryAddress ||
        previous.deliveryKind !== nextDraft.deliveryKind
      ) {
        nextDraft.cartUpdatedAt = new Date().toISOString();
      } else if (!nextDraft.cartUpdatedAt) {
        nextDraft.cartUpdatedAt = lastDraftUpdatedAt || new Date().toISOString();
      }

      await persistDraft(nextDraft, false);
      currentDraft = nextDraft;
      state.draftChanged = true;
      state.draftStage = nextDraft.stage;

      const resolvedKind = nextDraft.deliveryKind ?? 'delivery';
      await saveContactOrderFields(db, accountId, contactId, {
        itens: formatOrderSummary(nextDraft.items),
        endereco:
          resolvedKind !== 'retirada' &&
          isCompleteDeliveryAddress(nextDraft.deliveryAddress || '')
            ? nextDraft.deliveryAddress
            : undefined,
        nomeCliente: contactName || 'Cliente',
      }).catch(() => undefined);

      return JSON.stringify(
        formatDraftForTool(nextDraft, savedAddress, {
          unavailableMessage:
            nextDraft.stage === 'collecting' ||
            transition.reply.startsWith('No momento estamos sem')
              ? transition.reply
              : undefined,
          blockedCheckoutAttempt,
        })
      );
    }

    return JSON.stringify({ error: `Ferramenta desconhecida: ${call.name}` });
  };

  return {
    onToolCall,
    getState: () => state,
    completeTurnIfClaimed: async () => {
      if (!ownsTurn || !inboundMessageId || !currentDraft) return;
      await db
        .from('order_inbound_events')
        .update({ status: 'completed' })
        .eq('account_id', accountId)
        .eq('meta_message_id', inboundMessageId);
      await persistDraft(currentDraft, true);
      ownsTurn = false;
    },
    releaseTurnLockIfNeeded: async () => {
      if (!ownsTurn || !inboundMessageId) return;
      ownsTurn = false;
      try {
        await db
          .from('order_drafts')
          .update({
            processing_message_id: null,
            updated_at: new Date().toISOString(),
          })
          .eq('account_id', accountId)
          .eq('conversation_id', conversationId)
          .eq('processing_message_id', inboundMessageId);
      } catch (err) {
        console.error('[attendant-tools] failed to release lock:', err);
      }
    },
  };
}
