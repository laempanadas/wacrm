'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import {
  TrendingUp,
  Download,
  RefreshCw,
  ShieldAlert,
  Database,
  Scale,
  Calculator,
  ChefHat,
  Receipt,
  Settings2,
  Plug,
} from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { canAccessFinance } from '@/lib/auth/roles';
import { DEFAULT_FINANCIAL_SETTINGS } from '@/lib/finance/cost-engine';
import { fromCents } from '@/lib/finance/money';
import type {
  ChannelCredentialStatusView,
  ComputedMenuItemCost,
  DreChannelFilter,
  DreCmvBasis,
  DreRegime,
  DreReport,
  FinancialCategory,
  FinancialEntry,
  FinancialIngredient,
  FinancialLedgerEvent,
  FinancialSettings,
  FinancialSettlement,
  FinancialSubrecipe,
  MenuEngineeringReport,
  MenuItemChannelMapping,
  MenuItemCostSheet,
  MenuItemForCosting,
} from '@/lib/finance/types';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DreTab } from './dre-tab';
import { MenuEngineeringTab } from './menu-engineering-tab';
import { IngredientsSubrecipesTab } from './ingredients-subrecipes-tab';
import { EntriesTab } from './entries-tab';
import { IntegrationsTab } from './integrations-tab';
import { FinanceSettingsTab } from './finance-settings-tab';

function defaultMonthBounds(): { start: string; end: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  return {
    start: new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10),
    end: new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10),
  };
}

export function FinanceHub() {
  const { profileLoading, accountRole } = useAuth();
  const initialBounds = defaultMonthBounds();

  const [activeTab, setActiveTab] = useState<string>('dre');
  const [periodStart, setPeriodStart] = useState(initialBounds.start);
  const [periodEnd, setPeriodEnd] = useState(initialBounds.end);
  const [regime, setRegime] = useState<DreRegime>('competence');
  const [cmvBasis, setCmvBasis] = useState<DreCmvBasis>('theoretical');
  const [channelFilter, setChannelFilter] =
    useState<DreChannelFilter>('TODOS');

  const [loadingDre, setLoadingDre] = useState(true);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [reconciling, setReconciling] = useState(false);

  const [migrationPending, setMigrationPending] = useState(false);
  const [unreconciledOrdersCount, setUnreconciledOrdersCount] = useState(0);

  const [dre, setDre] = useState<DreReport | null>(null);
  const [menuEngineering, setMenuEngineering] =
    useState<MenuEngineeringReport | null>(null);
  const [settings, setSettings] = useState<FinancialSettings>({
    account_id: '',
    ...DEFAULT_FINANCIAL_SETTINGS,
  });
  const [categories, setCategories] = useState<FinancialCategory[]>([]);
  const [computedCosts, setComputedCosts] = useState<ComputedMenuItemCost[]>(
    []
  );
  const [costSheets, setCostSheets] = useState<MenuItemCostSheet[]>([]);
  const [channelMappings, setChannelMappings] = useState<
    MenuItemChannelMapping[]
  >([]);
  const [ingredients, setIngredients] = useState<FinancialIngredient[]>([]);
  const [subrecipes, setSubrecipes] = useState<FinancialSubrecipe[]>([]);
  const [entries, setEntries] = useState<FinancialEntry[]>([]);
  const [ledgerEvents, setLedgerEvents] = useState<FinancialLedgerEvent[]>([]);
  const [settlements, setSettlements] = useState<FinancialSettlement[]>([]);
  const [integrations, setIntegrations] = useState<
    ChannelCredentialStatusView[]
  >([]);
  const [activeEmpanadaAvgCmvCents, setActiveEmpanadaAvgCmvCents] = useState(0);

  const hasAccess = Boolean(accountRole && canAccessFinance(accountRole));

  const loadDreAndMatrix = useCallback(async () => {
    if (!hasAccess) return;
    setLoadingDre(true);
    try {
      const qs = new URLSearchParams({
        start: periodStart,
        end: periodEnd,
        regime,
        cmvBasis,
        channel: channelFilter,
      });
      const res = await fetch(`/api/finance/dre?${qs.toString()}`);
      if (!res.ok) return;
      const data = await res.json();
      setDre(data.dre ?? null);
      setMenuEngineering(data.menuEngineering ?? null);
      setUnreconciledOrdersCount(Number(data.unreconciledOrdersCount) || 0);
      if (typeof data.migrationPending === 'boolean') {
        setMigrationPending(data.migrationPending);
      }
    } catch (err) {
      console.error('[finance] falha ao carregar DRE:', err);
    } finally {
      setLoadingDre(false);
    }
  }, [hasAccess, periodStart, periodEnd, regime, cmvBasis, channelFilter]);

  const loadOperationalData = useCallback(async () => {
    if (!hasAccess) return;
    setLoadingCatalog(true);
    try {
      const [
        settingsRes,
        costsRes,
        entriesRes,
        ledgerRes,
        settlementsRes,
        integrationsRes,
      ] = await Promise.all([
        fetch('/api/finance/settings'),
        fetch('/api/finance/menu-costs'),
        fetch('/api/finance/entries'),
        fetch('/api/finance/ledger'),
        fetch('/api/finance/settlements'),
        fetch('/api/finance/integrations'),
      ]);

      if (settingsRes.ok) {
        const sJson = await settingsRes.json();
        if (sJson.settings) setSettings(sJson.settings);
        if (Array.isArray(sJson.categories)) setCategories(sJson.categories);
        if (typeof sJson.migrationPending === 'boolean') {
          setMigrationPending(sJson.migrationPending);
        }
      }

      if (costsRes.ok) {
        const cJson = await costsRes.json();
        setComputedCosts(cJson.computedCosts ?? []);
        setCostSheets(cJson.costSheets ?? []);
        setChannelMappings(cJson.channelMappings ?? []);
        setIngredients(cJson.ingredients ?? []);
        setSubrecipes(cJson.subrecipes ?? []);
        setActiveEmpanadaAvgCmvCents(
          Number(cJson.activeEmpanadaSimpleAvgCmvCents) || 0
        );
      }

      if (entriesRes.ok) {
        const eJson = await entriesRes.json();
        setEntries(eJson.entries ?? []);
      }

      if (ledgerRes.ok) {
        const lJson = await ledgerRes.json();
        setLedgerEvents(lJson.events ?? []);
      }

      if (settlementsRes.ok) {
        const stJson = await settlementsRes.json();
        setSettlements(stJson.settlements ?? []);
      }

      if (integrationsRes.ok) {
        const iJson = await integrationsRes.json();
        setIntegrations(iJson.integrations ?? []);
      }
    } catch (err) {
      console.error('[finance] falha ao carregar dados operacionais:', err);
    } finally {
      setLoadingCatalog(false);
    }
  }, [hasAccess]);

  const refreshAll = useCallback(() => {
    void loadOperationalData();
    void loadDreAndMatrix();
  }, [loadOperationalData, loadDreAndMatrix]);

  useEffect(() => {
    if (hasAccess) {
      void loadOperationalData();
    }
  }, [hasAccess, loadOperationalData]);

  useEffect(() => {
    if (hasAccess) {
      void loadDreAndMatrix();
    }
  }, [hasAccess, loadDreAndMatrix]);

  const handleReconcileOrders = async () => {
    setReconciling(true);
    try {
      const res = await fetch('/api/finance/reconcile-orders', {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao sincronizar pedidos históricos.');
        return;
      }
      toast.success(
        `${json.created} snapshot(s) financeiro(s) congelado(s) de ${json.scanned} pedido(s) pago(s)!`
      );
      refreshAll();
    } catch {
      toast.error('Erro ao sincronizar pedidos históricos.');
    } finally {
      setReconciling(false);
    }
  };

  const handleExportDreCsv = () => {
    if (!dre) return;
    const header = [
      'Linha DRE',
      'Canal Filtro',
      'Valor (BRL)',
      '% AV Receita Bruta',
      '% AV Receita Liquida',
      '% AH Periodo Anterior',
    ];
    const rows = dre.lines.map((l) => [
      `"${l.label.replace(/"/g, '""')}"`,
      dre.channelFilter,
      fromCents(l.amountCents).toFixed(2),
      l.pctOfGrossRevenue.toFixed(2),
      l.pctOfNetRevenue.toFixed(2),
      l.horizontalChangePct !== null && l.horizontalChangePct !== undefined
        ? l.horizontalChangePct.toFixed(2)
        : '',
    ]);
    const csv = [header.join(';'), ...rows.map((r) => r.join(';'))].join('\n');
    const blob = new Blob([`\uFEFF${csv}`], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dre-multicanal-${dre.channelFilter}-${dre.regime}-${periodStart}-a-${periodEnd}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (profileLoading) {
    return (
      <div className="space-y-4">
        <div className="bg-card border-border h-20 animate-pulse rounded-xl border" />
        <div className="bg-card border-border h-96 animate-pulse rounded-xl border" />
      </div>
    );
  }

  if (!hasAccess) {
    return (
      <div className="mx-auto max-w-lg py-16">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldAlert className="text-destructive size-5" />
              Acesso Restrito à Diretoria
            </CardTitle>
            <CardDescription>
              O módulo de Gestão Financeira, Engenharia de Cardápio (CMV/Markup)
              e DRE Gerencial é exclusivo para perfis <strong>Dono</strong> e{' '}
              <strong>Admin</strong>.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href="/dashboard"
              className="bg-primary text-primary-foreground inline-flex h-9 items-center rounded-lg px-4 text-sm font-medium"
            >
              Voltar ao Painel
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  const menuItemsForSimulator: MenuItemForCosting[] = computedCosts.map(
    (c) => ({
      id: c.menuItemId,
      sku: c.sku,
      name: c.name,
      price: fromCents(c.priceCents),
      category: c.category,
      is_available: c.isAvailable,
      combo_flavors_count: c.comboFlavorsCount,
    })
  );

  return (
    <div className="space-y-5">
      {/* Cabeçalho */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-foreground flex items-center gap-2.5 text-2xl font-bold">
            <TrendingUp className="text-primary size-6" />
            Gestão Financeira Multi-Canal, CMV & DRE
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            DRE Gerencial por Canal (Cardápio Próprio, WhatsApp, iFood, Keeta,
            99Food), Fichas Técnicas, Markup e Conciliação de Repasses.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!migrationPending && unreconciledOrdersCount > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleReconcileOrders}
              disabled={reconciling}
            >
              <RefreshCw
                className={`mr-1.5 size-3.5 ${reconciling ? 'animate-spin' : ''}`}
              />
              Congelar {unreconciledOrdersCount} Pedido(s)
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleExportDreCsv}
            disabled={!dre}
          >
            <Download className="mr-1.5 size-3.5" />
            Exportar DRE (CSV)
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={refreshAll}
            disabled={loadingDre || loadingCatalog}
          >
            <RefreshCw
              className={`mr-1.5 size-3.5 ${loadingDre || loadingCatalog ? 'animate-spin' : ''}`}
            />
            Atualizar
          </Button>
        </div>
      </div>

      {migrationPending && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs">
          <Database className="mt-0.5 size-4 shrink-0 text-amber-500" />
          <div>
            <p className="text-foreground font-semibold">
              Modo Visualização em Tempo Real — Migration 054 aguardando
              aplicação no Supabase
            </p>
            <p className="text-muted-foreground mt-0.5">
              As vendas pagas do Cardápio Próprio e WhatsApp já estão sendo
              consolidadas ao vivo. Aplique{' '}
              <code className="font-mono">
                supabase/migrations/054_financial_and_menu_engineering.sql
              </code>{' '}
              para persistir fichas técnicas, despesas, ledger e credenciais.
            </p>
          </div>
        </div>
      )}

      {/* Abas Principais */}
      <Tabs
        value={activeTab}
        onValueChange={(val) => typeof val === 'string' && setActiveTab(val)}
      >
        <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1 p-1 sm:w-fit">
          <TabsTrigger value="dre" className="px-3 py-1.5">
            <Scale className="size-3.5" />
            Dashboard DRE
          </TabsTrigger>
          <TabsTrigger value="engenharia" className="px-3 py-1.5">
            <Calculator className="size-3.5" />
            Engenharia (CMV & Canais)
          </TabsTrigger>
          <TabsTrigger value="insumos" className="px-3 py-1.5">
            <ChefHat className="size-3.5" />
            Insumos & Receitas
          </TabsTrigger>
          <TabsTrigger value="lancamentos" className="px-3 py-1.5">
            <Receipt className="size-3.5" />
            Caixa, Ledger & Repasses
          </TabsTrigger>
          <TabsTrigger value="integracoes" className="px-3 py-1.5">
            <Plug className="size-3.5" />
            Integrações (iFood / CSV)
          </TabsTrigger>
          <TabsTrigger value="configuracoes" className="px-3 py-1.5">
            <Settings2 className="size-3.5" />
            Taxas & Plano de Contas
          </TabsTrigger>
        </TabsList>

        <TabsContent value="dre" className="mt-4">
          <DreTab
            dre={dre}
            loading={loadingDre}
            periodStart={periodStart}
            periodEnd={periodEnd}
            regime={regime}
            cmvBasis={cmvBasis}
            channelFilter={channelFilter}
            onChangePeriod={(s, e) => {
              setPeriodStart(s);
              setPeriodEnd(e);
            }}
            onChangeRegime={setRegime}
            onChangeCmvBasis={setCmvBasis}
            onChangeChannelFilter={setChannelFilter}
          />
        </TabsContent>

        <TabsContent value="engenharia" className="mt-4">
          <MenuEngineeringTab
            computedCosts={computedCosts}
            costSheets={costSheets}
            channelMappings={channelMappings}
            ingredients={ingredients}
            subrecipes={subrecipes}
            settings={settings}
            menuEngineering={menuEngineering}
            activeEmpanadaAvgCmvCents={activeEmpanadaAvgCmvCents}
            onRefresh={refreshAll}
          />
        </TabsContent>

        <TabsContent value="insumos" className="mt-4">
          <IngredientsSubrecipesTab
            ingredients={ingredients}
            subrecipes={subrecipes}
            menuItems={menuItemsForSimulator}
            costSheets={costSheets}
            settings={settings}
            onRefresh={refreshAll}
          />
        </TabsContent>

        <TabsContent value="lancamentos" className="mt-4">
          <EntriesTab
            entries={entries}
            ledgerEvents={ledgerEvents}
            settlements={settlements}
            categories={categories}
            onRefresh={refreshAll}
          />
        </TabsContent>

        <TabsContent value="integracoes" className="mt-4">
          <IntegrationsTab
            integrations={integrations}
            onRefresh={refreshAll}
          />
        </TabsContent>

        <TabsContent value="configuracoes" className="mt-4">
          <FinanceSettingsTab
            settings={settings}
            categories={categories}
            onRefresh={refreshAll}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
