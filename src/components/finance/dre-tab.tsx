'use client';

import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Target,
  TrendingUp,
  TrendingDown,
  Scale,
  AlertTriangle,
  CheckCircle2,
  BarChart3,
} from 'lucide-react';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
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
  type DreChannelFilter,
  type DreCmvBasis,
  type DreRegime,
  type DreReport,
  type SalesChannel,
} from '@/lib/finance/types';
import { cn } from '@/lib/utils';

interface DreTabProps {
  dre: DreReport | null;
  loading: boolean;
  periodStart: string;
  periodEnd: string;
  regime: DreRegime;
  cmvBasis: DreCmvBasis;
  channelFilter: DreChannelFilter;
  onChangePeriod: (start: string, end: string) => void;
  onChangeRegime: (regime: DreRegime) => void;
  onChangeCmvBasis: (basis: DreCmvBasis) => void;
  onChangeChannelFilter: (channel: DreChannelFilter) => void;
}

const CHANNEL_ACCENT: Record<SalesChannel, string> = {
  CARDAPIO_PROPRIO: 'bg-emerald-500',
  WHATSAPP: 'bg-green-600',
  IFOOD: 'bg-rose-500',
  KEETA: 'bg-yellow-500',
  '99FOOD': 'bg-amber-500',
};

export function DreTab({
  dre,
  loading,
  periodStart,
  periodEnd,
  regime,
  cmvBasis,
  channelFilter,
  onChangePeriod,
  onChangeRegime,
  onChangeCmvBasis,
  onChangeChannelFilter,
}: DreTabProps) {
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({
    gross_revenue: true,
    cmv: false,
    variable_selling: true,
    fixed_expenses: false,
  });

  const toggleRow = (key: string) => {
    setExpandedRows((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const applyPreset = (preset: 'this_month' | 'prev_month' | 'last_30') => {
    const now = new Date();
    if (preset === 'this_month') {
      const y = now.getFullYear();
      const m = now.getMonth();
      onChangePeriod(
        new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10),
        new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10)
      );
    } else if (preset === 'prev_month') {
      const y = now.getFullYear();
      const m = now.getMonth() - 1;
      onChangePeriod(
        new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10),
        new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10)
      );
    } else {
      const end = now.toISOString().slice(0, 10);
      const startObj = new Date(now.getTime() - 29 * 86_400_000);
      onChangePeriod(startObj.toISOString().slice(0, 10), end);
    }
  };

  const maxChannelGross = dre
    ? Math.max(
        1,
        ...ALL_SALES_CHANNELS.map(
          (ch) => dre.channelComparison[ch]?.grossRevenueCents ?? 0
        )
      )
    : 1;

  return (
    <div className="space-y-5">
      {/* Barra de Filtros: Período, Canal, Regime (Competência vs Caixa) e Base CMV */}
      <Card>
        <CardContent className="space-y-3 pt-4">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <span className="text-muted-foreground mb-1 block text-xs font-medium">
                  Início
                </span>
                <Input
                  type="date"
                  value={periodStart}
                  onChange={(e) =>
                    e.target.value && onChangePeriod(e.target.value, periodEnd)
                  }
                  className="w-36"
                />
              </div>
              <div>
                <span className="text-muted-foreground mb-1 block text-xs font-medium">
                  Fim
                </span>
                <Input
                  type="date"
                  value={periodEnd}
                  onChange={(e) =>
                    e.target.value && onChangePeriod(periodStart, e.target.value)
                  }
                  className="w-36"
                />
              </div>
              <div>
                <span className="text-muted-foreground mb-1 block text-xs font-medium">
                  Canal
                </span>
                <select
                  aria-label="Filtrar DRE por canal"
                  value={channelFilter}
                  onChange={(e) =>
                    onChangeChannelFilter(e.target.value as DreChannelFilter)
                  }
                  className="border-input bg-background text-foreground h-8 rounded-lg border px-2.5 text-xs font-medium"
                >
                  <option value="TODOS">Todos os Canais (Consolidado)</option>
                  {ALL_SALES_CHANNELS.map((ch) => (
                    <option key={ch} value={ch}>
                      {SALES_CHANNEL_LABELS[ch]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => applyPreset('this_month')}
                >
                  Este Mês
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => applyPreset('prev_month')}
                >
                  Mês Passado
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => applyPreset('last_30')}
                >
                  30 Dias
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="bg-muted inline-flex rounded-lg p-1">
                <button
                  type="button"
                  onClick={() => onChangeRegime('competence')}
                  className={cn(
                    'rounded-md px-3 py-1 text-xs font-medium transition-colors',
                    regime === 'competence'
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  COMPETÊNCIA
                </button>
                <button
                  type="button"
                  onClick={() => onChangeRegime('cash')}
                  className={cn(
                    'rounded-md px-3 py-1 text-xs font-medium transition-colors',
                    regime === 'cash'
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  CAIXA
                </button>
              </div>

              <div className="bg-muted inline-flex rounded-lg p-1">
                <button
                  type="button"
                  onClick={() => onChangeCmvBasis('theoretical')}
                  className={cn(
                    'rounded-md px-3 py-1 text-xs font-medium transition-colors',
                    cmvBasis === 'theoretical'
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  CMV Snapshot
                </button>
                <button
                  type="button"
                  onClick={() => onChangeCmvBasis('purchases')}
                  className={cn(
                    'rounded-md px-3 py-1 text-xs font-medium transition-colors',
                    cmvBasis === 'purchases'
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  CMV Compras
                </button>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {loading || !dre ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="border-border bg-card h-28 animate-pulse rounded-xl border p-4"
            />
          ))}
        </div>
      ) : (
        <>
          {/* Cards Executivos Principais: Faturamento Bruto, CMV %, Margem de Contribuição, Lucro Líquido */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Faturamento Bruto</CardDescription>
                <CardTitle className="text-2xl font-bold">
                  {formatCentsBRL(dre.grossRevenueCents)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-muted-foreground flex items-center justify-between text-xs">
                <span>Líquida: {formatCentsBRL(dre.netRevenueCents)}</span>
                <span>
                  {dre.ordersCount} ped. • Ticket{' '}
                  {formatCentsBRL(dre.averageTicketCents)}
                </span>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center justify-between">
                  <span>CMV Total</span>
                  <Badge
                    variant={
                      dre.netRevenueCents > 0 &&
                      (dre.selectedCmvCents / dre.netRevenueCents) * 100 <= 33
                        ? 'secondary'
                        : 'destructive'
                    }
                  >
                    {dre.netRevenueCents > 0
                      ? `${((dre.selectedCmvCents / dre.netRevenueCents) * 100).toFixed(1)}% ROL`
                      : '0,0%'}
                  </Badge>
                </CardDescription>
                <CardTitle className="text-2xl font-bold">
                  {formatCentsBRL(dre.selectedCmvCents)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-muted-foreground flex items-center justify-between text-xs">
                <span>Margem Bruta: {formatCentsBRL(dre.grossProfitCents)}</span>
                <span>({dre.grossProfitPctOfNetRevenue.toFixed(1)}%)</span>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center justify-between">
                  <span>Margem de Contribuição</span>
                  <Badge variant="outline">
                    {dre.contributionMarginPctOfNetRevenue.toFixed(1)}% ROL
                  </Badge>
                </CardDescription>
                <CardTitle
                  className={cn(
                    'text-2xl font-bold',
                    dre.contributionMarginCents >= 0
                      ? 'text-emerald-500'
                      : 'text-destructive'
                  )}
                >
                  {formatCentsBRL(dre.contributionMarginCents)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-muted-foreground text-xs">
                Custos de canal:{' '}
                <strong>
                  {formatCentsBRL(dre.variableSellingExpensesCents)}
                </strong>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center justify-between">
                  <span>Lucro Líquido do Período</span>
                  {dre.netIncomeCents >= 0 ? (
                    <TrendingUp className="size-4 text-emerald-500" />
                  ) : (
                    <TrendingDown className="size-4 text-destructive" />
                  )}
                </CardDescription>
                <CardTitle
                  className={cn(
                    'text-2xl font-bold',
                    dre.netIncomeCents >= 0
                      ? 'text-emerald-500'
                      : 'text-destructive'
                  )}
                >
                  {formatCentsBRL(dre.netIncomeCents)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-muted-foreground flex items-center justify-between text-xs">
                <span>
                  EBITDA: <strong>{formatCentsBRL(dre.ebitdaCents)}</strong>
                </span>
                <span>{dre.netIncomePctOfNetRevenue.toFixed(1)}% ROL</span>
              </CardContent>
            </Card>
          </div>

          {/* Gráfico & Comparativo Lado a Lado por Canal (Cardápio Próprio vs WhatsApp vs iFood vs Keeta vs 99Food) */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <BarChart3 className="text-primary size-4" />
                    Comparativo de Margem de Contribuição Lado a Lado por Canal
                  </CardTitle>
                  <CardDescription>
                    Clique em um canal para filtrar o DRE abaixo ou clique
                    novamente para voltar a Todos os Canais.
                  </CardDescription>
                </div>
                <div className="text-muted-foreground flex items-center gap-3 text-xs">
                  <span className="inline-flex items-center gap-1">
                    <Target className="size-3.5" />
                    Break-even:{' '}
                    <strong>
                      {dre.breakEvenRevenueCents !== null
                        ? formatCentsBRL(dre.breakEvenRevenueCents)
                        : '—'}
                    </strong>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    {dre.primeCostStatus === 'healthy' ? (
                      <CheckCircle2 className="size-3.5 text-emerald-500" />
                    ) : (
                      <AlertTriangle className="size-3.5 text-amber-500" />
                    )}
                    Prime Cost: {dre.primeCostPctOfNetRevenue.toFixed(1)}%
                  </span>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Gráfico Visual de Barras Comparativas por Canal */}
              <div className="space-y-2.5">
                {ALL_SALES_CHANNELS.map((ch) => {
                  const row = dre.channelComparison[ch];
                  const widthPct = Math.max(
                    2,
                    Math.round((row.grossRevenueCents / maxChannelGross) * 100)
                  );
                  const mcWidthPct =
                    row.grossRevenueCents > 0 && row.contributionMarginCents > 0
                      ? Math.max(
                          2,
                          Math.round(
                            (row.contributionMarginCents / maxChannelGross) *
                              100
                          )
                        )
                      : 0;
                  const isSelected = channelFilter === ch;

                  return (
                    <button
                      key={ch}
                      type="button"
                      onClick={() =>
                        onChangeChannelFilter(isSelected ? 'TODOS' : ch)
                      }
                      className={cn(
                        'hover:bg-muted/40 block w-full rounded-lg border p-2.5 text-left transition-all',
                        isSelected
                          ? 'border-primary bg-primary/5 ring-primary ring-1'
                          : 'border-border'
                      )}
                    >
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold">
                          {row.label}{' '}
                          <span className="text-muted-foreground font-normal">
                            ({row.ordersCount} ped.)
                          </span>
                        </span>
                        <div className="flex items-center gap-3 tabular-nums">
                          <span className="text-muted-foreground">
                            Bruto:{' '}
                            <strong className="text-foreground">
                              {formatCentsBRL(row.grossRevenueCents)}
                            </strong>
                          </span>
                          <span className="text-muted-foreground">
                            Taxas/Comissão:{' '}
                            {formatCentsBRL(row.variableChannelCostsCents)}
                          </span>
                          <span
                            className={cn(
                              'font-semibold',
                              row.contributionMarginCents >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-destructive'
                            )}
                          >
                            MC: {formatCentsBRL(row.contributionMarginCents)} (
                            {row.contributionMarginPct.toFixed(1)}%)
                          </span>
                        </div>
                      </div>
                      <div className="bg-muted relative h-2.5 w-full overflow-hidden rounded-full">
                        <div
                          className={cn(
                            'h-full opacity-35',
                            CHANNEL_ACCENT[ch]
                          )}
                          style={{
                            width: `${row.grossRevenueCents > 0 ? widthPct : 0}%`,
                          }}
                        />
                        {mcWidthPct > 0 && (
                          <div
                            className={cn(
                              'absolute inset-y-0 left-0 h-full',
                              CHANNEL_ACCENT[ch]
                            )}
                            style={{ width: `${mcWidthPct}%` }}
                          />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          {/* Tabela Oficial do DRE Gerencial (12 Linhas c/ Drill-Down) */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Scale className="text-primary size-4" />
                DRE Gerencial Consolidado —{' '}
                {channelFilter === 'TODOS'
                  ? 'Todos os Canais'
                  : SALES_CHANNEL_LABELS[channelFilter]}
              </CardTitle>
              <CardDescription>
                Regime de{' '}
                <strong>
                  {regime === 'competence' ? 'COMPETÊNCIA' : 'CAIXA'}
                </strong>{' '}
                • Clique nas linhas com seta para drill-down por canal e
                categoria.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">Estrutura do DRE</TableHead>
                    <TableHead className="text-right">Valor (R$)</TableHead>
                    <TableHead className="text-right">% Receita Bruta</TableHead>
                    <TableHead className="text-right">
                      % Receita Líquida
                    </TableHead>
                    <TableHead className="pr-4 text-right">
                      % AH (Período Ant.)
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {dre.lines.map((line) => {
                    const hasSub =
                      Array.isArray(line.subLines) && line.subLines.length > 0;
                    const isOpen = Boolean(expandedRows[line.key]);
                    const isHighlight =
                      line.kind === 'subtotal' || line.kind === 'result';
                    const isNegativeDisplay =
                      line.kind === 'deduction' || line.kind === 'expense';

                    const signedDisplayCents = isNegativeDisplay
                      ? -Math.abs(line.amountCents)
                      : line.amountCents;

                    return (
                      <DreRowGroup
                        key={line.key}
                        line={line}
                        hasSub={hasSub}
                        isOpen={isOpen}
                        isHighlight={isHighlight}
                        signedDisplayCents={signedDisplayCents}
                        onToggle={() => toggleRow(line.key)}
                      />
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {/* Cruzamento de Compras Reais (Hermes / Notas) vs. CMV Teórico + Ponto de Equilíbrio */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <AlertTriangle className="text-primary size-4" />
                  Cruzamento: Compras Reais (Notas / Hermes) vs. CMV Teórico
                </CardTitle>
                <CardDescription>
                  Compara tudo que foi comprado em insumos/bebidas (categorias
                  3.01 e 3.02) com o consumo teórico calculado pelas fichas
                  técnicas dos pedidos vendidos.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="grid grid-cols-3 gap-2">
                  <div className="bg-muted/40 rounded-lg p-2.5">
                    <span className="text-muted-foreground block">
                      CMV Teórico (Vendas)
                    </span>
                    <strong className="mt-0.5 block text-sm">
                      {formatCentsBRL(dre.theoreticalCmvCents)}
                    </strong>
                  </div>
                  <div className="bg-muted/40 rounded-lg p-2.5">
                    <span className="text-muted-foreground block">
                      Compras Lançadas
                    </span>
                    <strong className="mt-0.5 block text-sm">
                      {formatCentsBRL(dre.purchasesCmvCents)}
                    </strong>
                  </div>
                  <div className="bg-muted/40 rounded-lg p-2.5">
                    <span className="text-muted-foreground block">
                      Desvio (Compras - CMV)
                    </span>
                    <strong
                      className={cn(
                        'mt-0.5 block text-sm',
                        dre.cmvGapCents >
                          Math.max(5000, Math.round(dre.theoreticalCmvCents * 0.15))
                          ? 'text-amber-500'
                          : 'text-emerald-500'
                      )}
                    >
                      {dre.cmvGapCents > 0 ? '+' : ''}
                      {formatCentsBRL(dre.cmvGapCents)}
                    </strong>
                  </div>
                </div>
                <p className="text-muted-foreground">
                  {dre.purchasesCmvCents === 0 && dre.theoreticalCmvCents === 0
                    ? 'Lance compras (ou integre o Agente Hermes via API Key) e fichas técnicas para ativar a auditoria de cozinha.'
                    : dre.cmvGapCents >
                        Math.max(5000, Math.round(dre.theoreticalCmvCents * 0.15))
                      ? 'Atenção: as compras de insumos superaram o consumo teórico das vendas em mais de 15% — verifique se houve formação de estoque ou desperdício/perda na cozinha.'
                      : dre.cmvGapCents <
                          -Math.max(5000, Math.round(dre.theoreticalCmvCents * 0.15))
                        ? 'Consumo de estoque: as vendas consumiram insumos comprados em períodos anteriores.'
                        : 'Saudável: volume de compras alinhado com o consumo teórico das fichas técnicas.'}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Target className="text-primary size-4" />
                  Ponto de Equilíbrio (Break-Even) & Prime Cost
                </CardTitle>
                <CardDescription>
                  Quanto a operação precisa faturar para pagar 100% dos custos
                  fixos e peso de CMV + Folha sobre a receita líquida.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="grid grid-cols-3 gap-2">
                  <div className="bg-muted/40 rounded-lg p-2.5">
                    <span className="text-muted-foreground block">
                      Faturamento Equilíbrio
                    </span>
                    <strong className="mt-0.5 block text-sm">
                      {dre.breakEvenRevenueCents !== null
                        ? formatCentsBRL(dre.breakEvenRevenueCents)
                        : '—'}
                    </strong>
                  </div>
                  <div className="bg-muted/40 rounded-lg p-2.5">
                    <span className="text-muted-foreground block">
                      Pedidos p/ Equilibrar
                    </span>
                    <strong className="mt-0.5 block text-sm">
                      {dre.breakEvenOrdersCount !== null
                        ? `${dre.breakEvenOrdersCount} ped.`
                        : '—'}
                    </strong>
                  </div>
                  <div className="bg-muted/40 rounded-lg p-2.5">
                    <span className="text-muted-foreground block">
                      Prime Cost (CMV+Folha)
                    </span>
                    <strong
                      className={cn(
                        'mt-0.5 block text-sm',
                        dre.primeCostStatus === 'healthy'
                          ? 'text-emerald-500'
                          : dre.primeCostStatus === 'warning'
                            ? 'text-amber-500'
                            : 'text-destructive'
                      )}
                    >
                      {dre.primeCostPctOfNetRevenue.toFixed(1)}%
                    </strong>
                  </div>
                </div>
                <p className="text-muted-foreground flex items-center gap-1.5">
                  <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
                  Meta ideal de Prime Cost em Food Service: até 60% da Receita
                  Líquida Operacional.
                </p>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function DreRowGroup({
  line,
  hasSub,
  isOpen,
  isHighlight,
  signedDisplayCents,
  onToggle,
}: {
  line: DreReport['lines'][number];
  hasSub: boolean;
  isOpen: boolean;
  isHighlight: boolean;
  signedDisplayCents: number;
  onToggle: () => void;
}) {
  return (
    <>
      <TableRow
        onClick={hasSub ? onToggle : undefined}
        className={cn(
          hasSub && 'cursor-pointer',
          line.kind === 'result' && 'bg-primary/10 font-bold',
          line.kind === 'subtotal' && 'bg-muted/40 font-semibold'
        )}
      >
        <TableCell className="pl-4">
          <div className="flex items-center gap-2">
            {hasSub ? (
              isOpen ? (
                <ChevronDown className="text-muted-foreground size-4 shrink-0" />
              ) : (
                <ChevronRight className="text-muted-foreground size-4 shrink-0" />
              )
            ) : (
              <span className="inline-block size-4 shrink-0" />
            )}
            <span>{line.label}</span>
          </div>
        </TableCell>
        <TableCell
          className={cn(
            'text-right tabular-nums',
            isHighlight &&
              (signedDisplayCents >= 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-destructive'),
            !isHighlight && signedDisplayCents < 0 && 'text-muted-foreground'
          )}
        >
          {formatCentsBRL(signedDisplayCents)}
        </TableCell>
        <TableCell className="text-muted-foreground text-right tabular-nums">
          {line.pctOfGrossRevenue.toFixed(1)}%
        </TableCell>
        <TableCell className="text-muted-foreground text-right tabular-nums">
          {line.pctOfNetRevenue.toFixed(1)}%
        </TableCell>
        <TableCell className="pr-4 text-right tabular-nums">
          {line.horizontalChangePct === null ||
          line.horizontalChangePct === undefined ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <span className="text-xs font-medium">
              {line.horizontalChangePct > 0 ? '+' : ''}
              {line.horizontalChangePct.toFixed(1)}%
            </span>
          )}
        </TableCell>
      </TableRow>
      {hasSub &&
        isOpen &&
        line.subLines?.map((sub) => (
          <TableRow key={`${line.key}-${sub.code}`} className="bg-muted/15">
            <TableCell className="text-muted-foreground pl-12 text-xs">
              <span className="font-mono text-[11px] opacity-75">
                [{sub.code}]
              </span>{' '}
              {sub.label}
            </TableCell>
            <TableCell className="text-muted-foreground text-right text-xs tabular-nums">
              {formatCentsBRL(sub.amountCents)}
            </TableCell>
            <TableCell className="text-muted-foreground text-right text-xs tabular-nums">
              {sub.pctOfGrossRevenue.toFixed(1)}%
            </TableCell>
            <TableCell className="text-muted-foreground text-right text-xs tabular-nums">
              {sub.pctOfNetRevenue.toFixed(1)}%
            </TableCell>
            <TableCell className="text-muted-foreground pr-4 text-right text-xs">
              {sub.source === 'crm_orders'
                ? 'Automático CRM'
                : sub.source === 'ledger_events'
                  ? 'Ledger Canal'
                  : 'Despesa Lançada'}
            </TableCell>
          </TableRow>
        ))}
    </>
  );
}
