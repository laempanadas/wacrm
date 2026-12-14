import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { catalogEntries } from './order-catalog';
import {
  isSiteOrderMessage,
  parseSiteOrderToJson,
} from './site-order-parser';
import { isCompleteDeliveryAddress } from './text-order-parser';
import { advanceOrderDraft, type OrderDraft } from './order-draft';
import { processFreeTextOrderInbound } from './text-order-flow';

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
import { POST as sendPaymentCtaPOST } from '@/app/api/orders/send-payment-cta/route';

const productionAccountCatalog = () =>
  catalogEntries([
    {
      id: '60f87acd-4efe-47e2-9b11-6d8cfd9e83ef',
      name: 'Empanada de Carne com Ovos',
      price: '14.00',
      is_available: true,
    },
    {
      id: 'a2b029d2-f932-4b35-b069-3010b1cef146',
      name: 'Empanada Bacon Cheeseburger',
      price: '14.00',
      is_available: true,
    },
    {
      id: 'f1e2d3c4-5678-4abc-9def-111122223333',
      name: 'Empanada Hamburguer',
      price: '14.00',
      is_available: true,
    },
    {
      id: 'b37aff98-42d6-432a-b3c4-22b4cee02f00',
      name: 'Combo 4 Empanadas',
      price: '52.90',
      is_available: true,
    },
    {
      id: 'uuid-custom-costela',
      sku: 'emp_costela',
      name: 'Empanada de Costela',
      price: '16.50',
      is_available: true,
      aliases: ['costela'],
    },
  ]);

const emptyDraft = (): OrderDraft => ({
  id: 'draft-luciano',
  version: 0,
  stage: 'collecting',
  total: 0,
  items: [],
  unresolved: [],
});

describe('Luciano real 2-day flow regressions, JSON site orders & CTA payment button', () => {
  it('parses Luciano Day 1 site order into structured JSON and resolves [emp_carne] + [emp_hamburguer] into awaiting_confirmation (R$ 42,00)', () => {
    const lucianoDay1 = `*LA EMPANADAS - NOVO PEDIDO* 🥟

*Cliente:* Luciano Cordeiro dos Santos
*Entregar em:* Av. Pinhal, 930 - Vila Camilópolis, Santo André - SP
*Pagamento:* Cartão de Crédito

*Itens do Pedido:*
- 2x Empanada Carne com Ovo [emp_carne]
- 1x Empanada Hamburguer [emp_hamburguer]

*Total Estimado:* R$ 42.00

_Por favor, confirme meu pedido para iniciarmos o preparo!_ ✨`;

    expect(isSiteOrderMessage(lucianoDay1)).toBe(true);
    const jsonPayload = parseSiteOrderToJson(lucianoDay1);
    expect(jsonPayload).toMatchObject({
      source: 'site',
      customerName: 'Luciano Cordeiro dos Santos',
      deliveryKind: 'delivery',
      deliveryAddress: 'Av. Pinhal, 930 - Vila Camilópolis, Santo André - SP',
      items: [
        { sku: 'emp_carne', name: 'Empanada Carne com Ovo', quantity: 2 },
        { sku: 'emp_hamburguer', name: 'Empanada Hamburguer', quantity: 1 },
      ],
    });

    const step = advanceOrderDraft(
      emptyDraft(),
      lucianoDay1,
      productionAccountCatalog()
    );
    expect(step.draft.unresolved).toEqual([]);
    expect(step.draft.stage).toBe('awaiting_confirmation');
    expect(step.draft.total).toBe(42);
    expect(step.draft.deliveryAddress).toBe(
      'Av. Pinhal, 930 - Vila Camilópolis, Santo André - SP'
    );
    expect(step.draft.items).toEqual([
      expect.objectContaining({
        id: '60f87acd-4efe-47e2-9b11-6d8cfd9e83ef',
        title: 'Empanada de Carne com Ovos',
        quantity: 2,
        unitPrice: 14,
        totalPrice: 28,
      }),
      expect.objectContaining({
        id: 'f1e2d3c4-5678-4abc-9def-111122223333',
        title: 'Empanada Hamburguer',
        quantity: 1,
        unitPrice: 14,
        totalPrice: 14,
      }),
    ]);
    expect(step.reply).toContain('Entrega: *GRÁTIS*');
    expect(step.reply).toContain('Total: R$ 42,00');
    expect(step.reply).toContain('CONFIRMO O PEDIDO');
  });

  it('parses direct JSON site orders (raw JSON or fenced json block), ignores browser prices/shipping, and lands in payment item confirmation flow', () => {
    const rawSiteJson = JSON.stringify({
      source: 'laempanadas_site',
      cliente: 'Luciano Cordeiro dos Santos',
      modalidade: 'delivery',
      endereco: 'Av. Pinhal, 930 - Vila Camilópolis, Santo André - SP (Casa)',
      frete: 15.9,
      total: 999.99,
      itens: [
        { id: 'emp_carne', nome: 'Carne adulterada', quantidade: 2, preco: 1 },
        { id: 'emp_costela', quantidade: 1, preco: 1 },
        {
          id: 'combo_quatro',
          quantidade: 1,
          sabores: [
            { id: 'emp_carne', quantidade: 2 },
            { id: 'emp_hamburguer', quantidade: 2 },
          ],
        },
      ],
    });

    expect(isSiteOrderMessage(rawSiteJson)).toBe(true);
    const step = advanceOrderDraft(
      emptyDraft(),
      rawSiteJson,
      productionAccountCatalog()
    );
    expect(step.draft.unresolved).toEqual([]);
    expect(step.draft.stage).toBe('awaiting_confirmation');
    // Server recalculates official prices: 2*14 + 1*16.50 + 52.90 = 97.40 (frete R$ 0,00)
    expect(step.draft.total).toBe(97.4);
    expect(step.draft.deliveryAddress).toBe(
      'Av. Pinhal, 930 - Vila Camilópolis, Santo André - SP (Casa)'
    );
    expect(step.draft.items[2].notes).toContain(
      'Sabores do combo: 2x Empanada de Carne com Ovos, 2x Empanada Hamburguer'
    );
  });

  it('preserves (Casa) in Luciano Day 2 site address without leaking to kitchen notes and accepts "Confirmado" as order confirmation', () => {
    const lucianoDay2 = `*LA EMPANADAS - NOVO PEDIDO* 🥟

*Cliente:* Luciano Cordeiro dos Santos
*Entregar em:* Av. Pinhal, 930 - Vila Camilópolis, Santo André - SP (Casa)
*Pagamento:* Cartão de Crédito

*Itens do Pedido:*
- 3x Empanada Carne com Ovo [emp_carne]

*Total Estimado:* R$ 42,00

_Por favor, confirme meu pedido para iniciarmos o preparo!_ ✨`;

    expect(
      isCompleteDeliveryAddress(
        'Av. Pinhal, 930 - Vila Camilópolis, Santo André - SP (Casa)'
      )
    ).toBe(true);

    const step1 = advanceOrderDraft(
      emptyDraft(),
      lucianoDay2,
      productionAccountCatalog()
    );
    expect(step1.draft.unresolved).toEqual([]);
    expect(step1.draft.stage).toBe('awaiting_confirmation');
    expect(step1.draft.total).toBe(42);
    expect(step1.draft.items[0].notes).toBeUndefined();

    const step2 = advanceOrderDraft(
      step1.draft,
      'Confirmado',
      productionAccountCatalog()
    );
    expect(step2.checkout).toBe(true);
    expect(step2.draft.unresolved).toEqual([]);
    expect(step2.draft.stage).toBe('awaiting_confirmation');
  });

  describe('server routes and stale payment_created recovery', () => {
    let draftState: OrderDraft | null = null;
    let ordersRows: Array<Record<string, unknown>> = [];
    const sentMessages: Array<Record<string, unknown>> = [];
    const outboxKeys = new Set<string>();

    beforeEach(() => {
      vi.clearAllMocks();
      draftState = null;
      ordersRows = [];
      sentMessages.length = 0;
      outboxKeys.clear();

      mocks.requireRole.mockResolvedValue({
        accountId: 'acc-1',
        userId: 'user-1',
        role: 'owner',
      });
      mocks.loadCatalog.mockResolvedValue(productionAccountCatalog());
      mocks.loadUnavailable.mockResolvedValue([]);
      mocks.sendText.mockResolvedValue({ messageId: 'wamid-text-1' });
      mocks.sendPayment.mockResolvedValue({
        messageId: 'wamid-cta-1',
        contentType: 'interactive',
        formattedText: '✅ *Sabores confirmados pela cozinha!*',
        interactivePayload: {
          type: 'cta_url',
          body: { text: '✅ *Sabores confirmados pela cozinha!*' },
          action: {
            name: 'cta_url',
            parameters: {
              display_text: '💳 Pagar Agora',
              url: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=42',
            },
          },
        },
      });

      mocks.admin.rpc.mockImplementation(async (name: string) => {
          if (name === 'claim_order_turn') {
            return {
              data: {
                outcome: 'claimed',
                id: draftState?.id ?? 'draft-1',
                state: draftState,
              },
              error: null,
            };
          }
          if (name === 'rotate_order_draft') {
            draftState = {
              id: 'draft-rotated-sunday',
              version: 0,
              items: [],
              unresolved: [],
              stage: 'collecting',
              total: 0,
            };
            return { data: draftState, error: null };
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
        const filters: Record<string, unknown> = {};
        const q: Record<string, unknown> = {};
        q.select = () => q;
        q.eq = (col: string, val: unknown) => {
          filters[col] = val;
          return q;
        };
        q.in = (col: string, vals: unknown[]) => {
          filters[`${col}__in`] = vals;
          return q;
        };
        q.order = () => q;
        q.limit = () => q;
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
          }
          return q;
        };
        q.maybeSingle = async () => {
          if (table === 'order_inbound_events')
            return { data: null, error: null };
          if (table === 'conversations') {
            return {
              data: {
                id: 'conv-luciano',
                account_id: 'acc-1',
                contact_id: 'contact-luciano',
                status: 'open',
                ai_autoreply_disabled: false,
              },
              error: null,
            };
          }
          if (table === 'contacts') {
            return {
              data: {
                id: 'contact-luciano',
                name: 'Luciano',
                phone: '5511933660723',
              },
              error: null,
            };
          }
          if (table === 'order_drafts') {
            return {
              data: draftState
                ? {
                    id: 'draft-row-luciano',
                    state: draftState,
                    updated_at: '2026-12-12T22:27:14.000Z',
                  }
                : null,
              error: null,
            };
          }
          if (table === 'orders') {
            if (filters.external_reference) {
              const found = ordersRows.find(
                (o) => o.external_reference === filters.external_reference
              );
              return { data: found ?? null, error: null };
            }
            if (filters.payment_url) {
              const found = ordersRows.find(
                (o) =>
                  o.account_id === filters.account_id &&
                  o.payment_url === filters.payment_url
              );
              return { data: found ?? null, error: null };
            }
            if (filters.status__in) {
              const statuses = filters.status__in as string[];
              const found = [...ordersRows]
                .reverse()
                .find((o) => statuses.includes(String(o.status)));
              return { data: found ?? null, error: null };
            }
            return { data: ordersRows.at(-1) ?? null, error: null };
          }
          if (table === 'flow_runs') return { data: null, error: null };
          if (table === 'whatsapp_config') {
            return {
              data: { phone_number_id: 'phone-1', access_token: 'tok-1' },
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
            return { data: { id: 'msg-cta-1', ...payload }, error: null };
          }
          return { data: null, error: null };
        };
        q.single = async () => ({
          data: { id: 'draft-row-luciano' },
          error: null,
        });
        return q;
      });
    });

    it('blocks confirm-and-charge with 409 when draft still has unresolved items instead of silently charging partial R$ 28,00', async () => {
      draftState = {
        id: '08eaba56',
        version: 1,
        stage: 'needs_human',
        deliveryKind: 'delivery',
        deliveryAddress: 'Av. Pinhal, 930 - Vila Camilópolis',
        total: 28,
        unresolved: ['1x Empanada Hamburguer'],
        items: [
          {
            id: '60f87acd-4efe-47e2-9b11-6d8cfd9e83ef',
            title: 'Empanada de Carne com Ovos',
            quantity: 2,
            unitPrice: 14,
            totalPrice: 28,
          },
        ],
      };

      const res = await confirmAndChargePOST(
        new Request('http://localhost/api/orders/confirm-and-charge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId: 'conv-luciano' }),
        })
      );
      expect(res.status).toBe(409);
      expect(mocks.createMp).not.toHaveBeenCalled();
      expect(mocks.sendPayment).not.toHaveBeenCalled();
    });

    it('recovers from stale Saturday payment_created draft when a newer PED order was paid: greeting is not hijacked and Sunday site order creates fresh R$ 42,00 draft', async () => {
      draftState = {
        id: '08eaba56',
        version: 2,
        stage: 'payment_created',
        deliveryKind: 'delivery',
        deliveryAddress: 'Av. Pinhal, 930 - Vila Camilópolis',
        paymentReference: 'TEXT-08eaba56-2',
        cartUpdatedAt: '2026-12-12T22:25:40.240Z',
        total: 28,
        unresolved: [],
        items: [
          {
            id: '60f87acd-4efe-47e2-9b11-6d8cfd9e83ef',
            title: 'Empanada de Carne com Ovos',
            quantity: 2,
            unitPrice: 14,
            totalPrice: 28,
          },
        ],
      };
      ordersRows = [
        {
          id: 'order-sat-28',
          account_id: 'acc-1',
          contact_id: 'contact-luciano',
          external_reference: 'TEXT-08eaba56-2',
          status: 'pending',
          created_at: '2026-12-12T22:27:09.000Z',
        },
        {
          id: 'order-sat-42',
          account_id: 'acc-1',
          contact_id: 'contact-luciano',
          external_reference: 'PED-sat-42',
          status: 'paid',
          created_at: '2026-12-12T22:29:04.000Z',
        },
      ];

      const baseCtx = {
        supabase: mocks.admin as unknown as SupabaseClient,
        accountId: 'acc-1',
        userId: 'user-1',
        contactRecord: {
          id: 'contact-luciano',
          name: 'Luciano',
          phone: '5511933660723',
        },
        contactName: 'Luciano',
        senderPhone: '5511933660723',
        conversationId: 'conv-luciano',
        inboundTimestamp: new Date().toISOString(),
        phoneNumberId: 'phone-1',
        accessToken: 'tok-1',
        requireRestaurantConfirmation: true,
      };

      // 1. Sunday "Boa noite" must NOT reply "Este pedido já foi encaminhado para pagamento"
      const greetingRes = await processFreeTextOrderInbound({
        ...baseCtx,
        inboundText: 'Boa noite',
        inboundMessageId: 'wamid-sun-greeting',
      });
      expect(greetingRes.handled).toBe(false);
      expect(sentMessages).toHaveLength(0);

      // 2. Sunday new Site Order rotates and enters awaiting_confirmation cleanly
      const sundaySiteOrder = `*LA EMPANADAS - NOVO PEDIDO* 🥟

*Cliente:* Luciano Cordeiro dos Santos
*Entregar em:* Av. Pinhal, 930 - Vila Camilópolis, Santo André - SP (Casa)
*Pagamento:* Cartão de Crédito

*Itens do Pedido:*
- 3x Empanada Carne com Ovo [emp_carne]

*Total Estimado:* R$ 42,00

_Por favor, confirme meu pedido para iniciarmos o preparo!_ ✨`;

      const orderRes = await processFreeTextOrderInbound({
        ...baseCtx,
        inboundText: sundaySiteOrder,
        inboundMessageId: 'wamid-sun-order',
      });
      expect(orderRes.handled).toBe(true);
      expect(orderRes.outcome).toBe('confirmation_requested');
      expect((draftState as OrderDraft | null)?.stage).toBe(
        'awaiting_confirmation'
      );
      expect((draftState as OrderDraft | null)?.total).toBe(42);
    });

    it('sends an interactive WhatsApp CTA button (never raw MP link in text) via POST /api/orders/send-payment-cta and rejects unverified URLs', async () => {
      const mpUrl =
        'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=42';
      ordersRows = [
        {
          id: 'order-ped-42',
          account_id: 'acc-1',
          contact_id: 'contact-luciano',
          external_reference: 'PED-42',
          payment_url: mpUrl,
          total: 42,
          status: 'pending',
        },
      ];

      // Unverified / spoofed URL is blocked
      const badRes = await sendPaymentCtaPOST(
        new Request('http://localhost/api/orders/send-payment-cta', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId: 'conv-luciano',
            paymentUrl: 'https://evil.invalid/phish',
            total: 42,
          }),
        })
      );
      expect(badRes.status).toBe(404);
      expect(mocks.sendPayment).not.toHaveBeenCalled();

      // Verified account order URL sends interactive CTA button
      const okRes = await sendPaymentCtaPOST(
        new Request('http://localhost/api/orders/send-payment-cta', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId: 'conv-luciano',
            paymentUrl: mpUrl,
            itemsSummary: '3x Empanada de Carne com Ovos',
            deliveryAddress:
              'Av. Pinhal, 930 - Vila Camilópolis, Santo André - SP (Casa)',
            total: 42,
          }),
        })
      );
      expect(okRes.status).toBe(200);
      expect(mocks.sendPayment).toHaveBeenCalledTimes(1);
      const ctaCall = mocks.sendPayment.mock.calls[0][0];
      expect(ctaCall.buttonUrl).toBe(mpUrl);
      expect(ctaCall.buttonText).toBe('💳 Pagar Agora');
      expect(ctaCall.bodyText).not.toContain('https://www.mercadopago.com.br');
      expect(ctaCall.bodyText).toContain(
        'Av. Pinhal, 930 - Vila Camilópolis, Santo André - SP (Casa)'
      );
      expect(sentMessages.at(-1)?.content_type).toBe('interactive');
    });
  });
});
