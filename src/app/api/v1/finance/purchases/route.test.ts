import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/v1/respond';

interface StoredEntry {
  id: string;
  category_id: string;
  description: string;
  counterparty: string | null;
  amount_cents: number;
  notes: string | null;
}

interface StoredIngredient {
  id: string;
  name: string;
  kind: string;
  purchase_unit: string;
  purchase_qty: number;
  purchase_cost_cents: number;
  supplier: string | null;
}

let grantedScopes: string[] = ['finance:read', 'finance:write'];
let entriesStore: StoredEntry[] = [];
let ingredientsStore: StoredIngredient[] = [];
let priceHistoryStore: Array<Record<string, unknown>> = [];

const mockSupabase = {
  rpc: async () => ({ data: null, error: null }),
  from: (table: string) => {
    const q = {
      select: () => q,
      eq: () => q,
      neq: () => q,
      is: () => q,
      not: () => q,
      gte: () => q,
      lte: () => q,
      order: () => q,
      limit: () => q,
      insert: (payload: Record<string, unknown>) => {
        if (table === 'financial_entries') {
          const created: StoredEntry = {
            id: `entry-${entriesStore.length + 1}`,
            category_id: String(payload.category_id),
            description: String(payload.description),
            counterparty: (payload.counterparty as string | null) ?? null,
            amount_cents: Number(payload.amount_cents),
            notes: (payload.notes as string | null) ?? null,
          };
          entriesStore.push(created);
          return {
            select: () => ({
              single: async () => ({ data: created, error: null }),
            }),
          };
        }
        if (table === 'financial_ingredients') {
          const created: StoredIngredient = {
            id: `ing-${ingredientsStore.length + 1}`,
            name: String(payload.name),
            kind: String(payload.kind),
            purchase_unit: String(payload.purchase_unit),
            purchase_qty: Number(payload.purchase_qty),
            purchase_cost_cents: Number(payload.purchase_cost_cents),
            supplier: (payload.supplier as string | null) ?? null,
          };
          ingredientsStore.push(created);
          return {
            select: () => ({
              single: async () => ({ data: created, error: null }),
            }),
          };
        }
        if (table === 'financial_ingredient_price_history') {
          priceHistoryStore.push(payload);
          return Promise.resolve({ data: payload, error: null });
        }
        return Promise.resolve({ data: payload, error: null });
      },
      update: (patch: Record<string, unknown>) => ({
        eq: () => ({
          eq: (_col: string, id: string) => {
            if (table === 'financial_ingredients') {
              const target = ingredientsStore.find((i) => i.id === id);
              if (target) Object.assign(target, patch);
            }
            return Promise.resolve({ data: null, error: null });
          },
        }),
      }),
      then: (resolve: (r: unknown) => void) => {
        if (table === 'financial_categories') {
          return resolve({
            data: [
              { id: 'cat-301', code: '3.01', direction: 'outflow' },
              { id: 'cat-302', code: '3.02', direction: 'outflow' },
              { id: 'cat-505', code: '5.05', direction: 'outflow' },
            ],
            error: null,
          });
        }
        if (table === 'financial_entries') {
          return resolve({ data: entriesStore, error: null });
        }
        if (table === 'financial_ingredients') {
          return resolve({ data: ingredientsStore, error: null });
        }
        return resolve({ data: [], error: null });
      },
    };
    return q;
  },
};

vi.mock('@/lib/auth/api-context', () => ({
  requireApiKey: async (_req: Request, requiredScope?: string) => {
    if (requiredScope && !grantedScopes.includes(requiredScope)) {
      throw new ApiError(
        'forbidden',
        `This API key is missing the '${requiredScope}' scope`,
        403
      );
    }
    return {
      authType: 'api_key',
      supabase: mockSupabase,
      accountId: 'acc-1',
      keyId: 'key-hermes',
      scopes: grantedScopes,
      createdBy: 'user-owner',
    };
  },
}));

const { POST, GET } = await import('./route');

describe('/api/v1/finance/purchases — Hermes Agent Purchase Intake & Ingredient Cost Crossing', () => {
  beforeEach(() => {
    grantedScopes = ['finance:read', 'finance:write'];
    entriesStore = [];
    ingredientsStore = [
      {
        id: 'ing-queijo',
        name: 'Queijo Muçarela',
        kind: 'ingredient',
        purchase_unit: 'kg',
        purchase_qty: 5,
        purchase_cost_cents: 20000, // R$ 40,00/kg antes
        supplier: 'Antigo',
      },
    ];
    priceHistoryStore = [];
  });

  it('enforces finance:write on POST and finance:read on GET', async () => {
    grantedScopes = ['menu:read'];
    const postRes = await POST(
      new Request('http://localhost/api/v1/finance/purchases', {
        method: 'POST',
        body: JSON.stringify({
          total_brl: 100,
          competence_date: '2026-12-22',
        }),
      })
    );
    expect(postRes.status).toBe(403);

    const getRes = await GET(
      new NextRequest('http://localhost/api/v1/finance/purchases')
    );
    expect(getRes.status).toBe(403);
  });

  it('ingests batch purchases idempotently by external_ref, maps DRE categories and updates ingredient prices + history', async () => {
    const payload = {
      auto_create_ingredients: true,
      purchases: [
        {
          external_ref: 'tg:chat1:msg101',
          supplier: 'Atacadão',
          category: 'insumos',
          total_brl: 220,
          competence_date: '2026-12-22',
          items: [
            {
              name: 'Queijo Mucarela', // sem cedilha p/ provar match normalizado!
              quantity: 5,
              unit: 'kg',
              total_brl: 220, // R$ 44,00/kg (+10% de variação!)
            },
          ],
        },
        {
          external_ref: 'tg:chat1:msg102',
          supplier: 'Coca-Cola FEMSA',
          category: 'bebidas',
          total_brl: 180,
          competence_date: '2026-12-22',
          items: [
            {
              name: 'Coca-Cola Original 350ml',
              quantity: 60,
              unit: 'un',
              total_brl: 180,
            },
          ],
        },
      ],
    };

    const firstRes = await POST(
      new Request('http://localhost/api/v1/finance/purchases', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    );
    expect(firstRes.status).toBe(201);
    const firstBody = await firstRes.json();

    expect(firstBody.data).toMatchObject({
      processedCount: 2,
      createdEntriesCount: 2,
      skippedDuplicatesCount: 0,
      totalCreatedAmountBrl: 400,
      ingredientsUpdatedCount: 1,
      ingredientsCreatedCount: 1,
    });

    // Categorias mapeadas p/ 3.01 (insumos) e 3.02 (bebidas)
    expect(entriesStore[0].category_id).toBe('cat-301');
    expect(entriesStore[1].category_id).toBe('cat-302');

    // Alerta de inflação de +10% no Queijo Muçarela e gravação no histórico
    expect(firstBody.data.priceAlerts[0]).toMatchObject({
      name: 'Queijo Muçarela',
      action: 'updated',
      previousCostBrl: 200,
      newCostBrl: 220,
      variationPct: 10,
    });
    expect(priceHistoryStore).toHaveLength(1);

    // Reenvio idêntico no Cronjob de Segunda-feira -> 0 duplicados!
    const secondRes = await POST(
      new Request('http://localhost/api/v1/finance/purchases', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    );
    expect(secondRes.status).toBe(200);
    const secondBody = await secondRes.json();
    expect(secondBody.data.createdEntriesCount).toBe(0);
    expect(secondBody.data.skippedDuplicatesCount).toBe(2);
    expect(entriesStore).toHaveLength(2);
  });
});
