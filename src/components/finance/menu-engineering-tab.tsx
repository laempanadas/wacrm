'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Star,
  Zap,
  HelpCircle,
  AlertOctagon,
  Pencil,
  Search,
  Info,
  AlertTriangle,
  Store,
  Loader2,
  Sparkles,
} from 'lucide-react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatCentsBRL } from '@/lib/finance/money';
import {
  ALL_SALES_CHANNELS,
  SALES_CHANNEL_LABELS,
  type ComputedMenuItemCost,
  type FinancialIngredient,
  type FinancialSettings,
  type FinancialSubrecipe,
  type MenuEngineeringQuadrant,
  type MenuEngineeringReport,
  type MenuItemChannelMapping,
  type MenuItemCostSheet,
  type SalesChannel,
} from '@/lib/finance/types';
import { CostSheetDialog } from './cost-sheet-dialog';
import { cn } from '@/lib/utils';

interface MenuEngineeringTabProps {
  computedCosts: ComputedMenuItemCost[];
  costSheets: MenuItemCostSheet[];
  channelMappings: MenuItemChannelMapping[];
  ingredients: FinancialIngredient[];
  subrecipes: FinancialSubrecipe[];
  settings: FinancialSettings;
  menuEngineering: MenuEngineeringReport | null;
  activeEmpanadaAvgCmvCents: number;
  onRefresh: () => void;
}

const QUADRANT_META: Record<
  MenuEngineeringQuadrant,
  {
    short: string;
    icon: typeof Star;
    badgeClass: string;
  }
> = {
  star: {
    short: 'Estrela',
    icon: Star,
    badgeClass:
      'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  },
  plowhorse: {
    short: 'Cavalo',
    icon: Zap,
    badgeClass:
      'border-blue-500/40 bg-blue-500/10 text-blue-600 dark:text-blue-400',
  },
  puzzle: {
    short: 'Puzzle',
    icon: HelpCircle,
    badgeClass:
      'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400',
  },
  dog: {
    short: 'Cão',
    icon: AlertOctagon,
    badgeClass: 'border-border bg-muted text-muted-foreground',
  },
};

export function MenuEngineeringTab({
  computedCosts,
  costSheets,
  channelMappings,
  ingredients,
  subrecipes,
  settings,
  menuEngineering,
  activeEmpanadaAvgCmvCents,
  onRefresh,
}: MenuEngineeringTabProps) {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [selectedChannel, setSelectedChannel] =
    useState<SalesChannel>('CARDAPIO_PROPRIO');
  const [onlyAlerts, setOnlyAlerts] = useState(false);
  const [editingItem, setEditingItem] = useState<ComputedMenuItemCost | null>(
    null
  );
  const [bootstrapping, setBootstrapping] = useState(false);

  const handleBootstrapStructure = async () => {
    setBootstrapping(true);
    try {
      const res = await fetch('/api/finance/menu-costs/bootstrap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ overwrite_existing: false }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(
          json.error || 'Falha ao montar estrutura padrão das fichas técnicas.'
        );
        return;
      }
      const sum = json.summary;
      toast.success(
        `Estrutura montada! ${sum?.costSheetsCreatedCount ?? 0} ficha(s) criada(s) • CMV médio empanada: R$ ${Number(sum?.activeEmpanadaAvgCmvBrl ?? 0).toFixed(2)}`
      );
      onRefresh();
    } catch {
      toast.error('Erro de conexão ao estruturar fichas técnicas.');
    } finally {
      setBootstrapping(false);
    }
  };

  const categories = useMemo(() => {
    const set = new Set(computedCosts.map((c) => c.category));
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [computedCosts]);

  const matrixById = useMemo(
    () => new Map((menuEngineering?.items ?? []).map((i) => [i.menuItemId, i])),
    [menuEngineering]
  );

  const sheetByMenuId = useMemo(
    () => new Map(costSheets.map((s) => [s.menu_item_id, s])),
    [costSheets]
  );

  const healthAlerts = useMemo(() => {
    let negativeCount = 0;
    let lowMarkupCount = 0;
    for (const item of computedCosts) {
      if (!item.isConfigured) continue;
      if (item.hasAnyChannelNegativeMargin) negativeCount += 1;
      if (
        item.byChannel[selectedChannel]?.isBelowMinMarkup ||
        item.isBelowMinMarkup
      ) {
        lowMarkupCount += 1;
      }
    }
    return { negativeCount, lowMarkupCount };
  }, [computedCosts, selectedChannel]);

  const filteredItems = useMemo(() => {
    return computedCosts.filter((item) => {
      if (categoryFilter !== 'ALL' && item.category !== categoryFilter) {
        return false;
      }
      if (onlyAlerts) {
        const chData = item.byChannel[selectedChannel];
        const hasAlert =
          item.hasAnyChannelNegativeMargin ||
          chData?.isNegativeMargin ||
          chData?.isBelowMinMarkup;
        if (!hasAlert) return false;
      }
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const chSku = (
          item.byChannel[selectedChannel]?.externalSku ?? ''
        ).toLowerCase();
        if (
          !item.name.toLowerCase().includes(q) &&
          !(item.sku ?? '').toLowerCase().includes(q) &&
          !chSku.includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [
    computedCosts,
    categoryFilter,
    onlyAlerts,
    selectedChannel,
    search,
  ]);

  const chCfg = settings.channel_configs[selectedChannel];
  const configuredCount = computedCosts.filter((c) => c.isConfigured).length;

  return (
    <div className="space-y-5">
      {/* Resumo de Saúde de Margem & Média dos Combos */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardContent className="flex flex-col justify-between gap-3 pt-4 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <div className="bg-primary/10 text-primary mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg">
                <Info className="size-4" />
              </div>
              <div>
                <p className="text-foreground text-sm font-semibold">
                  CMV Médio Simples das Empanadas Ativas:{' '}
                  <span className="text-primary">
                    {formatCentsBRL(activeEmpanadaAvgCmvCents)}
                  </span>{' '}
                  / un
                </p>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  Combos calculam automaticamente{' '}
                  <strong>N × {formatCentsBRL(activeEmpanadaAvgCmvCents)}</strong>{' '}
                  + itens fixos. Markup mínimo configurado:{' '}
                  <strong>{settings.min_healthy_markup.toFixed(2)}x</strong>.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="shrink-0">
                {configuredCount} / {computedCosts.length} fichas ativas
              </Badge>
              {configuredCount < computedCosts.length && (
                <Button
                  type="button"
                  size="sm"
                  onClick={handleBootstrapStructure}
                  disabled={bootstrapping}
                >
                  {bootstrapping ? (
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="mr-1.5 size-3.5" />
                  )}
                  Estruturar Fichas Padrão
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        <Card
          className={cn(
            (healthAlerts.negativeCount > 0 ||
              healthAlerts.lowMarkupCount > 0) &&
              'border-amber-500/40 bg-amber-500/5'
          )}
        >
          <CardContent className="flex items-center justify-between gap-3 pt-4">
            <div className="flex items-start gap-2.5 text-xs">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />
              <div>
                <p className="text-foreground font-semibold">
                  Saúde de Margem & Markup
                </p>
                <p className="text-muted-foreground mt-0.5">
                  <strong>{healthAlerts.negativeCount}</strong> c/ margem
                  negativa • <strong>{healthAlerts.lowMarkupCount}</strong>{' '}
                  abaixo de {settings.min_healthy_markup.toFixed(2)}x
                </p>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant={onlyAlerts ? 'default' : 'outline'}
              onClick={() => setOnlyAlerts((v) => !v)}
            >
              {onlyAlerts ? 'Ver Todos' : 'Filtrar Alertas'}
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Seletor de Canal do Simulador/Tabela de Preços e Margem Real */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Store className="text-primary size-4" />
                Simulador & Saúde de Margem por Canal
              </CardTitle>
              <CardDescription>
                Canal selecionado:{' '}
                <strong>{SALES_CHANNEL_LABELS[selectedChannel]}</strong> —
                Comissão <strong>{chCfg?.commission_pct ?? 0}%</strong> • Taxa
                Pagto <strong>{chCfg?.payment_fee_pct ?? 0}%</strong> • Imposto{' '}
                <strong>{chCfg?.tax_pct ?? 0}%</strong> (configure na aba Taxas
                & Plano de Contas).
              </CardDescription>
            </div>
            <div className="bg-muted flex flex-wrap gap-1 rounded-lg p-1">
              {ALL_SALES_CHANNELS.map((ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => setSelectedChannel(ch)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                    selectedChannel === ch
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {ch === 'CARDAPIO_PROPRIO'
                    ? 'Cardápio Próprio'
                    : ch === 'WHATSAPP'
                      ? 'WhatsApp'
                      : SALES_CHANNEL_LABELS[ch]}
                </button>
              ))}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-3 p-0">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4">
            <div className="relative">
              <Search className="text-muted-foreground pointer-events-none absolute top-2.5 left-2.5 size-3.5" />
              <Input
                placeholder="Buscar produto ou external_sku..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-60 pl-8 text-xs"
              />
            </div>
            <select
              aria-label="Filtrar por categoria"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="border-input bg-background text-foreground h-8 rounded-lg border px-2.5 text-xs"
            >
              <option value="ALL">Todas as categorias</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Produto / External SKU</TableHead>
                <TableHead className="text-right">Preço no Canal</TableHead>
                <TableHead className="text-right">CMV (R$ e %)</TableHead>
                <TableHead className="text-right">Markup (x)</TableHead>
                <TableHead className="text-right">
                  Margem Contrib. ({selectedChannel})
                </TableHead>
                <TableHead className="text-right">
                  Comparativo iFood vs Próprio
                </TableHead>
                <TableHead className="text-center">Matriz</TableHead>
                <TableHead className="pr-4 text-right">Ficha / SKU</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredItems.map((item) => {
                const chMargin = item.byChannel[selectedChannel];
                const proprioMc =
                  item.byChannel.CARDAPIO_PROPRIO.contributionMarginCents;
                const ifoodMc = item.byChannel.IFOOD.contributionMarginCents;
                const matrix = matrixById.get(item.menuItemId);

                return (
                  <TableRow
                    key={item.menuItemId}
                    className={cn(
                      chMargin.isNegativeMargin && 'bg-destructive/5'
                    )}
                  >
                    <TableCell className="pl-4">
                      <div>
                        <p className="text-foreground font-medium">
                          {item.name}
                        </p>
                        <p className="text-muted-foreground text-[11px]">
                          {item.category} • SKU:{' '}
                          <span className="font-mono">
                            {chMargin.externalSku || 'não mapeado'}
                          </span>
                        </p>
                      </div>
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">
                      {formatCentsBRL(chMargin.priceCents)}
                      {chMargin.isCustomChannelPrice && (
                        <span className="text-primary ml-1 text-[10px]">
                          (canal)
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {item.isConfigured ? (
                        <div>
                          <span>{formatCentsBRL(chMargin.cmvCents)}</span>
                          <span
                            className={cn(
                              'ml-1 text-xs font-semibold',
                              chMargin.cmvPct > settings.target_cmv_pct
                                ? 'text-amber-500'
                                : 'text-emerald-500'
                            )}
                          >
                            ({chMargin.cmvPct.toFixed(1)}%)
                          </span>
                        </div>
                      ) : (
                        <span className="text-muted-foreground text-xs">
                          Sem ficha
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {item.isConfigured && chMargin.markup !== null ? (
                        <Badge
                          variant={
                            chMargin.isBelowMinMarkup
                              ? 'destructive'
                              : 'secondary'
                          }
                        >
                          {chMargin.markup.toFixed(2)}x
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground text-xs">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {item.isConfigured ? (
                        <div>
                          <span
                            className={cn(
                              'font-semibold',
                              chMargin.isNegativeMargin
                                ? 'text-destructive'
                                : 'text-emerald-600 dark:text-emerald-400'
                            )}
                          >
                            {formatCentsBRL(chMargin.contributionMarginCents)}
                          </span>
                          <span className="text-muted-foreground ml-1 text-[11px]">
                            ({chMargin.contributionMarginPct.toFixed(1)}%)
                          </span>
                        </div>
                      ) : (
                        <span className="text-muted-foreground text-xs">
                          Sug.:{' '}
                          {chMargin.suggestedPriceCents
                            ? formatCentsBRL(chMargin.suggestedPriceCents)
                            : '—'}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums">
                      {item.isConfigured ? (
                        <span className="text-muted-foreground">
                          Próprio{' '}
                          <strong className="text-foreground">
                            {formatCentsBRL(proprioMc)}
                          </strong>{' '}
                          | iFood{' '}
                          <strong
                            className={
                              ifoodMc < 0
                                ? 'text-destructive'
                                : 'text-foreground'
                            }
                          >
                            {formatCentsBRL(ifoodMc)}
                          </strong>
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-center">
                      {matrix ? (
                        <span
                          title={matrix.recommendation}
                          className={cn(
                            'inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold',
                            QUADRANT_META[matrix.quadrant].badgeClass
                          )}
                        >
                          {QUADRANT_META[matrix.quadrant].short} (
                          {matrix.unitsSold})
                        </span>
                      ) : (
                        <span className="text-muted-foreground text-xs">—</span>
                      )}
                    </TableCell>
                    <TableCell className="pr-4 text-right">
                      <Button
                        type="button"
                        size="sm"
                        variant={item.isConfigured ? 'outline' : 'default'}
                        onClick={() => setEditingItem(item)}
                      >
                        <Pencil className="mr-1 size-3" />
                        {item.isConfigured ? 'Ficha / SKU' : 'Montar'}
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <CostSheetDialog
        open={Boolean(editingItem)}
        onOpenChange={(open) => !open && setEditingItem(null)}
        item={editingItem}
        existingSheet={
          editingItem
            ? (sheetByMenuId.get(editingItem.menuItemId) ?? null)
            : null
        }
        channelMappings={channelMappings}
        ingredients={ingredients}
        subrecipes={subrecipes}
        allMenuItems={computedCosts}
        activeEmpanadaAvgCmvCents={activeEmpanadaAvgCmvCents}
        onSaved={onRefresh}
      />
    </div>
  );
}
