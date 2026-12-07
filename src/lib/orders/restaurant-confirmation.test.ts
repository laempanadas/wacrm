import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { processFreeTextOrderInbound } from './text-order-flow';
import type { OrderDraft } from './order-draft';

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  admin: { from: vi.fn(), rpc: vi.fn() },
  loadCatalog: vi.fn(),
  loadUnavailable: vi.fn(),
  createMp: vi.fn(),
  createDeal: vi.fn(),
  sendText: vi.fn(),
  sendPayment: vi.fn(),
  decrypt: vi.fn((v: string) => v),
}));

vi.mock('@/lib/auth/account', () => ({
  requireRole: mocks.requireRole,
  toErrorResponse: (err: unknown) =>
    Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    ),
}));
vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => mocks.admin,
}));
vi.mock('./order-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./order-catalog')>()),
  loadOrderCatalog: mocks.loadCatalog,
}));
vi.mock('./unavailable-menu', () => ({
  loadUnavailableMenuEntries: mocks.loadUnavailable,
}));
vi.mock('./create-order-with-mercado-pago', () => ({
  createOrderWithMercadoPago: mocks.createMp,
}));
vi.mock('./create-order', () => ({
  createOrderDeal: mocks.createDeal,
  applyContactTag: vi.fn(async () => undefined),
  TAG_HUMANO: 'Precisa de Atendente',
}));
vi.mock('./custom-fields', () => ({
  getSavedCustomerAddress: vi.fn(async () => null),
  saveContactOrderFields: vi.fn(async () => undefined),
}));
vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: mocks.decrypt,
}));
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTextMessage: mocks.sendText,
}));
vi.mock('@/lib/whatsapp/payment-message', () => ({
  sendWhatsAppPaymentMessage: mocks.sendPayment,
}));

import { POST as confirmAndChargePOST } from '@/app/api/orders/confirm-and-charge/route';

describe('restaurant confirmation before payment across order flow and 1-click CRM route', () => {
  let draftState: OrderDraft | null = null;
  let processingMessageId: string | null = null;
  const outboxKeys = new Set<string>();
  const sentMessages: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    vi.clearAllMocks();
    draftState = null;
    processingMessageId = null;
    outboxKeys.clear();
    sentMessages.length = 0;

    mocks.requireRole.mockResolvedValue({
      accountId: 'acc-1',
      userId: 'user-1',
      role: 'owner',
    });
    mocks.loadCatalog.mockResolvedValue([
      {
        id: 'emp_Atum',
        nome: 'Empanada de Atum com Queijo',
        preco: 14,
        aliases: ['atum com queijo', 'atum'],
      },
      {
        id: 'empcalabresa',
        nome: 'Empanada de Calabresa com Cream Cheese',
        preco: 14,
        aliases: ['calabresa com cream cheese', 'calabresa'],
      },
    ]);
    mocks.loadUnavailable.mockResolvedValue([]);
    mocks.sendText.mockResolvedValue({ messageId: 'wamid-text-1' });
    mocks.sendPayment.mockResolvedValue({
      messageId: 'wamid-pay-1',
      contentType: 'interactive',
      formattedText: ' Sabores confirmados ',
      interactivePayload: { type: 'cta_url' },
    });
    mocks.createMp.mockResolvedValue({
      ok: true,
      orderId: 'order-99',
      dealId: 'deal-99',
      externalReference: 'TEXT-draft-1-2',
      link_mercado_pago:
        'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=99',
    });

    mocks.admin.rpc.mockImplementation(
      async (name: string, args: Record<string, unknown>) => {
        if (name === 'claim_order_turn') {
          processingMessageId = String(args.p_message_id);
          return {
            data: {
              outcome: 'claimed',
              id: 'draft-1',
              state: draftState,
            },
            error: null,
          };
        }
        if (name === 'handle_conversation_handoff') {
          return {
            data: { blocked: false, episode_id: 'ep-1', notice: 'waiting' },
            error: null,
          };
        }
        return { data: null, error: null };
      }
    );

    mocks.admin.from.mockImplementation((table: string) => {
      let op: 'select' | 'insert' | 'update' = 'select';
      let payload: Record<string, unknown> = {};
      const q: Record<string, unknown> = {};
      for (const fn of ['select', 'eq', 'order', 'limit']) {
        q[fn] = () => q;
      }
      q.insert = (p: Record<string, unknown>) => {
        op = 'insert';
        payload = p;
        if (table === 'order_message_outbox') {
          const key = String(p.effect_key);
          if (outboxKeys.has(key)) {
            return Promise.resolve({
              data: null,
              error: { code: '23505', message: 'duplicate' },
            });
          }
          outboxKeys.add(key);
          return Promise.resolve({ data: { effect_key: key }, error: null });
        }
        if (table === 'messages') {
          sentMessages.push(p);
        }
        return q;
      };
      q.update = (p: Record<string, unknown>) => {
        op = 'update';
        payload = p;
        if (table === 'order_drafts' && p.state) {
          draftState = p.state as OrderDraft;
          if ('processing_message_id' in p) {
            processingMessageId = (p.processing_message_id as string) ?? null;
          }
        }
        return q;
      };
      q.maybeSingle = async () => {
        if (table === 'order_inbound_events') return { data: null, error: null };
        if (table === 'conversations') {
          return {
            data: {
              id: 'conv-1',
              account_id: 'acc-1',
              contact_id: 'contact-1',
              status: 'open',
              ai_autoreply_disabled: false,
            },
            error: null,
          };
        }
        if (table === 'contacts') {
          return {
            data: {
              id: 'contact-1',
              name: 'Eduardo',
              phone: '5511998685583',
            },
            error: null,
          };
        }
        if (table === 'order_drafts') {
          return {
            data: draftState
              ? {
                  id: 'draft-row-1',
                  state: draftState,
                  updated_at: new Date().toISOString(),
                }
              : null,
            error: null,
          };
        }
        if (table === 'flow_runs') return { data: null, error: null };
        if (table === 'whatsapp_config') {
          return {
            data: {
              phone_number_id: 'phone-1',
              access_token: 'token-1',
            },
            error: null,
          };
        }
        if (table === 'messages' && op === 'select') {
          return {
            data: { created_at: new Date().toISOString() },
            error: null,
          };
        }
        if (table === 'messages' && op === 'insert') {
          return {
            data: { id: 'msg-1', ...payload },
            error: null,
          };
        }
        if (table === 'order_message_outbox') {
          return { data: null, error: null };
        }
        return { data: null, error: null };
      };
      q.single = async () => ({
        data: { id: 'draft-row-1', processing_message_id: processingMessageId },
        error: null,
      });
      return q;
    });
  });

  it('parks customer-confirmed order in awaiting_restaurant without charging, then charges once on 1-click CRM confirmation with Mercado Pago + Pix info', async () => {
    const baseCtx = {
      supabase: mocks.admin as unknown as SupabaseClient,
      accountId: 'acc-1',
      userId: 'user-1',
      contactRecord: {
        id: 'contact-1',
        name: 'Eduardo',
        phone: '5511998685583',
      },
      contactName: 'Eduardo',
      senderPhone: '5511998685583',
      conversationId: 'conv-1',
      inboundTimestamp: new Date().toISOString(),
      phoneNumberId: 'phone-1',
      accessToken: 'token-1',
      requireRestaurantConfirmation: true,
    };

    // 1. Cliente envia sabores + endereço completo
    const step1 = await processFreeTextOrderInbound({
      ...baseCtx,
      inboundText: '2 de atum, 1 calabresa\nRua Padre Capra, 120 Vila Assunção',
      inboundMessageId: 'wamid-1',
    });
    expect(step1.outcome).toBe('confirmation_requested');
    expect(String(sentMessages.at(-1)?.content_text)).toContain('Mercado Pago');
    expect(String(sentMessages.at(-1)?.content_text)).toContain(
      'não leva maquininha'
    );
    expect(mocks.createMp).not.toHaveBeenCalled();

    // 2. Cliente confirma -> aguarda confirmação de sabores pelo restaurante (NÃO gera link ainda)
    const step2 = await processFreeTextOrderInbound({
      ...baseCtx,
      inboundText: 'CONFIRMO O PEDIDO',
      inboundMessageId: 'wamid-2',
    });
    expect(step2.outcome).toBe('awaiting_restaurant_confirmation');
    expect(draftState?.stage).toBe('awaiting_restaurant');
    expect(mocks.createMp).not.toHaveBeenCalled();
    expect(String(sentMessages.at(-1)?.content_text)).toContain(
      'Vamos confirmar na cozinha se todos os sabores escolhidos ainda estão disponíveis'
    );

    // 3. Restaurante clica em "Confirmar Sabores e Enviar Pagamento" no CRM Inbox
    const res1 = await confirmAndChargePOST(
      new Request('http://localhost/api/orders/confirm-and-charge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'conv-1' }),
      })
    );
    expect(res1.status).toBe(200);
    expect(mocks.createMp).toHaveBeenCalledTimes(1);
    expect(mocks.sendPayment).toHaveBeenCalledTimes(1);
    const paymentArgs = mocks.sendPayment.mock.calls[0][0];
    expect(paymentArgs.bodyText).toContain('Sabores confirmados pela cozinha');
    expect(paymentArgs.bodyText).toContain('Total: R$ 42,00');
    expect(paymentArgs.bodyText).toContain('Mercado Pago');
    expect(paymentArgs.bodyText).toContain('Pix Copia e Cola');
    expect(paymentArgs.bodyText).toContain('11 952906285');
    expect(paymentArgs.bodyText).toContain('não leva maquininha');
    expect(draftState?.stage).toBe('payment_created');

    // 4. Clique duplo acidental do restaurante é bloqueado com 409 sem criar nova cobrança
    const res2 = await confirmAndChargePOST(
      new Request('http://localhost/api/orders/confirm-and-charge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'conv-1' }),
      })
    );
    expect(res2.status).toBe(409);
    expect(mocks.createMp).toHaveBeenCalledTimes(1);
  });

  it('blocks 1-click CRM payment if one of the flavors was marked unavailable in /cardapio', async () => {
    draftState = {
      id: 'draft-soldout',
      version: 1,
      stage: 'awaiting_restaurant',
      deliveryKind: 'delivery',
      deliveryAddress: 'Rua Padre Capra, 120 Vila Assunção',
      total: 14,
      unresolved: [],
      items: [
        {
          id: 'emp_Bacon Cheeseburger',
          title: 'Empanada Bacon Cheeseburger',
          quantity: 1,
          unitPrice: 14,
          totalPrice: 14,
        },
      ],
    };

    const res = await confirmAndChargePOST(
      new Request('http://localhost/api/orders/confirm-and-charge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'conv-1' }),
      })
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain('Empanada Bacon Cheeseburger');
    expect(mocks.createMp).not.toHaveBeenCalled();
    expect(mocks.sendPayment).not.toHaveBeenCalled();
  });
});
