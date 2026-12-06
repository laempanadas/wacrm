import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  formatOrderSummary,
  isRepeatOrderIntent,
  rebuildOrderFromLastOrder,
  recordOrderConfirmation,
  getCustomerLastOrder,
  type CustomerLastOrder,
} from './order-history';
import type { ProductCatalogEntry } from './text-order-parser';

describe('order-history: recompra, order_items e custom fields', () => {
  const mockCatalog: ProductCatalogEntry[] = [
    { id: 'item-carne', nome: 'Empanada de Carne com Ovos', preco: 14, aliases: ['carne'] },
    { id: 'item-queijo', nome: 'Empanada de Queijo com Cebola Caramelizada', preco: 14, aliases: ['queijo com cebola'] },
    { id: 'item-coca', nome: 'Coca-Cola 350ml', preco: 8.5, aliases: ['coca'] },
  ];

  const mockUnavailableCatalog: ProductCatalogEntry[] = [
    { id: 'item-palmito', nome: 'Empanada de Palmito', preco: 14, aliases: ['palmito'] },
  ];

  describe('isRepeatOrderIntent', () => {
    it.each([
      'o mesmo de sempre',
      'quero o mesmo de sempre',
      'pode ser o de sempre',
      'repetir o último pedido',
      'repetir pedido',
      'repete aí por favor',
      'manda o mesmo',
      'quero repetir',
      'mesmo pedido',
      'igual ao ultimo',
    ])('detects repeat intent: "%s"', (phrase) => {
      expect(isRepeatOrderIntent(phrase)).toBe(true);
    });

    it.each([
      '2 carne',
      'boa noite',
      'qual o cardápio?',
      'tem entrega?',
      'pix',
      'obrigado',
    ])('does not misclassify unrelated text: "%s"', (phrase) => {
      expect(isRepeatOrderIntent(phrase)).toBe(false);
    });
  });

  describe('rebuildOrderFromLastOrder', () => {
    const baseLastOrder: CustomerLastOrder = {
      orderId: 'order-123',
      orderNumber: '#0001',
      total: 28,
      deliveryKind: 'delivery',
      deliveryAddress: 'Rua das Flores, 100 - Centro',
      createdAt: '2026-11-20T20:00:00Z',
      items: [
        {
          id: 'item-carne',
          title: 'Empanada de Carne com Ovos',
          quantity: 2,
          unitPrice: 12, // preço antigo para testar recálculo
          totalPrice: 24,
        },
      ],
      itemsSummary: '2x Empanada de Carne com Ovos',
    };

    it('recalculates total with current catalog prices and reuses address (cenário repetir pedido)', () => {
      const result = rebuildOrderFromLastOrder(baseLastOrder, mockCatalog, mockUnavailableCatalog);
      expect(result.ok).toBe(true);
      if (result.ok) {
        // Preço recalculado: 2 * 14 = 28 (em vez dos 24 antigos)
        expect(result.total).toBe(28);
        expect(result.items).toHaveLength(1);
        expect(result.items[0].unitPrice).toBe(14);
        expect(result.deliveryAddress).toBe('Rua das Flores, 100 - Centro');
        expect(result.deliveryKind).toBe('delivery');
        expect(result.summary).toBe('2x Empanada de Carne com Ovos');
      }
    });

    it('blocks repeat when an item is paused/unavailable and suggests alternatives (cenário item pausado)', () => {
      const orderWithPausedItem: CustomerLastOrder = {
        ...baseLastOrder,
        items: [
          {
            id: 'item-palmito',
            title: 'Empanada de Palmito',
            quantity: 2,
            unitPrice: 14,
            totalPrice: 28,
          },
        ],
      };

      const result = rebuildOrderFromLastOrder(orderWithPausedItem, mockCatalog, mockUnavailableCatalog);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toBe('item_paused');
        expect(result.item).toBe('Empanada de Palmito');
        expect(result.availableAlternatives).toBeDefined();
        expect(result.availableAlternatives?.length).toBeGreaterThan(0);
      }
    });

    it('reports item_missing when item was removed from catalog', () => {
      const orderWithOldItem: CustomerLastOrder = {
        ...baseLastOrder,
        items: [
          {
            id: 'item-inexistente',
            title: 'Sabor Descontinuado',
            quantity: 1,
            unitPrice: 10,
            totalPrice: 10,
          },
        ],
      };

      const result = rebuildOrderFromLastOrder(orderWithOldItem, mockCatalog, mockUnavailableCatalog);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toBe('item_missing');
        expect(result.item).toBe('Sabor Descontinuado');
      }
    });

    it('blocks auto-repeat when orders.items is an unstructured dirty text blob', () => {
      const dirtyLastOrder: CustomerLastOrder = {
        ...baseLastOrder,
        items: [
          {
            title: '• 2x Empanada de Calabresa com Cream Cheese 1 carne comvo, 1 coca cola 1,5lts',
            quantity: 1,
            unitPrice: 50,
            totalPrice: 50,
          },
        ],
        itemsSummary: '2x Empanada de Calabresa com Cream Cheese 1 carne comvo, 1 coca cola 1,5lts',
        isStructuredItems: false,
      };

      const result = rebuildOrderFromLastOrder(dirtyLastOrder, mockCatalog, mockUnavailableCatalog);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toBe('unrecognized_items');
        expect(result.summary).toBe(
          '2x Empanada de Calabresa com Cream Cheese 1 carne comvo, 1 coca cola 1,5lts'
        );
      }
    });
  });

  describe('formatOrderSummary', () => {
    it('cleans duplicate "1x " prefix, bullets, and extra spaces in free text (exemplo 1)', () => {
      expect(
        formatOrderSummary(
          '1x • 2x Empanada de Calabresa com Cream Cheese 1 carne comvo, 1  coca cola 1,5lts'
        )
      ).toBe('2x Empanada de Calabresa com Cream Cheese 1 carne comvo, 1 coca cola 1,5lts');
    });

    it('removes <br>, bullets, prices and resolves emp_carne internal code (exemplo 2)', () => {
      const menuItems = [
        { id: 'item-1', name: 'Empanada de Carne' },
        { id: 'item-2', name: 'Empanada de Calabresa com Cream Cheese' },
      ];
      expect(
        formatOrderSummary(
          '1x • 4x emp_carne — R$ 56,00<br>• 4x Empanada de Calabresa com Cream Cheese — R$ 56,00',
          menuItems
        )
      ).toBe('4x Empanada de Carne, 4x Empanada de Calabresa com Cream Cheese');
    });

    it('formats structured array resolving internal codes against menu_items cleanly (exemplo 3)', () => {
      const menuItems = [
        { id: 'item-carne', name: 'Empanada de Carne' },
        { id: 'item-coca-15', name: 'Coca-Cola 1,5L' },
      ];
      expect(
        formatOrderSummary(
          [
            { id: 'emp_carne', title: 'emp_carne', quantity: 2, unitPrice: 14 },
            { id: 'item-coca-15', title: 'Coca-Cola 1,5L — R$ 18,00', quantity: 1, unitPrice: 18 },
          ],
          menuItems
        )
      ).toBe('2x Empanada de Carne, 1x Coca-Cola 1,5L');
    });
  });

  describe('recordOrderConfirmation', () => {
    it('calls confirm_and_record_order RPC successfully for primeiro pedido', async () => {
      const mockRpc = vi.fn().mockResolvedValue({
        data: {
          success: true,
          order_id: 'order-1',
          order_number: '#0001',
          total_orders: 1,
          items_summary: '2x Carne com Ovos',
          address_saved: true,
        },
        error: null,
      });

      const db = { rpc: mockRpc } as unknown as SupabaseClient;

      const result = await recordOrderConfirmation(db, {
        accountId: 'acc-1',
        contactId: 'contact-1',
        orderId: 'order-1',
        deliveryKind: 'delivery',
        deliveryAddress: 'Rua Nova, 50',
        total: 28,
        items: [{ title: 'Carne com Ovos', quantity: 2, unitPrice: 14 }],
        customerName: 'Cliente Teste',
      });

      expect(result.ok).toBe(true);
      expect(result.orderNumber).toBe('#0001');
      expect(result.totalOrders).toBe(1);
      expect(mockRpc).toHaveBeenCalledWith('confirm_and_record_order', expect.objectContaining({
        p_account_id: 'acc-1',
        p_contact_id: 'contact-1',
        p_order_id: 'order-1',
        p_delivery_address: 'Rua Nova, 50',
      }));
    });

    it('updates total_orders to 2+ for cliente recorrente', async () => {
      const mockRpc = vi.fn().mockResolvedValue({
        data: {
          success: true,
          order_id: 'order-2',
          order_number: '#0002',
          total_orders: 3,
          items_summary: '2x Carne com Ovos, 1x Coca',
          address_saved: true,
        },
        error: null,
      });

      const db = { rpc: mockRpc } as unknown as SupabaseClient;

      const result = await recordOrderConfirmation(db, {
        accountId: 'acc-1',
        contactId: 'contact-1',
        orderId: 'order-2',
        deliveryKind: 'delivery',
        deliveryAddress: 'Rua Nova, 50',
        total: 36.5,
        items: [
          { title: 'Carne com Ovos', quantity: 2, unitPrice: 14 },
          { title: 'Coca', quantity: 1, unitPrice: 8.5 },
        ],
      });

      expect(result.ok).toBe(true);
      expect(result.totalOrders).toBe(3);
    });

    it('handles fallback gracefully when RPC fails without breaking customer flow (cenário falha ao gravar)', async () => {
      // Simula falha na chamada RPC
      const mockRpc = vi.fn().mockRejectedValue(new Error('RPC connection timeout'));
      
      // Mocks de fallback
      const mockFrom = vi.fn(() => {
        const builder = {
          select: vi.fn(() => builder),
          eq: vi.fn(() => builder),
          in: vi.fn(() => builder),
          update: vi.fn(() => builder),
          insert: vi.fn().mockResolvedValue({ data: null, error: null }),
          upsert: vi.fn().mockResolvedValue({ data: null, error: null }),
          then: vi.fn((resolve) => resolve({ data: [], error: null })),
        };
        return builder;
      });

      const db = { rpc: mockRpc, from: mockFrom } as unknown as SupabaseClient;

      const result = await recordOrderConfirmation(db, {
        accountId: 'acc-1',
        contactId: 'contact-1',
        orderId: 'order-fail',
        deliveryKind: 'delivery',
        deliveryAddress: 'Av Paulista, 1000',
        total: 28,
        items: [{ title: 'Carne', quantity: 2, unitPrice: 14 }],
      });

      // O fallback direto deve manter ok: true para não travar o cliente
      expect(result.ok).toBe(true);
      expect(result.itemsSummary).toContain('2x Carne');
    });

    it('does not overwrite existing address with empty in retirada mode (cenário não sobrescrever com vazio)', async () => {
      const mockRpc = vi.fn().mockResolvedValue({
        data: {
          success: true,
          order_id: 'order-retirada',
          order_number: '#0003',
          total_orders: 1,
          items_summary: '1x Queijo',
          address_saved: false,
        },
        error: null,
      });

      const db = { rpc: mockRpc } as unknown as SupabaseClient;

      const result = await recordOrderConfirmation(db, {
        accountId: 'acc-1',
        contactId: 'contact-1',
        orderId: 'order-retirada',
        deliveryKind: 'retirada',
        deliveryAddress: undefined, // Sem endereço
        total: 14,
        items: [{ title: 'Queijo', quantity: 1, unitPrice: 14 }],
      });

      expect(result.ok).toBe(true);
      expect(mockRpc).toHaveBeenCalledWith('confirm_and_record_order', expect.objectContaining({
        p_delivery_kind: 'retirada',
        p_delivery_address: null,
      }));
    });
  });

  describe('getCustomerLastOrder', () => {
    it('reads and normalizes last order from database', async () => {
      const mockOrderRow = {
        id: 'order-last-uuid',
        order_number: '#0005',
        total: 42,
        status: 'paid',
        delivery_kind: 'delivery',
        delivery_address: 'Rua do Teste, 123',
        payment_method: 'mercado_pago',
        created_at: '2026-11-28T18:00:00Z',
        items: [
          { title: 'Empanada de Carne com Ovos', quantity: 3, unitPrice: 14 },
        ],
      };

      const db = {
        from: vi.fn((table: string) => {
          if (table === 'orders') {
            const builder: Record<string, unknown> = {
              select: () => builder,
              eq: () => builder,
              in: () => builder,
              not: () => builder,
              order: () => builder,
              limit: () => builder,
              maybeSingle: async () => ({ data: mockOrderRow, error: null }),
            };
            return builder;
          }
          if (table === 'order_items') {
            const builder = {
              select: () => builder,
              eq: async () => ({ data: [], error: null }),
            };
            return builder;
          }
          return {};
        }),
      } as unknown as SupabaseClient;

      const lastOrder = await getCustomerLastOrder(db, 'acc-1', 'contact-1');
      expect(lastOrder).not.toBeNull();
      expect(lastOrder?.orderId).toBe('order-last-uuid');
      expect(lastOrder?.orderNumber).toBe('#0005');
      expect(lastOrder?.total).toBe(42);
      expect(lastOrder?.deliveryAddress).toBe('Rua do Teste, 123');
      expect(lastOrder?.itemsSummary).toBe('3x Empanada de Carne com Ovos');
    });

    it('returns null if customer has no previous orders', async () => {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        not: () => builder,
        order: () => builder,
        limit: () => builder,
        maybeSingle: async () => ({ data: null, error: null }),
      };
      const db = {
        from: vi.fn(() => builder),
      } as unknown as SupabaseClient;

      const lastOrder = await getCustomerLastOrder(db, 'acc-1', 'new-contact');
      expect(lastOrder).toBeNull();
    });
  });
});
