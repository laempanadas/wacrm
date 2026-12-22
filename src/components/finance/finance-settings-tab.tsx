'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Save, Plus, Settings2, BookOpen, Store } from 'lucide-react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { DEFAULT_CHANNEL_CONFIGS } from '@/lib/finance/cost-engine';
import { fromCents, toCents } from '@/lib/finance/money';
import {
  ALL_SALES_CHANNELS,
  SALES_CHANNEL_LABELS,
  type ChannelConfigsMap,
  type DreGroup,
  type FinancialCategory,
  type FinancialDirection,
  type FinancialSettings,
  type SalesChannel,
} from '@/lib/finance/types';

interface FinanceSettingsTabProps {
  settings: FinancialSettings;
  categories: FinancialCategory[];
  onRefresh: () => void;
}

const PAYMENT_CHANNELS = [
  { key: 'mercado_pago', label: 'Mercado Pago (Checkout Online)' },
  { key: 'pix', label: 'Pix Direto / QR' },
  { key: 'cartao', label: 'Cartão Maquininha' },
  { key: 'na_retirada', label: 'Pagamento na Retirada' },
  { key: 'dinheiro', label: 'Dinheiro' },
] as const;

const DRE_GROUP_LABELS: Record<DreGroup, string> = {
  gross_revenue: '(+) Receita Bruta de Vendas',
  sales_deductions: '(-) Cancelamentos / Estornos / Descontos da Loja',
  taxes_on_sales: '(-) Impostos sobre Venda',
  cogs_purchases: '(-) CMV (Compras de Insumos/Mercadorias)',
  variable_selling: '(-) Custos Variáveis de Canal / Logística',
  fixed_payroll: '(-) Despesa Fixa — Folha / Pessoal',
  fixed_occupancy: '(-) Despesa Fixa — Aluguel / Ocupação',
  fixed_utilities: '(-) Despesa Fixa — Energia / Gás / Água',
  fixed_marketing: '(-) Despesa Fixa — Marketing / Tráfego',
  fixed_packaging_extra: '(-) Despesa Fixa — Embalagens Extras',
  fixed_admin: '(-) Despesa Fixa — Sistemas / Taxas Fixas / Contábil',
  financial_expenses: '(-) Despesas Financeiras (Antecipação e Juros)',
  non_operating: '(-) Outras Despesas Não Operacionais',
};

export function FinanceSettingsTab({
  settings,
  categories,
  onRefresh,
}: FinanceSettingsTabProps) {
  const [taxPct, setTaxPct] = useState(String(settings.default_tax_pct));
  const [riderBrl, setRiderBrl] = useState(
    fromCents(settings.default_delivery_rider_cost_cents).toFixed(2)
  );
  const [targetCmvPct, setTargetCmvPct] = useState(
    String(settings.target_cmv_pct)
  );
  const [minMarkup, setMinMarkup] = useState(
    String(settings.min_healthy_markup ?? 2.5)
  );
  const [targetProfitPct, setTargetProfitPct] = useState(
    String(settings.target_profit_pct)
  );
  const [fixedAllocPct, setFixedAllocPct] = useState(
    String(settings.fixed_cost_allocation_pct)
  );
  const [feeRules, setFeeRules] = useState<Record<string, string>>({});
  const [channelDrafts, setChannelDrafts] = useState<
    Record<
      SalesChannel,
      { commission_pct: string; payment_fee_pct: string; tax_pct: string }
    >
  >({
    CARDAPIO_PROPRIO: { commission_pct: '0', payment_fee_pct: '3.49', tax_pct: '6' },
    WHATSAPP: { commission_pct: '0', payment_fee_pct: '2.99', tax_pct: '6' },
    IFOOD: { commission_pct: '12', payment_fee_pct: '3.2', tax_pct: '6' },
    KEETA: { commission_pct: '10', payment_fee_pct: '3.2', tax_pct: '6' },
    '99FOOD': { commission_pct: '12', payment_fee_pct: '3.2', tax_pct: '6' },
  });
  const [saving, setSaving] = useState(false);

  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newDirection, setNewDirection] =
    useState<FinancialDirection>('outflow');
  const [newDreGroup, setNewDreGroup] = useState<DreGroup>('fixed_admin');
  const [addingCat, setAddingCat] = useState(false);

  useEffect(() => {
    setTaxPct(String(settings.default_tax_pct));
    setRiderBrl(
      fromCents(settings.default_delivery_rider_cost_cents).toFixed(2)
    );
    setTargetCmvPct(String(settings.target_cmv_pct));
    setMinMarkup(String(settings.min_healthy_markup ?? 2.5));
    setTargetProfitPct(String(settings.target_profit_pct));
    setFixedAllocPct(String(settings.fixed_cost_allocation_pct));

    const map: Record<string, string> = {};
    for (const ch of PAYMENT_CHANNELS) {
      map[ch.key] = String(settings.payment_fee_rules?.[ch.key]?.pct ?? 0);
    }
    setFeeRules(map);

    const chDraft = {} as typeof channelDrafts;
    for (const ch of ALL_SALES_CHANNELS) {
      const c = settings.channel_configs?.[ch] ?? DEFAULT_CHANNEL_CONFIGS[ch];
      chDraft[ch] = {
        commission_pct: String(c.commission_pct),
        payment_fee_pct: String(c.payment_fee_pct),
        tax_pct: String(c.tax_pct),
      };
    }
    setChannelDrafts(chDraft);
  }, [settings]);

  const handleSaveSettings = async () => {
    setSaving(true);
    try {
      const paymentFeeRulesPayload: Record<
        string,
        { pct: number; fixed_cents: number }
      > = {};
      for (const ch of PAYMENT_CHANNELS) {
        paymentFeeRulesPayload[ch.key] = {
          pct: Number((feeRules[ch.key] ?? '0').replace(',', '.')) || 0,
          fixed_cents: settings.payment_fee_rules?.[ch.key]?.fixed_cents ?? 0,
        };
      }

      const channelConfigsPayload = {} as ChannelConfigsMap;
      for (const ch of ALL_SALES_CHANNELS) {
        const d = channelDrafts[ch];
        channelConfigsPayload[ch] = {
          commission_pct: Number(d.commission_pct.replace(',', '.')) || 0,
          payment_fee_pct: Number(d.payment_fee_pct.replace(',', '.')) || 0,
          tax_pct: Number(d.tax_pct.replace(',', '.')) || 0,
          fixed_fee_cents:
            settings.channel_configs?.[ch]?.fixed_fee_cents ?? 0,
        };
      }

      const res = await fetch('/api/finance/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          default_tax_pct: Number(taxPct.replace(',', '.')) || 0,
          default_delivery_rider_cost_cents: toCents(
            Number(riderBrl.replace(',', '.')) || 0
          ),
          target_cmv_pct: Number(targetCmvPct.replace(',', '.')) || 30,
          min_healthy_markup: Number(minMarkup.replace(',', '.')) || 2.5,
          target_profit_pct: Number(targetProfitPct.replace(',', '.')) || 15,
          fixed_cost_allocation_pct:
            Number(fixedAllocPct.replace(',', '.')) || 25,
          default_payment_fee_pct: settings.default_payment_fee_pct,
          payment_fee_rules: paymentFeeRulesPayload,
          channel_configs: channelConfigsPayload,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Erro ao salvar parâmetros financeiros.');
        return;
      }
      toast.success('Configurações multi-canal salvas com sucesso!');
      onRefresh();
    } catch {
      toast.error('Erro de conexão ao salvar configurações.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateCategory = async () => {
    if (!newCode.trim() || !newName.trim()) {
      toast.error('Informe código e nome da categoria.');
      return;
    }
    setAddingCat(true);
    try {
      const res = await fetch('/api/finance/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: newCode.trim(),
          name: newName.trim(),
          direction: newDirection,
          dre_group: newDreGroup,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Erro ao criar categoria.');
        return;
      }
      toast.success(`Categoria [${newCode.trim()}] adicionada!`);
      setNewCode('');
      setNewName('');
      onRefresh();
    } catch {
      toast.error('Erro ao criar categoria.');
    } finally {
      setAddingCat(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Settings2 className="text-primary size-4" />
            Impostos, Markup Mínimo, Logística & Taxas por Canal
          </CardTitle>
          <CardDescription>
            Configure a alíquota tributária da loja e as comissões/taxas de cada
            canal para o Simulador de Margem e DRE.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="space-y-1">
              <Label className="text-xs">Simples Nacional (%)</Label>
              <Input
                type="number"
                step="0.1"
                value={taxPct}
                onChange={(e) => setTaxPct(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Motoboy / Delivery (R$)</Label>
              <Input
                type="number"
                step="0.50"
                value={riderBrl}
                onChange={(e) => setRiderBrl(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Meta CMV Teto (%)</Label>
              <Input
                type="number"
                step="0.5"
                value={targetCmvPct}
                onChange={(e) => setTargetCmvPct(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Markup Mínimo (x)</Label>
              <Input
                type="number"
                step="0.1"
                value={minMarkup}
                onChange={(e) => setMinMarkup(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Rateio Fixo (%)</Label>
              <Input
                type="number"
                step="0.5"
                value={fixedAllocPct}
                onChange={(e) => setFixedAllocPct(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Lucro Alvo (%)</Label>
              <Input
                type="number"
                step="0.5"
                value={targetProfitPct}
                onChange={(e) => setTargetProfitPct(e.target.value)}
              />
            </div>
          </div>

          {/* Tabela de Comissões e Taxas por Canal */}
          <div className="border-border border-t pt-4">
            <p className="text-foreground mb-3 flex items-center gap-1.5 text-sm font-semibold">
              <Store className="text-primary size-4" />
              Taxas Médias, Comissões e Impostos por Canal de Venda
            </p>
            <div className="space-y-2">
              {ALL_SALES_CHANNELS.map((ch) => (
                <div
                  key={ch}
                  className="border-border bg-muted/20 grid grid-cols-12 items-center gap-2 rounded-lg border px-3 py-2 text-xs"
                >
                  <span className="col-span-12 font-semibold sm:col-span-3">
                    {SALES_CHANNEL_LABELS[ch]}
                  </span>
                  <div className="col-span-4 flex items-center gap-1.5 sm:col-span-3">
                    <span className="text-muted-foreground shrink-0">
                      Comissão %
                    </span>
                    <Input
                      type="number"
                      step="0.1"
                      value={channelDrafts[ch]?.commission_pct ?? '0'}
                      onChange={(e) =>
                        setChannelDrafts((prev) => ({
                          ...prev,
                          [ch]: {
                            ...prev[ch],
                            commission_pct: e.target.value,
                          },
                        }))
                      }
                      className="h-7 text-xs"
                    />
                  </div>
                  <div className="col-span-4 flex items-center gap-1.5 sm:col-span-3">
                    <span className="text-muted-foreground shrink-0">
                      Pagto %
                    </span>
                    <Input
                      type="number"
                      step="0.1"
                      value={channelDrafts[ch]?.payment_fee_pct ?? '0'}
                      onChange={(e) =>
                        setChannelDrafts((prev) => ({
                          ...prev,
                          [ch]: {
                            ...prev[ch],
                            payment_fee_pct: e.target.value,
                          },
                        }))
                      }
                      className="h-7 text-xs"
                    />
                  </div>
                  <div className="col-span-4 flex items-center gap-1.5 sm:col-span-3">
                    <span className="text-muted-foreground shrink-0">
                      Imposto %
                    </span>
                    <Input
                      type="number"
                      step="0.1"
                      value={channelDrafts[ch]?.tax_pct ?? '6'}
                      onChange={(e) =>
                        setChannelDrafts((prev) => ({
                          ...prev,
                          [ch]: { ...prev[ch], tax_pct: e.target.value },
                        }))
                      }
                      className="h-7 text-xs"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Taxas por Meio de Pagamento Direto */}
          <div className="border-border border-t pt-4">
            <p className="text-foreground mb-3 text-sm font-semibold">
              Taxas por Meio de Pagamento nos Canais Próprios (%)
            </p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {PAYMENT_CHANNELS.map((ch) => (
                <div key={ch.key} className="space-y-1">
                  <Label className="text-xs">{ch.label}</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={feeRules[ch.key] ?? '0'}
                    onChange={(e) =>
                      setFeeRules((prev) => ({
                        ...prev,
                        [ch.key]: e.target.value,
                      }))
                    }
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="flex justify-end">
            <Button
              type="button"
              onClick={handleSaveSettings}
              disabled={saving}
            >
              {saving ? (
                <Loader2 className="mr-2 size-4 animate-spin" />
              ) : (
                <Save className="mr-2 size-4" />
              )}
              Salvar Configurações
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Plano de Contas */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <BookOpen className="text-primary size-4" />
            Plano de Contas do DRE ({categories.length} categorias)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
            <div className="sm:col-span-2">
              <Input
                placeholder="Código (5.07)"
                value={newCode}
                onChange={(e) => setNewCode(e.target.value)}
              />
            </div>
            <div className="sm:col-span-4">
              <Input
                placeholder="Nome da categoria..."
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </div>
            <div className="sm:col-span-2">
              <select
                aria-label="Direção"
                value={newDirection}
                onChange={(e) =>
                  setNewDirection(e.target.value as FinancialDirection)
                }
                className="border-input bg-background text-foreground h-8 w-full rounded-lg border px-2 text-xs"
              >
                <option value="outflow">Saída (-)</option>
                <option value="inflow">Entrada (+)</option>
              </select>
            </div>
            <div className="sm:col-span-3">
              <select
                aria-label="Grupo DRE"
                value={newDreGroup}
                onChange={(e) => setNewDreGroup(e.target.value as DreGroup)}
                className="border-input bg-background text-foreground h-8 w-full rounded-lg border px-2 text-xs"
              >
                {(Object.keys(DRE_GROUP_LABELS) as DreGroup[]).map((g) => (
                  <option key={g} value={g}>
                    {DRE_GROUP_LABELS[g]}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-1">
              <Button
                type="button"
                size="sm"
                className="w-full"
                onClick={handleCreateCategory}
                disabled={addingCat}
              >
                <Plus className="size-4" />
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {categories.map((cat) => (
              <div
                key={cat.id}
                className="border-border bg-muted/20 flex items-center justify-between rounded-lg border px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-mono font-semibold">[{cat.code}]</span>{' '}
                  <span className="text-foreground font-medium">{cat.name}</span>
                  <p className="text-muted-foreground text-[11px]">
                    {DRE_GROUP_LABELS[cat.dre_group]}
                  </p>
                </div>
                <Badge variant="outline" className="text-[10px]">
                  {cat.direction === 'inflow' ? 'Entrada' : 'Saída'}
                </Badge>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
