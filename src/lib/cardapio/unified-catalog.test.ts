import { describe, expect, it, vi } from 'vitest';
import {
  buildMetaCatalogCsv,
  buildPublicSiteCardapioPayload,
  generateSkuFromName,
  OFFICIAL_CATALOG_ITEMS,
} from './unified-catalog';
import {
  buildMetaItemsBatchRequests,
  syncMenuItemsToMetaCatalog,
} from './meta-catalog-sync';
import { catalogEntries } from '@/lib/orders/order-catalog';
import { advanceOrderDraft, type OrderDraft } from '@/lib/orders/order-draft';
import { groundCatalogOrder } from '@/lib/flows/catalog-order';

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (val: string) => `decrypted_${val}`,
}));

const emptyDraft = (): OrderDraft => ({
  id: 'draft-unified',
  version: 0,
  stage: 'collecting',
  total: 0,
  items: [],
  unresolved: [],
});

describe('Unified Menu Catalog (CRM -> WhatsApp + Site + Meta)', () => {
  it('projects active and paused items for the public site API while hiding archived items', () => {
    const payload = buildPublicSiteCardapioPayload([
      {
        id: 'uuid-romeu',
        name: 'Empanada Romeu e Julieta',
        price: 14.5,
        category: 'Empanadas Doces',
        is_available: true,
      },
      {
        id: 'uuid-carne',
        name: 'Empanada de Carne com Ovos',
        price: 14.0,
        category: 'Empanadas Salgadas',
        is_available: false,
      },
      {
        id: 'uuid-combo',
        name: 'Combo 4 Empanadas',
        price: 52.9,
        category: 'Combos',
        is_available: true,
      },
      {
        id: 'uuid-costela',
        sku: 'emp_costela',
        name: 'Empanada de Costela',
        description: 'Costela bovina desfiada',
        price: 16.5,
        category: 'Empanadas Salgadas',
        is_available: true,
        image_url: 'https://example.com/costela.webp',
      },
      {
        id: 'uuid-archived',
        sku: 'emp_antiga',
        name: 'Empanada Antiga',
        price: 14.0,
        category: 'Empanadas Salgadas',
        is_available: false,
        archived_at: '2026-12-07T00:00:00Z',
      },
    ]);

    expect(payload.itens.map((i) => i.id)).toEqual([
      'combo_quatro',
      'emp_romeu',
      'emp_carne',
      'emp_costela',
    ]);
    const pausedCarne = payload.itens.find((i) => i.id === 'emp_carne');
    expect(pausedCarne?.disponivel).toBe(false);
    const combo = payload.itens.find((i) => i.id === 'combo_quatro');
    expect(combo?.comboQtdSabores).toBe(4);
  });

  it('generates unique deterministic SKUs for new items created in CRM', () => {
    expect(
      generateSkuFromName('Empanada de Costela Desfiada', 'Empanadas Salgadas')
    ).toBe('emp_costela_desfiada');
    expect(
      generateSkuFromName(
        'Empanada de Costela Desfiada',
        'Empanadas Salgadas',
        ['emp_costela_desfiada']
      )
    ).toBe('emp_costela_desfiada_2');
    expect(generateSkuFromName('Combo Degustação', 'Combos')).toBe(
      'combo_degustacao'
    );
  });

  it('builds official Meta Commerce Manager CSV feed with in stock / out of stock status', () => {
    const csv = buildMetaCatalogCsv([
      {
        id: '1',
        name: 'Empanada Romeu e Julieta',
        price: 14.5,
        category: 'Empanadas Doces',
        is_available: true,
      },
      {
        id: '2',
        name: 'Empanada de Carne com Ovos',
        price: 14,
        category: 'Empanadas Salgadas',
        is_available: false,
      },
    ]);
    const lines = csv.split('\n');
    expect(lines[0]).toBe(
      'id,title,description,availability,condition,price,link,image_link,brand'
    );
    expect(lines[1]).toContain('emp_romeu,Empanada Romeu e Julieta');
    expect(lines[1]).toContain(',in stock,new,14.50 BRL,');
    expect(lines[2]).toContain('emp_carne,Empanada de Carne com Ovos');
    expect(lines[2]).toContain(',out of stock,new,14.00 BRL,');
  });

  it('auto-discovers Meta catalog on account WABA and pushes items_batch UPSERT & DELETE', async () => {
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      fetchCalls.push({ url, init });
      if (url.includes('/product_catalogs')) {
        return new Response(
          JSON.stringify({ data: [{ id: '9988776655', name: 'La Empanadas' }] }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ handles: ['handle-1'] }), {
        status: 200,
      });
    }) as typeof fetch;

    try {
      const mockDb = {
        from: (table: string) => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () =>
                table === 'whatsapp_config'
                  ? {
                      data: {
                        access_token: 'enc_tok',
                        waba_id: '1749718309791164',
                        meta_catalog_id: null,
                      },
                      error: null,
                    }
                  : { data: null, error: null },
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
        items: [
          {
            id: 'item-costela',
            sku: 'emp_costela',
            name: 'Empanada de Costela',
            price: 16.5,
            category: 'Empanadas Salgadas',
            is_available: false,
            image_url: 'https://example.com/costela.webp',
          },
        ],
        operation: 'UPSERT',
      });

      expect(res.synced).toBe(true);
      expect(res.catalogId).toBe('9988776655');
      expect(fetchCalls).toHaveLength(2);
      expect(fetchCalls[1].url).toBe(
        'https://graph.facebook.com/v21.0/9988776655/items_batch'
      );
      const sentBody = JSON.parse(String(fetchCalls[1].init?.body));
      expect(sentBody).toEqual({
        allow_upsert: true,
        item_type: 'PRODUCT_ITEM',
        requests: [
          {
            method: 'UPDATE',
            data: expect.objectContaining({
              id: 'emp_costela',
              title: 'Empanada de Costela',
              availability: 'out of stock',
              price: '16.50 BRL',
            }),
          },
        ],
      });

      const deleteReqs = buildMetaItemsBatchRequests(
        [
          {
            id: 'item-costela',
            sku: 'emp_costela',
            name: 'Empanada de Costela',
            price: 16.5,
            category: 'Empanadas Salgadas',
            siteCategoryId: 'salgada',
            is_available: false,
            description: null,
            image_url: 'https://example.com/costela.webp',
            aliases: [],
            combo_flavors_count: 0,
            sort_order: 1,
            archived_at: null,
            meta_sync_status: 'pending',
            meta_synced_at: null,
            meta_last_error: null,
          },
        ],
        'DELETE'
      );
      expect(deleteReqs).toEqual([
        { method: 'DELETE', data: { id: 'emp_costela' } },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('recognizes brand-new flavors, custom aliases, custom combo counts, and Meta SKUs from DB without code edits', () => {
    const dbCatalog = catalogEntries([
      ...OFFICIAL_CATALOG_ITEMS.map((item, idx) => ({
        id: `uuid-${idx}`,
        sku: item.sku,
        name: item.name,
        price: item.price,
        is_available: true,
        aliases: item.aliases,
        combo_flavors_count: item.comboFlavorsCount,
      })),
      {
        id: 'uuid-costela',
        sku: 'emp_costela',
        name: 'Empanada de Costela',
        price: 16.5,
        is_available: true,
        aliases: ['costela', 'costela bovina desfiada'],
        combo_flavors_count: 0,
      },
      {
        id: 'uuid-combo-6',
        sku: 'combo_degustacao',
        name: 'Combo Degustação',
        price: 78.0,
        is_available: true,
        aliases: ['combo degustacao'],
        combo_flavors_count: 6,
      },
    ]);

    // 1. Custom flavor + custom combo count in WhatsApp free text
    const step1 = advanceOrderDraft(
      emptyDraft(),
      'Quero 1 combo degustacao',
      dbCatalog
    );
    expect(step1.draft.stage).toBe('collecting');
    expect(step1.reply).toContain('6 sabores');

    const step2 = advanceOrderDraft(
      step1.draft,
      '3 costela bovina desfiada e 3 romeu',
      dbCatalog
    );
    expect(step2.draft.unresolved).toEqual([]);
    expect(step2.draft.stage).toBe('awaiting_address');
    expect(step2.draft.total).toBe(78);
    expect(step2.draft.items[0].notes).toContain(
      'Sabores do combo: 3x Empanada de Costela, 3x Empanada Romeu e Julieta'
    );

    // 2. Meta Catalog native order with custom SKU `emp_costela` and distinct SKUs `emp_carne`, `emp_hamburguer`, `emp_Bacon Cheeseburger`
    const grounded = groundCatalogOrder(
      [
        { retailer_id: 'emp_costela', quantity: 2, unit_price: 1 },
        { retailer_id: 'emp_carne', quantity: 1, unit_price: 1 },
        { retailer_id: 'emp_hamburguer', quantity: 1, unit_price: 1 },
        { retailer_id: 'emp_Bacon Cheeseburger', quantity: 1, unit_price: 1 },
      ],
      dbCatalog
    );
    expect(grounded.total).toBe(16.5 * 2 + 14 + 14 + 14);
    expect(grounded.items.map((i) => i.title)).toEqual([
      'Empanada de Costela',
      'Empanada de Carne com Ovos',
      'Empanada Hamburguer',
      'Empanada Bacon Cheeseburger',
    ]);

    // 3. Real site orders: Rafael (`Empanada Hamburguer [emp_hamburguer]`) + configured site combo (`Sabores: ...`)
    const siteOrderWithConfiguredCombo = `*LA EMPANADAS - NOVO PEDIDO* 🥟

*Cliente:* Rafael
*Entregar em:* Rua Alice Costa, 120 - Santa Maria, Santo André - SP
*Pagamento:* Pix

*Itens do Pedido:*
- 1x Empanada Hamburguer [emp_hamburguer]
- 1x Combo 4 Empanadas [combo_quatro]
  Sabores: 2x Empanada Carne com Ovo, 2x Empanada de Costela

*Total Estimado:* R$ 66.90

_Por favor, confirme meu pedido para iniciarmos o preparo!_ ✨`;

    const siteStep = advanceOrderDraft(
      emptyDraft(),
      siteOrderWithConfiguredCombo,
      dbCatalog
    );
    expect(siteStep.draft.unresolved).toEqual([]);
    expect(siteStep.draft.stage).toBe('awaiting_confirmation');
    expect(siteStep.draft.total).toBe(66.9);
    expect(siteStep.draft.items).toHaveLength(2);
    expect(siteStep.draft.items[1].notes).toContain(
      'Sabores do combo: 2x Empanada de Carne com Ovos, 2x Empanada de Costela'
    );
  });
});
