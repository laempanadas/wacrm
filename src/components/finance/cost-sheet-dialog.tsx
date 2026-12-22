'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Plus, Trash2, Info, Link2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { formatCentsBRL, fromCents, toCents } from '@/lib/finance/money';
import {
  ALL_SALES_CHANNELS,
  SALES_CHANNEL_LABELS,
  type ComputedMenuItemCost,
  type CostComponentType,
  type CostMode,
  type FinancialIngredient,
  type FinancialSubrecipe,
  type MeasurementUnit,
  type MenuItemChannelMapping,
  type MenuItemCostSheet,
  type SalesChannel,
} from '@/lib/finance/types';

interface DraftComponent {
  key: string;
  component_type: CostComponentType;
  target_id: string;
  quantity: string;
  usage_unit: MeasurementUnit;
}

interface CostSheetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item: ComputedMenuItemCost | null;
  existingSheet?: MenuItemCostSheet | null;
  channelMappings: MenuItemChannelMapping[];
  ingredients: FinancialIngredient[];
  subrecipes: FinancialSubrecipe[];
  allMenuItems: ComputedMenuItemCost[];
  activeEmpanadaAvgCmvCents: number;
  onSaved: () => void;
}

const UNITS: MeasurementUnit[] = ['g', 'kg', 'ml', 'l', 'un'];

export function CostSheetDialog({
  open,
  onOpenChange,
  item,
  existingSheet,
  channelMappings,
  ingredients,
  subrecipes,
  allMenuItems,
  activeEmpanadaAvgCmvCents,
  onSaved,
}: CostSheetDialogProps) {
  const [costMode, setCostMode] = useState<CostMode>('technical_sheet');
  const [directCostBrl, setDirectCostBrl] = useState('0.00');
  const [packagingBrl, setPackagingBrl] = useState('0.00');
  const [deliveryPackagingBrl, setDeliveryPackagingBrl] = useState('0.00');
  const [targetProfitPct, setTargetProfitPct] = useState('');
  const [notes, setNotes] = useState('');
  const [components, setComponents] = useState<DraftComponent[]>([]);
  const [channelDrafts, setChannelDrafts] = useState<
    Record<SalesChannel, { external_sku: string; price_brl: string }>
  >({
    CARDAPIO_PROPRIO: { external_sku: '', price_brl: '' },
    WHATSAPP: { external_sku: '', price_brl: '' },
    IFOOD: { external_sku: '', price_brl: '' },
    KEETA: { external_sku: '', price_brl: '' },
    '99FOOD': { external_sku: '', price_brl: '' },
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!item || !open) return;
    const defaultMode: CostMode =
      existingSheet?.cost_mode ??
      (item.comboFlavorsCount > 0 ? 'combo' : 'technical_sheet');

    setCostMode(defaultMode);
    setDirectCostBrl(
      fromCents(existingSheet?.direct_cost_cents ?? 0).toFixed(2)
    );
    setPackagingBrl(
      fromCents(existingSheet?.packaging_cost_cents ?? 0).toFixed(2)
    );
    setDeliveryPackagingBrl(
      fromCents(existingSheet?.delivery_packaging_cents ?? 0).toFixed(2)
    );
    setTargetProfitPct(
      existingSheet?.target_profit_pct !== null &&
        existingSheet?.target_profit_pct !== undefined
        ? String(existingSheet.target_profit_pct)
        : ''
    );
    setNotes(existingSheet?.notes ?? '');

    const mapped: DraftComponent[] = (existingSheet?.items ?? []).map(
      (c, idx) => ({
        key: `${c.id || idx}-${Date.now()}`,
        component_type: c.component_type,
        target_id:
          c.component_type === 'ingredient'
            ? (c.ingredient_id ?? '')
            : c.component_type === 'subrecipe'
              ? (c.subrecipe_id ?? '')
              : (c.child_menu_item_id ?? ''),
        quantity: String(c.quantity),
        usage_unit: c.usage_unit,
      })
    );
    setComponents(mapped);

    const nextChannels = {} as Record<
      SalesChannel,
      { external_sku: string; price_brl: string }
    >;
    for (const ch of ALL_SALES_CHANNELS) {
      const found = channelMappings.find(
        (m) => m.menu_item_id === item.menuItemId && m.channel === ch
      );
      nextChannels[ch] = {
        external_sku:
          found?.external_sku ??
          (ch === 'CARDAPIO_PROPRIO' || ch === 'WHATSAPP'
            ? (item.sku ?? '')
            : ''),
        price_brl:
          found?.channel_price_cents && found.channel_price_cents > 0
            ? fromCents(found.channel_price_cents).toFixed(2)
            : '',
      };
    }
    setChannelDrafts(nextChannels);
  }, [item, existingSheet, channelMappings, open]);

  if (!item) return null;

  const eligibleChildMenuItems = allMenuItems.filter(
    (m) => m.menuItemId !== item.menuItemId && m.comboFlavorsCount === 0
  );

  const addComponentRow = (type: CostComponentType) => {
    const defaultTarget =
      type === 'ingredient'
        ? (ingredients[0]?.id ?? '')
        : type === 'subrecipe'
          ? (subrecipes[0]?.id ?? '')
          : (eligibleChildMenuItems[0]?.menuItemId ?? '');

    const defaultUnit: MeasurementUnit =
      type === 'child_menu_item'
        ? 'un'
        : type === 'ingredient'
          ? ingredients[0]?.purchase_unit === 'kg'
            ? 'g'
            : ingredients[0]?.purchase_unit === 'l'
              ? 'ml'
              : (ingredients[0]?.purchase_unit ?? 'g')
          : (subrecipes[0]?.yield_unit ?? 'g');

    setComponents((prev) => [
      ...prev,
      {
        key: `new-${Date.now()}-${Math.random()}`,
        component_type: type,
        target_id: defaultTarget,
        quantity: type === 'child_menu_item' ? '1' : '50',
        usage_unit: defaultUnit,
      },
    ]);
  };

  const updateComponent = (
    key: string,
    patch: Partial<Omit<DraftComponent, 'key'>>
  ) => {
    setComponents((prev) =>
      prev.map((c) => (c.key === key ? { ...c, ...patch } : c))
    );
  };

  const removeComponent = (key: string) => {
    setComponents((prev) => prev.filter((c) => c.key !== key));
  };

  const handleSave = async () => {
    for (const c of components) {
      if (costMode === 'direct_cost') break;
      if (!c.target_id || !(Number(c.quantity) > 0)) {
        toast.error(
          'Preencha todos os itens e quantidades válidas na ficha técnica.'
        );
        return;
      }
    }

    setSaving(true);
    try {
      const channelMappingsPayload = ALL_SALES_CHANNELS.map((ch) => {
        const draft = channelDrafts[ch];
        const parsedPrice = Number((draft.price_brl || '').replace(',', '.'));
        return {
          channel: ch,
          external_sku: draft.external_sku.trim() || null,
          channel_price_cents:
            Number.isFinite(parsedPrice) && parsedPrice > 0
              ? toCents(parsedPrice)
              : null,
        };
      });

      const payload = {
        menu_item_id: item.menuItemId,
        cost_mode: costMode,
        direct_cost_cents: toCents(
          Number(directCostBrl.replace(',', '.')) || 0
        ),
        packaging_cost_cents: toCents(
          Number(packagingBrl.replace(',', '.')) || 0
        ),
        delivery_packaging_cents: toCents(
          Number(deliveryPackagingBrl.replace(',', '.')) || 0
        ),
        target_profit_pct:
          targetProfitPct.trim() !== ''
            ? Number(targetProfitPct.replace(',', '.'))
            : null,
        notes,
        channel_mappings: channelMappingsPayload,
        items:
          costMode === 'direct_cost'
            ? []
            : components.map((c) => ({
                component_type: c.component_type,
                ingredient_id:
                  c.component_type === 'ingredient' ? c.target_id : null,
                subrecipe_id:
                  c.component_type === 'subrecipe' ? c.target_id : null,
                child_menu_item_id:
                  c.component_type === 'child_menu_item' ? c.target_id : null,
                quantity: Number(c.quantity.replace(',', '.')),
                usage_unit:
                  c.component_type === 'child_menu_item' ? 'un' : c.usage_unit,
              })),
      };

      const res = await fetch('/api/finance/menu-costs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Erro ao salvar ficha técnica.');
        return;
      }

      toast.success(
        `Ficha técnica e SKUs multi-canal de "${item.name}" salvos!`
      );
      onSaved();
      onOpenChange(false);
    } catch {
      toast.error('Erro de conexão ao salvar ficha técnica.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            Ficha Técnica, CMV & SKUs Multi-Canal — {item.name}
          </DialogTitle>
          <DialogDescription>
            Preço base no Cardápio/WhatsApp:{' '}
            <strong>{formatCentsBRL(item.priceCents)}</strong> • Categoria:{' '}
            <Badge variant="outline">{item.category}</Badge>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Modo de Cálculo */}
          <div className="space-y-1.5">
            <Label>Modo de Cálculo do CMV</Label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  {
                    id: 'technical_sheet',
                    title: 'Ficha Técnica',
                    desc: 'Insumos + Sub-receitas (c/ fallback manual)',
                  },
                  {
                    id: 'direct_cost',
                    title: 'Custo Manual / Revenda',
                    desc: 'Valor fixo de compra (Bebidas/Vinhos)',
                  },
                  {
                    id: 'combo',
                    title: 'Combo (Média + Fixos)',
                    desc: `${item.comboFlavorsCount || 'N'}x Média Empanadas + Fixos`,
                  },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setCostMode(m.id)}
                  className={`rounded-lg border p-2.5 text-left transition-colors ${
                    costMode === m.id
                      ? 'border-primary bg-primary/10 text-foreground'
                      : 'border-border hover:bg-muted/50 text-muted-foreground'
                  }`}
                >
                  <p className="text-xs font-semibold">{m.title}</p>
                  <p className="mt-0.5 text-[11px] opacity-80">{m.desc}</p>
                </button>
              ))}
            </div>
          </div>

          {costMode === 'combo' && (
            <div className="border-primary/30 bg-primary/5 flex items-start gap-2.5 rounded-lg border p-3 text-xs">
              <Info className="text-primary mt-0.5 size-4 shrink-0" />
              <div>
                <p className="font-semibold">
                  Parcela Automática das Empanadas do Combo:
                </p>
                <p className="text-muted-foreground mt-0.5">
                  <strong>{item.comboFlavorsCount} empanadas</strong> × média
                  simples das empanadas ativas (
                  <strong>{formatCentsBRL(activeEmpanadaAvgCmvCents)}</strong>)
                  ={' '}
                  <strong>
                    {formatCentsBRL(
                      item.comboFlavorsCount * activeEmpanadaAvgCmvCents
                    )}
                  </strong>
                  . Adicione abaixo apenas itens fixos adicionais (bebida,
                  sobremesa, embalagem).
                </p>
              </div>
            </div>
          )}

          {/* Custo Manual (direto ou fallback da ficha técnica) */}
          {costMode !== 'combo' && (
            <div className="space-y-1">
              <Label htmlFor="direct-cost-input">
                {costMode === 'direct_cost'
                  ? 'Custo Unitário de Aquisição / Produção (R$)'
                  : 'Custo Manual de Fallback (R$ — usado caso a ficha técnica ainda esteja sem insumos)'}
              </Label>
              <Input
                id="direct-cost-input"
                type="number"
                step="0.01"
                min="0"
                value={directCostBrl}
                onChange={(e) => setDirectCostBrl(e.target.value)}
              />
            </div>
          )}

          {/* Componentes da Ficha Técnica */}
          {costMode !== 'direct_cost' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label>
                  {costMode === 'combo'
                    ? 'Itens Fixos do Combo (Bebidas, Sobremesas, Embalagens)'
                    : 'Insumos, Embalagens e Sub-receitas da Ficha Técnica'}
                </Label>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={ingredients.length === 0}
                    onClick={() => addComponentRow('ingredient')}
                  >
                    <Plus className="mr-1 size-3.5" />
                    Insumo / Emb.
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={subrecipes.length === 0}
                    onClick={() => addComponentRow('subrecipe')}
                  >
                    <Plus className="mr-1 size-3.5" />
                    Sub-receita
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={eligibleChildMenuItems.length === 0}
                    onClick={() => addComponentRow('child_menu_item')}
                  >
                    <Plus className="mr-1 size-3.5" />
                    Produto Fixo
                  </Button>
                </div>
              </div>

              {components.length > 0 && (
                <div className="space-y-2">
                  {components.map((comp) => (
                    <div
                      key={comp.key}
                      className="border-border bg-muted/20 grid grid-cols-12 items-center gap-2 rounded-lg border p-2"
                    >
                      <div className="col-span-12 sm:col-span-6">
                        <select
                          aria-label="Componente"
                          value={comp.target_id}
                          onChange={(e) =>
                            updateComponent(comp.key, {
                              target_id: e.target.value,
                            })
                          }
                          className="border-input bg-background text-foreground h-8 w-full rounded-md border px-2 text-xs"
                        >
                          {comp.component_type === 'ingredient' &&
                            ingredients.map((ing) => (
                              <option key={ing.id} value={ing.id}>
                                [Insumo] {ing.name} ({ing.purchase_unit})
                              </option>
                            ))}
                          {comp.component_type === 'subrecipe' &&
                            subrecipes.map((sub) => (
                              <option key={sub.id} value={sub.id}>
                                [Base] {sub.name} ({sub.yield_unit})
                              </option>
                            ))}
                          {comp.component_type === 'child_menu_item' &&
                            eligibleChildMenuItems.map((m) => (
                              <option key={m.menuItemId} value={m.menuItemId}>
                                [Cardápio] {m.name} (CMV{' '}
                                {formatCentsBRL(m.unitCmvCents)})
                              </option>
                            ))}
                        </select>
                      </div>

                      <div className="col-span-6 sm:col-span-3">
                        <Input
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={comp.quantity}
                          onChange={(e) =>
                            updateComponent(comp.key, {
                              quantity: e.target.value,
                            })
                          }
                          className="h-8 text-xs"
                        />
                      </div>

                      <div className="col-span-4 sm:col-span-2">
                        {comp.component_type === 'child_menu_item' ? (
                          <span className="text-muted-foreground block px-2 text-xs">
                            un
                          </span>
                        ) : (
                          <select
                            aria-label="Unidade"
                            value={comp.usage_unit}
                            onChange={(e) =>
                              updateComponent(comp.key, {
                                usage_unit: e.target.value as MeasurementUnit,
                              })
                            }
                            className="border-input bg-background text-foreground h-8 w-full rounded-md border px-2 text-xs"
                          >
                            {UNITS.map((u) => (
                              <option key={u} value={u}>
                                {u}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      <div className="col-span-2 flex justify-end sm:col-span-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => removeComponent(comp.key)}
                        >
                          <Trash2 className="text-destructive size-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Embalagens adicionais */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="pack-std">Embalagem Base (R$)</Label>
              <Input
                id="pack-std"
                type="number"
                step="0.01"
                min="0"
                value={packagingBrl}
                onChange={(e) => setPackagingBrl(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="pack-del">Embalagem Extra Delivery (R$)</Label>
              <Input
                id="pack-del"
                type="number"
                step="0.01"
                min="0"
                value={deliveryPackagingBrl}
                onChange={(e) => setDeliveryPackagingBrl(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="profit-override">Meta Lucro Específica (%)</Label>
              <Input
                id="profit-override"
                type="number"
                step="0.5"
                min="0"
                max="85"
                placeholder="Padrão da loja"
                value={targetProfitPct}
                onChange={(e) => setTargetProfitPct(e.target.value)}
              />
            </div>
          </div>

          {/* Mapeamento external_sku e Preço Específico por Canal (iFood / Keeta / 99Food) */}
          <div className="border-border space-y-2.5 border-t pt-3">
            <Label className="flex items-center gap-1.5">
              <Link2 className="text-primary size-3.5" />
              Mapeamento Multi-Canal (`external_sku` & Preço Praticado no Canal)
            </Label>
            <p className="text-muted-foreground text-[11px]">
              Vincule o código PDV / `externalCode` usado no iFood, Keeta e
              99Food para cálculo automático de CMV na Etapa 2 e informe o preço
              específico caso seja diferente de{' '}
              {formatCentsBRL(item.priceCents)}.
            </p>
            <div className="space-y-2">
              {ALL_SALES_CHANNELS.map((ch) => (
                <div
                  key={ch}
                  className="border-border bg-muted/15 grid grid-cols-12 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
                >
                  <span className="col-span-4 font-medium">
                    {SALES_CHANNEL_LABELS[ch]}
                  </span>
                  <div className="col-span-4">
                    <Input
                      placeholder="external_sku / Código PDV"
                      value={channelDrafts[ch]?.external_sku ?? ''}
                      onChange={(e) =>
                        setChannelDrafts((prev) => ({
                          ...prev,
                          [ch]: { ...prev[ch], external_sku: e.target.value },
                        }))
                      }
                      className="h-7 text-xs"
                    />
                  </div>
                  <div className="col-span-4">
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder={`Preço R$ (padrão ${fromCents(item.priceCents).toFixed(2)})`}
                      value={channelDrafts[ch]?.price_brl ?? ''}
                      onChange={(e) =>
                        setChannelDrafts((prev) => ({
                          ...prev,
                          [ch]: { ...prev[ch], price_brl: e.target.value },
                        }))
                      }
                      className="h-7 text-xs"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="sheet-notes">Observações da Receita</Label>
            <Input
              id="sheet-notes"
              placeholder="Ex: Porcionador padrão 85g"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Cancelar
          </Button>
          <Button type="button" onClick={handleSave} disabled={saving}>
            {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
            Salvar Ficha & SKUs
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
