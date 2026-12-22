'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import {
  Plus,
  Pencil,
  Trash2,
  Loader2,
  TrendingUp,
  Package,
  ChefHat,
} from 'lucide-react';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  computeIngredientCostPerCanonicalUnitCents,
  resolveAllSubrecipes,
} from '@/lib/finance/cost-engine';
import { simulateIngredientPriceImpact } from '@/lib/finance/menu-engineering';
import {
  formatCentsBRL,
  fromCents,
  getCanonicalUnit,
  toCents,
} from '@/lib/finance/money';
import type {
  FinancialIngredient,
  FinancialSettings,
  FinancialSubrecipe,
  IngredientKind,
  MeasurementUnit,
  MenuItemCostSheet,
  MenuItemForCosting,
} from '@/lib/finance/types';

interface IngredientsSubrecipesTabProps {
  ingredients: FinancialIngredient[];
  subrecipes: FinancialSubrecipe[];
  menuItems: MenuItemForCosting[];
  costSheets: MenuItemCostSheet[];
  settings: FinancialSettings;
  onRefresh: () => void;
}

const UNITS: MeasurementUnit[] = ['kg', 'g', 'l', 'ml', 'un'];

const KIND_LABEL: Record<IngredientKind, string> = {
  ingredient: 'Insumo Cozinha',
  packaging: 'Embalagem',
  resale: 'Revenda Pronta',
};

export function IngredientsSubrecipesTab({
  ingredients,
  subrecipes,
  menuItems,
  costSheets,
  settings,
  onRefresh,
}: IngredientsSubrecipesTabProps) {
  // Dialog de Insumo
  const [ingModalOpen, setIngModalOpen] = useState(false);
  const [editingIng, setEditingIng] = useState<FinancialIngredient | null>(null);
  const [ingName, setIngName] = useState('');
  const [ingKind, setIngKind] = useState<IngredientKind>('ingredient');
  const [ingUnit, setIngUnit] = useState<MeasurementUnit>('kg');
  const [ingQty, setIngQty] = useState('1');
  const [ingCostBrl, setIngCostBrl] = useState('');
  const [ingYieldPct, setIngYieldPct] = useState('100');
  const [ingSupplier, setIngSupplier] = useState('');
  const [savingIng, setSavingIng] = useState(false);

  // Simulador de Impacto de Inflação de um Insumo
  const [impactIng, setImpactIng] = useState<FinancialIngredient | null>(null);
  const [impactNewPriceBrl, setImpactNewPriceBrl] = useState('');

  // Dialog de Sub-receita
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<FinancialSubrecipe | null>(null);
  const [subName, setSubName] = useState('');
  const [subYieldQty, setSubYieldQty] = useState('1000');
  const [subYieldUnit, setSubYieldUnit] = useState<MeasurementUnit>('g');
  const [subItems, setSubItems] = useState<
    Array<{ key: string; ingredient_id: string; quantity: string; usage_unit: MeasurementUnit }>
  >([]);
  const [savingSub, setSavingSub] = useState(false);

  const ingredientsMap = new Map(ingredients.map((i) => [i.id, i]));
  const resolvedSubs = resolveAllSubrecipes(subrecipes, ingredientsMap);

  const openNewIngredient = () => {
    setEditingIng(null);
    setIngName('');
    setIngKind('ingredient');
    setIngUnit('kg');
    setIngQty('1');
    setIngCostBrl('');
    setIngYieldPct('100');
    setIngSupplier('');
    setIngModalOpen(true);
  };

  const openEditIngredient = (ing: FinancialIngredient) => {
    setEditingIng(ing);
    setIngName(ing.name);
    setIngKind(ing.kind);
    setIngUnit(ing.purchase_unit);
    setIngQty(String(ing.purchase_qty));
    setIngCostBrl(fromCents(ing.purchase_cost_cents).toFixed(2));
    setIngYieldPct(String(ing.yield_pct));
    setIngSupplier(ing.supplier ?? '');
    setIngModalOpen(true);
  };

  const saveIngredient = async () => {
    if (!ingName.trim()) {
      toast.error('Informe o nome do insumo ou embalagem.');
      return;
    }
    const qty = Number(ingQty.replace(',', '.'));
    const costCents = toCents(Number(ingCostBrl.replace(',', '.')) || 0);
    const yieldPct = Number(ingYieldPct.replace(',', '.'));

    if (!(qty > 0) || !(yieldPct > 0 && yieldPct <= 100)) {
      toast.error('Verifique a quantidade (> 0) e aproveitamento (1% a 100%).');
      return;
    }

    setSavingIng(true);
    try {
      const url = editingIng
        ? `/api/finance/ingredients/${editingIng.id}`
        : '/api/finance/ingredients';
      const method = editingIng ? 'PATCH' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: ingName.trim(),
          kind: ingKind,
          purchase_unit: ingUnit,
          purchase_qty: qty,
          purchase_cost_cents: costCents,
          yield_pct: yieldPct,
          supplier: ingSupplier.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao salvar insumo.');
        return;
      }
      toast.success(
        editingIng ? 'Insumo atualizado!' : 'Insumo cadastrado com sucesso!'
      );
      setIngModalOpen(false);
      onRefresh();
    } catch {
      toast.error('Erro de conexão ao salvar insumo.');
    } finally {
      setSavingIng(false);
    }
  };

  const deleteIngredient = async (ing: FinancialIngredient) => {
    try {
      const res = await fetch(`/api/finance/ingredients/${ing.id}`, {
        method: 'DELETE',
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Não foi possível remover o insumo.');
        return;
      }
      toast.success(
        json.archived
          ? `"${ing.name}" arquivado (em uso por fichas técnicas).`
          : `"${ing.name}" removido.`
      );
      onRefresh();
    } catch {
      toast.error('Erro ao remover insumo.');
    }
  };

  const openNewSubrecipe = () => {
    setEditingSub(null);
    setSubName('');
    setSubYieldQty('50');
    setSubYieldUnit('un');
    setSubItems(
      ingredients[0]
        ? [
            {
              key: `s-${Date.now()}`,
              ingredient_id: ingredients[0].id,
              quantity: '1000',
              usage_unit:
                ingredients[0].purchase_unit === 'kg'
                  ? 'g'
                  : ingredients[0].purchase_unit,
            },
          ]
        : []
    );
    setSubModalOpen(true);
  };

  const openEditSubrecipe = (sub: FinancialSubrecipe) => {
    setEditingSub(sub);
    setSubName(sub.name);
    setSubYieldQty(String(sub.yield_qty));
    setSubYieldUnit(sub.yield_unit);
    setSubItems(
      (sub.items ?? []).map((i, idx) => ({
        key: `${i.id || idx}-${Date.now()}`,
        ingredient_id: i.ingredient_id,
        quantity: String(i.quantity),
        usage_unit: i.usage_unit,
      }))
    );
    setSubModalOpen(true);
  };

  const saveSubrecipe = async () => {
    if (!subName.trim() || !(Number(subYieldQty) > 0)) {
      toast.error('Informe o nome e rendimento válido da sub-receita.');
      return;
    }
    setSavingSub(true);
    try {
      const url = editingSub
        ? `/api/finance/subrecipes/${editingSub.id}`
        : '/api/finance/subrecipes';
      const method = editingSub ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: subName.trim(),
          yield_qty: Number(subYieldQty.replace(',', '.')),
          yield_unit: subYieldUnit,
          items: subItems.map((i) => ({
            ingredient_id: i.ingredient_id,
            quantity: Number(i.quantity.replace(',', '.')),
            usage_unit: i.usage_unit,
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao salvar sub-receita.');
        return;
      }
      toast.success(
        editingSub ? 'Sub-receita atualizada!' : 'Sub-receita criada!'
      );
      setSubModalOpen(false);
      onRefresh();
    } catch {
      toast.error('Erro de conexão ao salvar sub-receita.');
    } finally {
      setSavingSub(false);
    }
  };

  const deleteSubrecipe = async (sub: FinancialSubrecipe) => {
    try {
      const res = await fetch(`/api/finance/subrecipes/${sub.id}`, {
        method: 'DELETE',
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Erro ao remover sub-receita.');
        return;
      }
      toast.success(`Sub-receita "${sub.name}" removida.`);
      onRefresh();
    } catch {
      toast.error('Erro ao remover sub-receita.');
    }
  };

  const impactResults =
    impactIng && Number(impactNewPriceBrl.replace(',', '.')) >= 0
      ? simulateIngredientPriceImpact(
          {
            menuItems,
            costSheets,
            ingredients,
            subrecipes,
            settings,
          },
          impactIng.id,
          toCents(Number(impactNewPriceBrl.replace(',', '.')) || 0)
        )
      : [];

  return (
    <div className="space-y-6">
      {/* Catálogo de Insumos, Embalagens e Revenda */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Package className="text-primary size-4" />
              Insumos, Embalagens & Mercadorias de Revenda ({ingredients.length})
            </CardTitle>
            <CardDescription>
              O custo líquido já incorpora automaticamente o{' '}
              <strong>Fator de Aproveitamento (%)</strong> pós-limpeza/perda.
            </CardDescription>
          </div>
          <Button type="button" size="sm" onClick={openNewIngredient}>
            <Plus className="mr-1.5 size-4" />
            Novo Insumo / Embalagem
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          {ingredients.length === 0 ? (
            <div className="text-muted-foreground p-8 text-center text-sm">
              Nenhum insumo ou embalagem cadastrado ainda. Clique em{' '}
              <strong>Novo Insumo / Embalagem</strong> para começar suas fichas
              técnicas.
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Nome / Fornecedor</TableHead>
                  <TableHead>Tipo</TableHead>
                  <TableHead className="text-right">Compra</TableHead>
                  <TableHead className="text-right">Aproveit.</TableHead>
                  <TableHead className="text-right">
                    Custo Líquido Útil
                  </TableHead>
                  <TableHead className="pr-4 text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ingredients.map((ing) => {
                  const perCanonCents =
                    computeIngredientCostPerCanonicalUnitCents(ing);
                  const canon = getCanonicalUnit(ing.purchase_unit);
                  const displayCost =
                    canon === 'g'
                      ? `${formatCentsBRL(Math.round(perCanonCents * 1000))} / kg útil`
                      : canon === 'ml'
                        ? `${formatCentsBRL(Math.round(perCanonCents * 1000))} / L útil`
                        : `${formatCentsBRL(Math.round(perCanonCents))} / un`;

                  return (
                    <TableRow key={ing.id}>
                      <TableCell className="pl-4">
                        <p className="text-foreground font-medium">{ing.name}</p>
                        {ing.supplier && (
                          <p className="text-muted-foreground text-[11px]">
                            Fornecedor: {ing.supplier}
                          </p>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-[11px]">
                          {KIND_LABEL[ing.kind]}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatCentsBRL(ing.purchase_cost_cents)}{' '}
                        <span className="text-muted-foreground text-xs">
                          / {ing.purchase_qty} {ing.purchase_unit}
                        </span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {ing.yield_pct}%
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">
                        {displayCost}
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            title="Simular impacto de alta deste insumo no cardápio"
                            onClick={() => {
                              setImpactIng(ing);
                              setImpactNewPriceBrl(
                                (
                                  fromCents(ing.purchase_cost_cents) * 1.15
                                ).toFixed(2)
                              );
                            }}
                          >
                            <TrendingUp className="size-3.5 text-amber-500" />
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => openEditIngredient(ing)}
                          >
                            <Pencil className="size-3.5" />
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => deleteIngredient(ing)}
                          >
                            <Trash2 className="text-destructive size-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Sub-receitas / Bases de Produção */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <ChefHat className="text-primary size-4" />
              Sub-receitas & Bases de Produção ({subrecipes.length})
            </CardTitle>
            <CardDescription>
              Cadastre bateladas de Massa de Empanada, Recheios e Cebola
              Caramelizada para reutilizar nas fichas técnicas.
            </CardDescription>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={ingredients.length === 0}
            onClick={openNewSubrecipe}
          >
            <Plus className="mr-1.5 size-4" />
            Nova Sub-receita
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          {subrecipes.length === 0 ? (
            <div className="text-muted-foreground p-8 text-center text-sm">
              Nenhuma sub-receita cadastrada. Cadastre seus insumos acima e crie
              bases como &ldquo;Massa Padrão (50 discos)&rdquo;.
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Sub-receita</TableHead>
                  <TableHead className="text-right">Rendimento</TableHead>
                  <TableHead className="text-right">Custo Batelada</TableHead>
                  <TableHead className="text-right">Custo Unitário</TableHead>
                  <TableHead className="pr-4 text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {subrecipes.map((sub) => {
                  const res = resolvedSubs.get(sub.id);
                  const batchCents = res?.batchTotalCostCents ?? 0;
                  const perUnitLabel =
                    res?.canonicalUnit === 'g'
                      ? `${formatCentsBRL(Math.round(res.costPerCanonicalUnitCents * 1000))} / kg`
                      : res?.canonicalUnit === 'ml'
                        ? `${formatCentsBRL(Math.round(res.costPerCanonicalUnitCents * 1000))} / L`
                        : `${formatCentsBRL(Math.round(res?.costPerCanonicalUnitCents ?? 0))} / un`;

                  return (
                    <TableRow key={sub.id}>
                      <TableCell className="pl-4">
                        <p className="text-foreground font-medium">{sub.name}</p>
                        <p className="text-muted-foreground text-[11px]">
                          {(sub.items ?? []).length} ingrediente(s)
                        </p>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {sub.yield_qty} {sub.yield_unit}
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">
                        {formatCentsBRL(batchCents)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {perUnitLabel}
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => openEditSubrecipe(sub)}
                          >
                            <Pencil className="size-3.5" />
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => deleteSubrecipe(sub)}
                          >
                            <Trash2 className="text-destructive size-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Modal Criar/Editar Insumo */}
      <Dialog open={ingModalOpen} onOpenChange={setIngModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {editingIng ? 'Editar Insumo' : 'Novo Insumo / Embalagem'}
            </DialogTitle>
            <DialogDescription>
              Informe o preço da embalagem fechada comprada do fornecedor e o %
              de aproveitamento líquido.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <Label htmlFor="ing-name">Nome</Label>
              <Input
                id="ing-name"
                placeholder="Ex: Queijo Mussarela Peça"
                value={ingName}
                onChange={(e) => setIngName(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="ing-kind">Classificação</Label>
                <select
                  id="ing-kind"
                  value={ingKind}
                  onChange={(e) => setIngKind(e.target.value as IngredientKind)}
                  className="border-input bg-background text-foreground h-8 w-full rounded-lg border px-2.5 text-sm"
                >
                  <option value="ingredient">Insumo Cozinha</option>
                  <option value="packaging">Embalagem</option>
                  <option value="resale">Revenda Pronta</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="ing-supplier">Fornecedor (opcional)</Label>
                <Input
                  id="ing-supplier"
                  placeholder="Ex: Atacadão"
                  value={ingSupplier}
                  onChange={(e) => setIngSupplier(e.target.value)}
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label htmlFor="ing-qty">Qtd Compra</Label>
                <Input
                  id="ing-qty"
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={ingQty}
                  onChange={(e) => setIngQty(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ing-unit">Unidade</Label>
                <select
                  id="ing-unit"
                  value={ingUnit}
                  onChange={(e) =>
                    setIngUnit(e.target.value as MeasurementUnit)
                  }
                  className="border-input bg-background text-foreground h-8 w-full rounded-lg border px-2 text-sm"
                >
                  {UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="ing-yield">Aproveit. (%)</Label>
                <Input
                  id="ing-yield"
                  type="number"
                  step="1"
                  min="1"
                  max="100"
                  value={ingYieldPct}
                  onChange={(e) => setIngYieldPct(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="ing-cost">Preço Pago na Embalagem (R$)</Label>
              <Input
                id="ing-cost"
                type="number"
                step="0.01"
                min="0"
                placeholder="Ex: 38.90"
                value={ingCostBrl}
                onChange={(e) => setIngCostBrl(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setIngModalOpen(false)}
            >
              Cancelar
            </Button>
            <Button type="button" onClick={saveIngredient} disabled={savingIng}>
              {savingIng && <Loader2 className="mr-2 size-4 animate-spin" />}
              Salvar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Criar/Editar Sub-receita */}
      <Dialog open={subModalOpen} onOpenChange={setSubModalOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {editingSub ? 'Editar Sub-receita' : 'Nova Sub-receita / Base'}
            </DialogTitle>
            <DialogDescription>
              Defina os ingredientes da batelada e quanto ela rende pronta (ex:
              50 discos `un` ou 2500 `g` de recheio).
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <Label htmlFor="sub-name">Nome da Base</Label>
              <Input
                id="sub-name"
                placeholder="Ex: Massa Artesanal de Empanada (50 discos)"
                value={subName}
                onChange={(e) => setSubName(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="sub-y-qty">Rendimento Líquido Pronto</Label>
                <Input
                  id="sub-y-qty"
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={subYieldQty}
                  onChange={(e) => setSubYieldQty(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="sub-y-unit">Unidade do Rendimento</Label>
                <select
                  id="sub-y-unit"
                  value={subYieldUnit}
                  onChange={(e) =>
                    setSubYieldUnit(e.target.value as MeasurementUnit)
                  }
                  className="border-input bg-background text-foreground h-8 w-full rounded-lg border px-2.5 text-sm"
                >
                  {UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Ingredientes da Batelada</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    ingredients[0] &&
                    setSubItems((prev) => [
                      ...prev,
                      {
                        key: `s-${Date.now()}-${Math.random()}`,
                        ingredient_id: ingredients[0].id,
                        quantity: '100',
                        usage_unit: 'g',
                      },
                    ])
                  }
                >
                  <Plus className="mr-1 size-3.5" />
                  Adicionar Insumo
                </Button>
              </div>
              {subItems.map((si) => (
                <div
                  key={si.key}
                  className="border-border grid grid-cols-12 items-center gap-2 rounded-lg border p-2"
                >
                  <div className="col-span-6">
                    <select
                      aria-label="Insumo"
                      value={si.ingredient_id}
                      onChange={(e) =>
                        setSubItems((prev) =>
                          prev.map((r) =>
                            r.key === si.key
                              ? { ...r, ingredient_id: e.target.value }
                              : r
                          )
                        )
                      }
                      className="border-input bg-background text-foreground h-8 w-full rounded-md border px-2 text-xs"
                    >
                      {ingredients.map((ing) => (
                        <option key={ing.id} value={ing.id}>
                          {ing.name} ({ing.purchase_unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-3">
                    <Input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={si.quantity}
                      onChange={(e) =>
                        setSubItems((prev) =>
                          prev.map((r) =>
                            r.key === si.key
                              ? { ...r, quantity: e.target.value }
                              : r
                          )
                        )
                      }
                      className="h-8 text-xs"
                    />
                  </div>
                  <div className="col-span-2">
                    <select
                      aria-label="Unidade"
                      value={si.usage_unit}
                      onChange={(e) =>
                        setSubItems((prev) =>
                          prev.map((r) =>
                            r.key === si.key
                              ? {
                                  ...r,
                                  usage_unit: e.target.value as MeasurementUnit,
                                }
                              : r
                          )
                        )
                      }
                      className="border-input bg-background text-foreground h-8 w-full rounded-md border px-1.5 text-xs"
                    >
                      {UNITS.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-1 flex justify-end">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      onClick={() =>
                        setSubItems((prev) =>
                          prev.filter((r) => r.key !== si.key)
                        )
                      }
                    >
                      <Trash2 className="text-destructive size-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setSubModalOpen(false)}
            >
              Cancelar
            </Button>
            <Button type="button" onClick={saveSubrecipe} disabled={savingSub}>
              {savingSub && <Loader2 className="mr-2 size-4 animate-spin" />}
              Salvar Sub-receita
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Simulador de Impacto de Inflação do Insumo */}
      <Dialog
        open={Boolean(impactIng)}
        onOpenChange={(open) => !open && setImpactIng(null)}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Impacto de Reajuste — {impactIng?.name}
            </DialogTitle>
            <DialogDescription>
              Preço atual:{' '}
              <strong>
                {impactIng ? formatCentsBRL(impactIng.purchase_cost_cents) : ''}
              </strong>{' '}
              por {impactIng?.purchase_qty} {impactIng?.purchase_unit}. Veja o
              efeito cascata em todas as empanadas e combos:
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="sim-new-ing-price">
                Novo Preço do Fornecedor (R$)
              </Label>
              <Input
                id="sim-new-ing-price"
                type="number"
                step="0.01"
                min="0"
                value={impactNewPriceBrl}
                onChange={(e) => setImpactNewPriceBrl(e.target.value)}
              />
            </div>
            {impactResults.length === 0 ? (
              <p className="text-muted-foreground py-3 text-xs">
                Nenhum item do cardápio sofre alteração de CMV com este valor (ou
                este insumo ainda não foi vinculado a fichas técnicas).
              </p>
            ) : (
              <div className="max-h-60 overflow-y-auto rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Produto / Combo</TableHead>
                      <TableHead className="text-right">CMV Antes</TableHead>
                      <TableHead className="text-right">CMV Novo</TableHead>
                      <TableHead className="text-right">Variação</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {impactResults.map((row) => (
                      <TableRow key={row.menuItemId}>
                        <TableCell className="text-xs font-medium">
                          {row.name}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {formatCentsBRL(row.previousCmvCents)}
                        </TableCell>
                        <TableCell className="text-right text-xs font-semibold tabular-nums">
                          {formatCentsBRL(row.newCmvCents)}
                        </TableCell>
                        <TableCell className="text-right text-xs font-semibold tabular-nums">
                          <span
                            className={
                              row.deltaCmvCents > 0
                                ? 'text-amber-500'
                                : 'text-emerald-500'
                            }
                          >
                            {row.deltaCmvCents > 0 ? '+' : ''}
                            {formatCentsBRL(row.deltaCmvCents)}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
          <DialogFooter showCloseButton />
        </DialogContent>
      </Dialog>
    </div>
  );
}
