import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ACCOUNT_A = '00000000-0000-0000-0000-0000000000a1';
const ACCOUNT_B = '00000000-0000-0000-0000-0000000000b1';
const OWNER_A = '00000000-0000-0000-0000-000000000011';
const ADMIN_A = '00000000-0000-0000-0000-000000000012';
const AGENT_A = '00000000-0000-0000-0000-000000000013';
const VIEWER_A = '00000000-0000-0000-0000-000000000014';
const OWNER_B = '00000000-0000-0000-0000-000000000021';
const MENU_ITEM_A = '00000000-0000-0000-0000-000000000101';
const ORDER_A = '00000000-0000-0000-0000-000000000201';

let db: PGlite;

async function asAuthenticatedUser<T>(
  userId: string,
  fn: () => Promise<T>
): Promise<T> {
  await db.exec(`SET ROLE authenticated;`);
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false);`, [
    userId,
  ]);
  try {
    return await fn();
  } finally {
    await db.exec(`RESET ROLE;`);
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '', false);`);
  }
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE SCHEMA auth;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
    LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;

    GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;

    CREATE TYPE account_role_enum AS ENUM ('owner', 'admin', 'agent', 'viewer');

    CREATE TABLE public.accounts (
      id uuid PRIMARY KEY,
      name text NOT NULL,
      owner_user_id uuid NOT NULL
    );

    CREATE TABLE public.profiles (
      user_id uuid PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
      account_role account_role_enum NOT NULL
    );

    CREATE OR REPLACE FUNCTION public.is_account_member(
      target_account_id uuid,
      min_role account_role_enum DEFAULT 'viewer'
    ) RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = public
    AS $$
      SELECT EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.user_id = auth.uid()
          AND p.account_id = target_account_id
          AND CASE p.account_role
                WHEN 'owner'  THEN 4
                WHEN 'admin'  THEN 3
                WHEN 'agent'  THEN 2
                WHEN 'viewer' THEN 1
              END
            >=
              CASE min_role
                WHEN 'owner'  THEN 4
                WHEN 'admin'  THEN 3
                WHEN 'agent'  THEN 2
                WHEN 'viewer' THEN 1
              END
      );
    $$;
    GRANT EXECUTE ON FUNCTION public.is_account_member(uuid, account_role_enum) TO authenticated, service_role;

    CREATE TABLE public.menu_items (
      id uuid PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
      name text NOT NULL,
      price numeric(10,2) NOT NULL DEFAULT 14.00,
      category text NOT NULL DEFAULT 'Empanadas Salgadas',
      is_available boolean NOT NULL DEFAULT true,
      combo_flavors_count integer NOT NULL DEFAULT 0
    );

    CREATE TABLE public.orders (
      id uuid PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
      total numeric(18,2) NOT NULL DEFAULT 28.00,
      status text NOT NULL DEFAULT 'paid'
    );

    INSERT INTO public.accounts (id, name, owner_user_id) VALUES
      ('${ACCOUNT_A}', 'La Empanadas Matriz', '${OWNER_A}'),
      ('${ACCOUNT_B}', 'Outra Loja', '${OWNER_B}');

    INSERT INTO public.profiles (user_id, account_id, account_role) VALUES
      ('${OWNER_A}', '${ACCOUNT_A}', 'owner'),
      ('${ADMIN_A}', '${ACCOUNT_A}', 'admin'),
      ('${AGENT_A}', '${ACCOUNT_A}', 'agent'),
      ('${VIEWER_A}', '${ACCOUNT_A}', 'viewer'),
      ('${OWNER_B}', '${ACCOUNT_B}', 'owner');

    INSERT INTO public.menu_items (id, account_id, name, price, category) VALUES
      ('${MENU_ITEM_A}', '${ACCOUNT_A}', 'Empanada de Carne com Ovos', 14.00, 'Empanadas Salgadas');

    INSERT INTO public.orders (id, account_id, total, status) VALUES
      ('${ORDER_A}', '${ACCOUNT_A}', 28.00, 'paid');
  `);

  const sql = readFileSync(
    'supabase/migrations/054_financial_and_menu_engineering.sql',
    'utf8'
  );
  // Proves full idempotency by executing twice
  await db.exec(sql);
  await db.exec(sql);

  await db.exec(`
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated, service_role;
  `);
}, 30000);

afterAll(async () => {
  await db?.close();
});

describe('Migration 054 — Multi-Channel Financial, iFood v3.0 Ledger, Settlements & DRE Schema', () => {
  it('seeds default multi-channel settings and 15 Food Service DRE categories idempotently', async () => {
    const settings = await db.query<{
      account_id: string;
      default_tax_pct: string;
      min_healthy_markup: string;
      channel_configs: Record<string, unknown>;
    }>(
      'SELECT account_id, default_tax_pct, min_healthy_markup, channel_configs FROM public.financial_settings WHERE account_id = $1',
      [ACCOUNT_A]
    );
    expect(settings.rows[0].account_id).toBe(ACCOUNT_A);
    expect(settings.rows[0].default_tax_pct).toBe('6.00');
    expect(settings.rows[0].min_healthy_markup).toBe('2.50');
    expect(Object.keys(settings.rows[0].channel_configs)).toEqual(
      expect.arrayContaining([
        'CARDAPIO_PROPRIO',
        'WHATSAPP',
        'IFOOD',
        'KEETA',
        '99FOOD',
      ])
    );

    const cats = await db.query<{ code: string; dre_group: string }>(
      'SELECT code, dre_group FROM public.financial_categories WHERE account_id = $1 ORDER BY sort_order ASC',
      [ACCOUNT_A]
    );
    expect(cats.rows).toHaveLength(15);
    expect(cats.rows[14]).toEqual({
      code: '6.01',
      dre_group: 'financial_expenses',
    });
  });

  it('enforces RLS (owner/admin only) across ingredients, SKU mappings, ledger events, settlements and credentials', async () => {
    const ingId = await asAuthenticatedUser(OWNER_A, async () => {
      const res = await db.query<{ id: string; loss_pct: string }>(
        `INSERT INTO public.financial_ingredients (
          account_id, name, kind, purchase_unit, purchase_qty, purchase_cost_cents, yield_pct
        ) VALUES ($1, 'Carne Bovina Acém', 'ingredient', 'kg', 1, 3800, 85)
        RETURNING id, loss_pct`,
        [ACCOUNT_A]
      );
      expect(res.rows[0].loss_pct).toBe('15.00');
      return res.rows[0].id;
    });

    await asAuthenticatedUser(ADMIN_A, async () => {
      // Mapeia external_sku do iFood
      await db.query(
        `INSERT INTO public.menu_item_channel_mappings (
          account_id, menu_item_id, channel, external_sku, channel_price_cents
        ) VALUES ($1, $2, 'IFOOD', 'IFOOD-EMP-CARNE-01', 1790)`,
        [ACCOUNT_A, MENU_ITEM_A]
      );

      // Grava evento idempotente estilo iFood Financial v3.0
      await db.query(
        `INSERT INTO public.financial_ledger_events (
          account_id, channel, external_event_id, event_type, trigger_event, direction,
          amount_cents, competence_date, expected_settlement_date, has_settlement_impact
        ) VALUES ($1, 'IFOOD', 'evt-uuid-001', 'SALE', 'ORDER_CONCLUDED', 'CREDIT', 8950, '2026-12-20', '2026-12-27', true)`,
        [ACCOUNT_A]
      );

      // Duplicata de external_event_id no mesmo canal deve falhar
      await expect(
        db.query(
          `INSERT INTO public.financial_ledger_events (
            account_id, channel, external_event_id, event_type, direction, amount_cents, competence_date
          ) VALUES ($1, 'IFOOD', 'evt-uuid-001', 'SALE', 'CREDIT', 8950, '2026-12-20')`,
          [ACCOUNT_A]
        )
      ).rejects.toThrow();

      // Grava repasse (settlement)
      await db.query(
        `INSERT INTO public.financial_settlements (
          account_id, channel, external_settlement_id, settlement_type, amount_cents, original_payment_date, status
        ) VALUES ($1, 'IFOOD', 'settle-2026-51', 'REPASSE', 142500, '2026-12-27', 'SCHEDULED')`,
        [ACCOUNT_A]
      );

      // Grava credencial encriptada do iFood
      await db.query(
        `INSERT INTO public.financial_channel_credentials (
          account_id, channel, merchant_id, client_id, client_secret_encrypted, status
        ) VALUES ($1, 'IFOOD', 'merch-123', 'client-abc', 'iv:cipher:tag', 'configured_pending_activation')`,
        [ACCOUNT_A]
      );
    });

    expect(ingId).toBeTruthy();

    // Agent A e Viewer A são bloqueados pelo RLS em todas as tabelas financeiras e credenciais
    for (const restrictedUser of [AGENT_A, VIEWER_A, OWNER_B]) {
      await asAuthenticatedUser(restrictedUser, async () => {
        expect(
          (await db.query('SELECT * FROM public.financial_ledger_events')).rows
        ).toHaveLength(0);
        expect(
          (await db.query('SELECT * FROM public.financial_settlements')).rows
        ).toHaveLength(0);
        expect(
          (
            await db.query(
              'SELECT * FROM public.financial_channel_credentials'
            )
          ).rows
        ).toHaveLength(0);
        expect(
          (await db.query('SELECT * FROM public.menu_item_channel_mappings'))
            .rows
        ).toHaveLength(0);
      });
    }
  });
});
