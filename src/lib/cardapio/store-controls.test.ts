import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_STORE_PAUSE_MESSAGE,
  formatStorePausedCustomerNotice,
  isMetaCartOpen,
  isSiteOrderingOpen,
  isWhatsAppOrderingOpen,
  loadMenuStoreSettings,
  upsertMenuStoreSettings,
} from './store-settings';
import {
  buildMetaCatalogCsv,
  buildPublicSiteCardapioPayload,
} from './unified-catalog';
import {
  getMetaWhatsAppCommerceSettings,
  syncMenuItemsToMetaCatalog,
  syncMetaWhatsAppCommerceSettings,
} from './meta-catalog-sync';
import { loadMenuSummaryForAi } from '@/lib/ai/menu-summary';
import { createAttendantToolExecutor } from '@/lib/ai/attendant-tools';
import { processFreeTextOrderInbound } from '@/lib/orders/text-order-flow';

const sentTexts = vi.hoisted(() => [] as Array<{ to: string; text: string }>);

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (val: string) => `decrypted_${val}`,
}));

vi.mock('@/lib/whatsapp/meta-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/whatsapp/meta-api')>();
  return {
    ...actual,
    sendTextMessage: vi.fn(async ({ to, text }: { to: string; text: string }) => {
      sentTexts.push({ to, text });
      return { messageId: `wamid.${sentTexts.length}` };
    }),
  };
});

describe('CRM Omnichannel Store & Menu Pause Controls (Site + Meta + WhatsApp/IA)', () => {
  it('projects lojaAberta=false and blocks all items on Site while preserving disponivelCadastro', () => {
    const payload = buildPublicSiteCardapioPayload(
      [
        {
          id: 'uuid-carne',
          name: 'Empanada de Carne com Ovos',
          price: 14,
          category: 'Empanadas Salgadas',
          is_available: true,
        },
        {
          id: 'uuid-chocolate',
          name: 'Empanada de Chocolate ao Leite com Morango',
          price: 16.9,
          category: 'Empanadas Doces',
          is_available: false,
        },
      ],
      {
        isStoreOpen: false,
        siteEnabled: true,
        pauseReason: 'Forno em manutenção! Voltamos às 19h30.',
      }
    );

    expect(payload.lojaAberta).toBe(false);
    expect(payload.motivoPausa).toBe('Forno em manutenção! Voltamos às 19h30.');
    const carne = payload.itens.find((i) => i.id === 'emp_carne');
    const choc = payload.itens.find((i) => i.id === 'empchocolate');
    expect(carne?.disponivel).toBe(false);
    expect(carne?.disponivelCadastro).toBe(true);
    expect(choc?.disponivel).toBe(false);
    expect(choc?.disponivelCadastro).toBe(false);
  });

  it('marks every product out of stock in Meta CSV feed when forceOutOfStock is active', () => {
    const csv = buildMetaCatalogCsv(
      [
        {
          id: '1',
          name: 'Empanada Romeu e Julieta',
          price: 14.5,
          category: 'Empanadas Doces',
          is_available: true,
        },
      ],
      undefined,
      { forceOutOfStock: true }
    );
    expect(csv).toContain('emp_romeu,Empanada Romeu e Julieta');
    expect(csv).toContain(',out of stock,new,14.50 BRL,');
  });

  it('honors catalogIdOverride and forceOutOfStock in syncMenuItemsToMetaCatalog even before migration 052', async () => {
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        fetchCalls.push({ url: String(input), init });
        return new Response(JSON.stringify({ handles: ['h-pause-all'] }), {
          status: 200,
        });
      }
    ) as typeof fetch;

    try {
      const mockDb = {
        from: (table: string) => ({
          select: (cols: string) => ({
            eq: () => ({
              maybeSingle: async () => {
                if (table === 'whatsapp_config' && cols.includes('meta_catalog_id')) {
                  return {
                    data: null,
                    error: { message: 'column whatsapp_config.meta_catalog_id does not exist' },
                  };
                }
                return {
                  data: {
                    access_token: 'enc_token',
                    waba_id: '1749718309791164',
                    phone_number_id: '1221708074349788',
                  },
                  error: null,
                };
              },
            }),
          }),
          update: () => ({
            eq: () => ({
              in: async () => ({ error: null }),
            }),
          }),
        }),
      };

      const res = await syncMenuItemsToMetaCatalog({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        supabase: mockDb as any,
        accountId: 'acc-1',
        catalogIdOverride: '112233445566',
        forceOutOfStock: true,
        items: [
          {
            id: 'uuid-carne',
            name: 'Empanada de Carne com Ovos',
            price: 14,
            category: 'Empanadas Salgadas',
            is_available: true,
          },
        ],
      });

      expect(res.synced).toBe(true);
      expect(res.catalogId).toBe('112233445566');
      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0].url).toBe(
        'https://graph.facebook.com/v21.0/112233445566/items_batch'
      );
      const body = JSON.parse(String(fetchCalls[0].init?.body));
      expect(body.requests[0].data.availability).toBe('out of stock');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('toggles and reads Meta WhatsApp commerce settings (is_cart_enabled & is_catalog_visible)', async () => {
    const fetchCalls: Array<{ url: string; method: string; body?: string }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method || 'GET';
        fetchCalls.push({
          url: String(input),
          method,
          body: init?.body ? String(init.body) : undefined,
        });
        if (method === 'POST') {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            data: [{ id: 'cfg-1', is_cart_enabled: false, is_catalog_visible: true }],
          }),
          { status: 200 }
        );
      }
    ) as typeof fetch;

    try {
      const mockDb = {
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  access_token: 'enc_token',
                  waba_id: '1749718309791164',
                  phone_number_id: '1221708074349788',
                  meta_catalog_id: null,
                },
                error: null,
              }),
            }),
          }),
        }),
      };

      const updateRes = await syncMetaWhatsAppCommerceSettings({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        supabase: mockDb as any,
        accountId: 'acc-1',
        isCatalogVisible: true,
        isCartEnabled: false,
      });

      expect(updateRes.updated).toBe(true);
      expect(fetchCalls[0]).toMatchObject({
        url: 'https://graph.facebook.com/v21.0/1221708074349788/whatsapp_commerce_settings',
        method: 'POST',
      });
      expect(JSON.parse(fetchCalls[0].body!)).toEqual({
        is_catalog_visible: true,
        is_cart_enabled: false,
      });

      const readRes = await getMetaWhatsAppCommerceSettings(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        mockDb as any,
        'acc-1'
      );
      expect(readRes).toMatchObject({
        available: true,
        isCatalogVisible: true,
        isCartEnabled: false,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('loads and upserts store pause settings and handles missing table gracefully', async () => {
    const missingTableDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: null,
              error: { code: '42P01', message: 'relation "public.menu_store_settings" does not exist' },
            }),
          }),
        }),
      }),
    };

    const fallback = await loadMenuStoreSettings(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      missingTableDb as any,
      'acc-1'
    );
    expect(fallback.is_store_open).toBe(true);
    expect(fallback.schema_ready).toBe(false);
    expect(isSiteOrderingOpen(fallback)).toBe(true);
    expect(isMetaCartOpen(fallback)).toBe(true);
    expect(isWhatsAppOrderingOpen(fallback)).toBe(true);

    let storedRow: Record<string, unknown> | null = null;
    const memoryDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: storedRow, error: null }),
          }),
        }),
        upsert: (payload: Record<string, unknown>) => {
          storedRow = { ...payload };
          return {
            select: () => ({
              single: async () => ({ data: storedRow, error: null }),
            }),
          };
        },
      }),
    };

    const paused = await upsertMenuStoreSettings(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      memoryDb as any,
      'acc-1',
      {
        is_store_open: false,
        pause_reason: 'Encerramos por hoje! Voltamos amanhã às 18h.',
      }
    );

    expect(paused.persisted).toBe(true);
    expect(paused.settings.is_store_open).toBe(false);
    expect(isSiteOrderingOpen(paused.settings)).toBe(false);
    expect(isMetaCartOpen(paused.settings)).toBe(false);
    expect(isWhatsAppOrderingOpen(paused.settings)).toBe(false);
    expect(formatStorePausedCustomerNotice(paused.settings)).toContain(
      'Encerramos por hoje! Voltamos amanhã às 18h.'
    );
    expect(
      formatStorePausedCustomerNotice({
        ...paused.settings,
        pause_reason: null,
      })
    ).toContain(DEFAULT_STORE_PAUSE_MESSAGE);
  });

  it('blocks new cart creation in AI Attendant and injects pause banner into AI menu summary when store is paused', async () => {
    const pausedDb = {
      from: (table: string) => {
        const query: Record<string, unknown> = {
          select: () => query,
          eq: () => query,
          maybeSingle: async () => {
            if (table === 'menu_store_settings') {
              return {
                data: {
                  account_id: 'acc-1',
                  is_store_open: false,
                  pause_reason: 'Forno lotado! Voltamos em 20 min.',
                  site_enabled: true,
                  meta_catalog_visible: true,
                  meta_cart_enabled: true,
                  whatsapp_orders_enabled: true,
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
          then: (resolve: (v: unknown) => unknown) =>
            Promise.resolve(
              table === 'menu_items'
                ? {
                    data: [
                      {
                        id: 'uuid-carne',
                        name: 'Empanada de Carne com Ovos',
                        price: 14,
                        is_available: true,
                      },
                    ],
                    error: null,
                  }
                : { data: [], error: null }
            ).then(resolve),
        };
        return query;
      },
    };

    const summary = await loadMenuSummaryForAi(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      pausedDb as any,
      'acc-1'
    );
    expect(summary).toContain('PEDIDOS PAUSADOS');
    expect(summary).toContain('Forno lotado! Voltamos em 20 min.');
    expect(summary).not.toContain('Cardápio oficial disponível agora');

    const executor = createAttendantToolExecutor({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      db: pausedDb as any,
      accountId: 'acc-1',
      conversationId: 'conv-1',
      contactId: 'contact-1',
      inboundMessageId: 'wamid-in-1',
      inboundText: 'Quero 2 empanadas de carne',
    });

    const toolOut = JSON.parse(
      await executor.onToolCall({
        id: 'call-1',
        name: 'atualizar_rascunho_pedido',
        input: { action: 'apply_text', text: '2 carne' },
      })
    );
    expect(toolOut.storePaused).toBe(true);
    expect(toolOut.notice).toContain('Forno lotado! Voltamos em 20 min.');
  });

  it('replies with store_paused notice on WhatsApp free-text & Site orders when store is paused without opening a draft', async () => {
    sentTexts.length = 0;
    const mockDb = {
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
            maybeSingle: async () => {
              if (table === 'menu_store_settings') {
                return {
                  data: {
                    account_id: 'acc-1',
                    is_store_open: false,
                    pause_reason: 'Fechamos por hoje! Voltamos amanhã às 18h.',
                    whatsapp_orders_enabled: true,
                  },
                  error: null,
                };
              }
              return { data: null, error: null };
            },
          }),
        }),
        insert: () => Promise.resolve({ error: null }),
        update: () => ({
          eq: () => ({
            eq: () => Promise.resolve({ error: null }),
          }),
        }),
      }),
    };

    const result = await processFreeTextOrderInbound({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      supabase: mockDb as any,
      accountId: 'acc-1',
      userId: 'user-1',
      contactRecord: { id: 'contact-1', name: 'Rafael', phone: '5511999990000' },
      contactName: 'Rafael',
      senderPhone: '5511999990000',
      conversationId: 'conv-1',
      inboundText: 'Quero 2 empanadas de carne',
      inboundMessageId: 'wamid-paused-1',
      inboundTimestamp: new Date().toISOString(),
      phoneNumberId: '1221708074349788',
      accessToken: 'tok',
    });

    expect(result).toEqual({ handled: true, outcome: 'store_paused' });
    expect(sentTexts).toHaveLength(1);
    expect(sentTexts[0].text).toContain(
      'Fechamos por hoje! Voltamos amanhã às 18h.'
    );
  });
});
