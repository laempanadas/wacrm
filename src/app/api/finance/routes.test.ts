import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountRole } from '@/lib/auth/roles';

let currentRole: AccountRole = 'admin';
let isAuthenticated = true;

const mockDb = {
  from: (table: string) => {
    const q = {
      select: () => q,
      eq: () => q,
      neq: () => q,
      is: () => q,
      in: () => q,
      gte: () => q,
      lte: () => q,
      order: () => q,
      limit: () => q,
      maybeSingle: async () => {
        if (table === 'financial_settings') {
          return {
            data: {
              account_id: 'acc-1',
              default_tax_pct: 6,
              default_delivery_rider_cost_cents: 800,
              target_cmv_pct: 30,
              min_healthy_markup: 2.5,
              target_profit_pct: 15,
              fixed_cost_allocation_pct: 25,
              default_payment_fee_pct: 3.49,
              payment_fee_rules: {},
              channel_configs: {},
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
      then: (resolve: (r: unknown) => void) => {
        if (table === 'financial_categories') {
          return resolve({
            data: [
              {
                id: 'cat-1',
                account_id: 'acc-1',
                code: '1.01',
                name: 'Vendas Delivery',
                direction: 'inflow',
                dre_group: 'gross_revenue',
                is_system: true,
                sort_order: 10,
              },
            ],
            error: null,
          });
        }
        if (table === 'menu_items') {
          return resolve({
            data: [
              {
                id: 'mi-1',
                sku: 'emp_carne',
                name: 'Empanada de Carne com Ovos',
                price: 14,
                category: 'Empanadas Salgadas',
                is_available: true,
                combo_flavors_count: 0,
              },
            ],
            error: null,
          });
        }
        return resolve({ data: [], error: null });
      },
    };
    return q;
  },
  rpc: async () => ({ data: null, error: null }),
};

vi.mock('@/lib/auth/account', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/auth/account')>(
      '@/lib/auth/account'
    );
  const roles =
    await vi.importActual<typeof import('@/lib/auth/roles')>(
      '@/lib/auth/roles'
    );
  return {
    ...actual,
    requireRole: async (min: AccountRole) => {
      if (!isAuthenticated) throw new actual.UnauthorizedError();
      if (!roles.hasMinRole(currentRole, min)) {
        throw new actual.ForbiddenError(
          `This action requires the '${min}' role or higher`
        );
      }
      return {
        supabase: mockDb,
        userId: 'user-1',
        accountId: 'acc-1',
        role: currentRole,
        account: { id: 'acc-1', name: 'La Empanadas' },
      };
    },
  };
});

import { GET as getSettings } from './settings/route';
import { GET as getMenuCosts } from './menu-costs/route';
import { GET as getDre } from './dre/route';
import { GET as getEntries } from './entries/route';
import { GET as getIngredients } from './ingredients/route';
import { GET as getSubrecipes } from './subrecipes/route';
import { GET as getLedger } from './ledger/route';
import { GET as getSettlements } from './settlements/route';
import { GET as getIntegrations } from './integrations/route';
import { POST as postIfoodTest } from './integrations/ifood/test-connection/route';
import { POST as postIfoodAuthorize } from './integrations/ifood/authorize/route';
import { POST as postIfoodSync } from './integrations/ifood/sync/route';
import { GET as getIfoodRecon } from './integrations/ifood/reconciliation/route';

beforeEach(() => {
  currentRole = 'admin';
  isAuthenticated = true;
});

describe('/api/finance/* RBAC & Multi-Channel Endpoints Enforcement', () => {
  it('blocks unauthenticated requests with 401 across all finance endpoints', async () => {
    isAuthenticated = false;
    const req = new NextRequest('http://localhost/api/finance/dre');
    expect((await getSettings()).status).toBe(401);
    expect((await getMenuCosts()).status).toBe(401);
    expect((await getDre(req)).status).toBe(401);
    expect((await getEntries(req)).status).toBe(401);
    expect((await getIngredients()).status).toBe(401);
    expect((await getSubrecipes()).status).toBe(401);
    expect((await getLedger(req)).status).toBe(401);
    expect((await getSettlements(req)).status).toBe(401);
    expect((await getIntegrations()).status).toBe(401);
    expect((await postIfoodTest()).status).toBe(401);
    expect((await postIfoodAuthorize(req)).status).toBe(401);
    expect((await postIfoodSync(req)).status).toBe(401);
    expect((await getIfoodRecon(req)).status).toBe(401);
  });

  it.each(['viewer', 'agent'] as const)(
    'strictly blocks %s role with 403 Forbidden across all finance endpoints',
    async (role) => {
      currentRole = role;
      const req = new NextRequest('http://localhost/api/finance/dre');
      expect((await getSettings()).status).toBe(403);
      expect((await getMenuCosts()).status).toBe(403);
      expect((await getDre(req)).status).toBe(403);
      expect((await getEntries(req)).status).toBe(403);
      expect((await getIngredients()).status).toBe(403);
      expect((await getSubrecipes()).status).toBe(403);
      expect((await getLedger(req)).status).toBe(403);
      expect((await getSettlements(req)).status).toBe(403);
      expect((await getIntegrations()).status).toBe(403);
      expect((await postIfoodTest()).status).toBe(403);
      expect((await postIfoodAuthorize(req)).status).toBe(403);
      expect((await postIfoodSync(req)).status).toBe(403);
      expect((await getIfoodRecon(req)).status).toBe(403);
    }
  );

  it.each(['admin', 'owner'] as const)(
    'allows %s role to load multi-channel DRE, Ledger, Settlements and Integrations',
    async (role) => {
      currentRole = role;
      const req = new NextRequest(
        'http://localhost/api/finance/dre?start=2026-12-01&end=2026-12-31&regime=competence&channel=TODOS'
      );
      expect((await getSettings()).status).toBe(200);
      expect((await getLedger(req)).status).toBe(200);
      expect((await getSettlements(req)).status).toBe(200);

      const intRes = await getIntegrations();
      expect(intRes.status).toBe(200);
      const intJson = await intRes.json();
      expect(intJson.integrations.map((i: { channel: string }) => i.channel)).toEqual([
        'IFOOD',
        'KEETA',
        '99FOOD',
      ]);

      const dreRes = await getDre(req);
      expect(dreRes.status).toBe(200);
      const payload = await dreRes.json();
      expect(payload.dre.lines).toHaveLength(12);
      expect(payload.dre.channelFilter).toBe('TODOS');
      expect(payload.menuEngineering.items).toHaveLength(1);
    }
  );
});
