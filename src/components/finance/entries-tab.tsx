'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Plus,
  CheckCircle2,
  Clock,
  CopyPlus,
  Trash2,
  Pencil,
  Loader2,
  Receipt,
  Layers,
  Landmark,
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
import { formatCentsBRL, fromCents, toCents } from '@/lib/finance/money';
import {
  SALES_CHANNEL_LABELS,
  type FinancialCategory,
  type FinancialEntry,
  type FinancialEntryStatus,
  type FinancialLedgerEvent,
  type FinancialRecurrence,
  type FinancialSettlement,
} from '@/lib/finance/types';
import { cn } from '@/lib/utils';

interface EntriesTabProps {
  entries: FinancialEntry[];
  ledgerEvents: FinancialLedgerEvent[];
  settlements: FinancialSettlement[];
  categories: FinancialCategory[];
  onRefresh: () => void;
}

function nextMonthDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  const target = new Date(Date.UTC(y, m, Math.min(d, 28)));
  return target.toISOString().slice(0, 10);
}

export function EntriesTab({
  entries,
  ledgerEvents,
  settlements,
  categories,
  onRefresh,
}: EntriesTabProps) {
  const [subView, setSubView] = useState<'expenses' | 'ledger' | 'settlements'>(
    'expenses'
  );
  const [statusFilter, setStatusFilter] = useState<'ALL' | FinancialEntryStatus>(
    'ALL'
  );
  const [modalOpen, setModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<FinancialEntry | null>(null);
  const [saving, setSaving] = useState(false);

  const today = new Date().toISOString().slice(0, 10);

  const [categoryId, setCategoryId] = useState('');
  const [description, setDescription] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const [amountBrl, setAmountBrl] = useState('');
  const [competenceDate, setCompetenceDate] = useState(today);
  const [dueDate, setDueDate] = useState(today);
  const [status, setStatus] = useState<FinancialEntryStatus>('pending');
  const [paidDate, setPaidDate] = useState(today);
  const [recurrence, setRecurrence] = useState<FinancialRecurrence>('none');

  const categoriesById = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories]
  );

  const summary = useMemo(() => {
    let paidOutCents = 0;
    let pendingOutCents = 0;
    let scheduledSettlementsCents = 0;
    let paidSettlementsCents = 0;

    for (const e of entries) {
      if (e.status === 'cancelled' || e.direction === 'inflow') continue;
      if (e.status === 'paid') paidOutCents += e.amount_cents;
      else pendingOutCents += e.amount_cents;
    }
    for (const s of settlements) {
      if (s.status === 'SCHEDULED') scheduledSettlementsCents += s.amount_cents;
      if (s.status === 'PAID') paidSettlementsCents += s.amount_cents;
    }
    return {
      paidOutCents,
      pendingOutCents,
      scheduledSettlementsCents,
      paidSettlementsCents,
    };
  }, [entries, settlements]);

  const filteredEntries = useMemo(
    () =>
      entries.filter((e) =>
        statusFilter === 'ALL' ? true : e.status === statusFilter
      ),
    [entries, statusFilter]
  );

  const openNew = () => {
    setEditingEntry(null);
    const defaultOutCat =
      categories.find((c) => c.code === '5.02') ?? categories[0];
    setCategoryId(defaultOutCat?.id ?? '');
    setDescription('');
    setCounterparty('');
    setAmountBrl('');
    setCompetenceDate(today);
    setDueDate(today);
    setStatus('pending');
    setPaidDate(today);
    setRecurrence('monthly');
    setModalOpen(true);
  };

  const openEdit = (entry: FinancialEntry) => {
    setEditingEntry(entry);
    setCategoryId(entry.category_id);
    setDescription(entry.description);
    setCounterparty(entry.counterparty ?? '');
    setAmountBrl(fromCents(entry.amount_cents).toFixed(2));
    setCompetenceDate(entry.competence_date);
    setDueDate(entry.due_date);
    setStatus(entry.status);
    setPaidDate(entry.paid_date ?? today);
    setRecurrence(entry.recurrence);
    setModalOpen(true);
  };

  const handleSave = async () => {
    const amountCents = toCents(Number(amountBrl.replace(',', '.')) || 0);
    if (!categoryId || !description.trim() || amountCents <= 0) {
      toast.error('Preencha categoria, descrição e valor maior que zero.');
      return;
    }

    setSaving(true);
    try {
      const url = editingEntry
        ? `/api/finance/entries/${editingEntry.id}`
        : '/api/finance/entries';
      const method = editingEntry ? 'PATCH' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category_id: categoryId,
          description: description.trim(),
          counterparty: counterparty.trim() || null,
          amount_cents: amountCents,
          competence_date: competenceDate,
          due_date: dueDate,
          status,
          paid_date: status === 'paid' ? paidDate : null,
          recurrence,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao salvar lançamento.');
        return;
      }
      toast.success(
        editingEntry ? 'Despesa atualizada!' : 'Despesa registrada!'
      );
      setModalOpen(false);
      onRefresh();
    } catch {
      toast.error('Erro de conexão ao salvar lançamento.');
    } finally {
      setSaving(false);
    }
  };

  const markEntryAsPaid = async (entry: FinancialEntry) => {
    try {
      const res = await fetch(`/api/finance/entries/${entry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'paid', paid_date: today }),
      });
      if (!res.ok) {
        const json = await res.json();
        toast.error(json.error || 'Não foi possível dar baixa.');
        return;
      }
      toast.success(`Baixa realizada em "${entry.description}"!`);
      onRefresh();
    } catch {
      toast.error('Erro ao dar baixa.');
    }
  };

  const duplicateNextMonth = async (entry: FinancialEntry) => {
    try {
      const res = await fetch('/api/finance/entries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category_id: entry.category_id,
          description: entry.description,
          counterparty: entry.counterparty,
          amount_cents: entry.amount_cents,
          competence_date: nextMonthDate(entry.competence_date),
          due_date: nextMonthDate(entry.due_date),
          status: 'pending',
          recurrence: entry.recurrence,
        }),
      });
      if (!res.ok) {
        const json = await res.json();
        toast.error(json.error || 'Erro ao duplicar lançamento.');
        return;
      }
      toast.success('Despesa projetada para o próximo mês!');
      onRefresh();
    } catch {
      toast.error('Erro ao duplicar.');
    }
  };

  const deleteEntry = async (entry: FinancialEntry) => {
    try {
      const res = await fetch(`/api/finance/entries/${entry.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) return;
      toast.success('Lançamento excluído.');
      onRefresh();
    } catch {
      toast.error('Erro ao excluir.');
    }
  };

  const markSettlementPaid = async (settlement: FinancialSettlement) => {
    try {
      const res = await fetch('/api/finance/settlements', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: settlement.id,
          status: 'PAID',
          payment_date: today,
        }),
      });
      if (!res.ok) {
        const json = await res.json();
        toast.error(json.error || 'Falha ao conciliar repasse.');
        return;
      }
      toast.success('Repasse marcado como recebido em conta!');
      onRefresh();
    } catch {
      toast.error('Erro ao conciliar repasse.');
    }
  };

  return (
    <div className="space-y-5">
      {/* KPIs de Fluxo de Caixa & Repasses */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Despesas Pagas (Caixa)</CardDescription>
            <CardTitle className="text-xl font-bold">
              {formatCentsBRL(summary.paidOutCents)}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Despesas a Pagar</CardDescription>
            <CardTitle className="text-xl font-bold text-amber-500">
              {formatCentsBRL(summary.pendingOutCents)}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Repasses Agendados (Marketplaces)</CardDescription>
            <CardTitle className="text-xl font-bold text-blue-500">
              {formatCentsBRL(summary.scheduledSettlementsCents)}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Repasses Conciliados (Pagos)</CardDescription>
            <CardTitle className="text-xl font-bold text-emerald-500">
              {formatCentsBRL(summary.paidSettlementsCents)}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      {/* Seletor das 3 Visões: Despesas, Ledger Events (v3.0) e Repasses (Settlements) */}
      <div className="bg-muted inline-flex flex-wrap gap-1 rounded-lg p-1">
        <button
          type="button"
          onClick={() => setSubView('expenses')}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
            subView === 'expenses'
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <Receipt className="size-3.5" />
          Despesas Fixas & Variáveis ({entries.length})
        </button>
        <button
          type="button"
          onClick={() => setSubView('ledger')}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
            subView === 'ledger'
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <Layers className="size-3.5" />
          Eventos do Ledger Multi-Canal ({ledgerEvents.length})
        </button>
        <button
          type="button"
          onClick={() => setSubView('settlements')}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
            subView === 'settlements'
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <Landmark className="size-3.5" />
          Repasses & Conciliação ({settlements.length})
        </button>
      </div>

      {/* 1. Visão de Despesas Operacionais e Fixas */}
      {subView === 'expenses' && (
        <Card>
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="text-base">
                Despesas Operacionais, Fixas & Compras
              </CardTitle>
              <CardDescription>
                Aluguel, Folha, Energia/Gás, Marketing, Embalagens extras,
                Sistemas/Taxas fixas, Impostos e Juros.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <select
                aria-label="Filtrar status"
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as 'ALL' | FinancialEntryStatus)
                }
                className="border-input bg-background text-foreground h-8 rounded-lg border px-2.5 text-xs"
              >
                <option value="ALL">Todos os status</option>
                <option value="pending">Pendentes</option>
                <option value="paid">Pagos</option>
              </select>
              <Button type="button" size="sm" onClick={openNew}>
                <Plus className="mr-1.5 size-4" />
                Nova Despesa / Conta
              </Button>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {filteredEntries.length === 0 ? (
              <div className="text-muted-foreground p-8 text-center text-sm">
                Nenhuma despesa cadastrada. Clique em{' '}
                <strong>Nova Despesa / Conta</strong> para lançar Aluguel,
                Folha, Gás ou Compras.
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">Descrição / Fornecedor</TableHead>
                    <TableHead>Categoria DRE</TableHead>
                    <TableHead>Competência</TableHead>
                    <TableHead>Vencimento</TableHead>
                    <TableHead className="text-right">Valor</TableHead>
                    <TableHead className="text-center">Status</TableHead>
                    <TableHead className="pr-4 text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredEntries.map((entry) => {
                    const cat = categoriesById.get(entry.category_id);
                    const isOverdue =
                      entry.status === 'pending' && entry.due_date < today;
                    return (
                      <TableRow key={entry.id}>
                        <TableCell className="pl-4">
                          <p className="text-foreground font-medium">
                            {entry.description}
                          </p>
                          <p className="text-muted-foreground text-[11px]">
                            {entry.counterparty || 'Geral'}
                            {entry.recurrence === 'monthly'
                              ? ' • Recorrente Mensal'
                              : ''}
                          </p>
                        </TableCell>
                        <TableCell className="text-muted-foreground text-xs">
                          {cat ? `[${cat.code}] ${cat.name}` : '—'}
                        </TableCell>
                        <TableCell className="text-xs tabular-nums">
                          {entry.competence_date}
                        </TableCell>
                        <TableCell
                          className={cn(
                            'text-xs tabular-nums',
                            isOverdue && 'text-destructive font-semibold'
                          )}
                        >
                          {entry.due_date}
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">
                          {entry.direction === 'inflow' ? '+' : '-'}
                          {formatCentsBRL(entry.amount_cents)}
                        </TableCell>
                        <TableCell className="text-center">
                          {entry.status === 'paid' ? (
                            <Badge variant="secondary" className="gap-1">
                              <CheckCircle2 className="size-3 text-emerald-500" />
                              Pago ({entry.paid_date})
                            </Badge>
                          ) : (
                            <Badge
                              variant={isOverdue ? 'destructive' : 'outline'}
                              className="gap-1"
                            >
                              <Clock className="size-3" />
                              {isOverdue ? 'Atrasado' : 'Pendente'}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="pr-4 text-right">
                          <div className="inline-flex items-center gap-1">
                            {entry.status === 'pending' && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => markEntryAsPaid(entry)}
                              >
                                Dar Baixa
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="ghost"
                              title="Projetar próximo mês"
                              onClick={() => duplicateNextMonth(entry)}
                            >
                              <CopyPlus className="size-3.5" />
                            </Button>
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="ghost"
                              onClick={() => openEdit(entry)}
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="ghost"
                              onClick={() => deleteEntry(entry)}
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
      )}

      {/* 2. Visão de Eventos do Ledger Multi-Canal (`financial_ledger_events`) */}
      {subView === 'ledger' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Ledger de Eventos Financeiros Multi-Canal (`financial_ledger_events`)
            </CardTitle>
            <CardDescription>
              Modelo idempotente compatível com `/financial-events` v3.0 do
              iFood (SALE, COMMISSION, PAYMENT_FEE, ANTICIPATION_FEE, REFUND,
              SUBSIDY, DELIVERY_FEE).
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {ledgerEvents.length === 0 ? (
              <div className="text-muted-foreground p-8 text-center text-sm">
                Nenhum evento de marketplace registrado ainda. Utilize a aba{' '}
                <strong>Integrações (iFood/CSV)</strong> para lançar um
                fechamento ou importar CSV.
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">Canal / ID Evento</TableHead>
                    <TableHead>Tipo</TableHead>
                    <TableHead>Competência</TableHead>
                    <TableHead>Previsão Repasse</TableHead>
                    <TableHead className="text-right">CMV Associado</TableHead>
                    <TableHead className="pr-4 text-right">Valor</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ledgerEvents.map((evt) => (
                    <TableRow key={evt.id}>
                      <TableCell className="pl-4">
                        <p className="text-foreground text-xs font-semibold">
                          {SALES_CHANNEL_LABELS[evt.channel] ?? evt.channel}
                        </p>
                        <p className="text-muted-foreground font-mono text-[10px]">
                          {evt.external_event_id}
                        </p>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-[10px]">
                          {evt.event_type}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {evt.competence_date}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {evt.expected_settlement_date || '—'}
                      </TableCell>
                      <TableCell className="text-right text-xs tabular-nums">
                        {evt.cmv_cents ? formatCentsBRL(evt.cmv_cents) : '—'}
                      </TableCell>
                      <TableCell
                        className={cn(
                          'pr-4 text-right font-semibold tabular-nums',
                          evt.direction === 'CREDIT'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-destructive'
                        )}
                      >
                        {evt.direction === 'CREDIT' ? '+' : '-'}
                        {formatCentsBRL(evt.amount_cents)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {/* 3. Visão de Repasses e Conciliação Bancária (`settlements`) */}
      {subView === 'settlements' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Repasses & Conciliação Bancária (`settlements`)
            </CardTitle>
            <CardDescription>
              Acompanhe os repasses líquidos agendados e pagos pelos canais
              (REPASSE, REGISTRO_RECEBIVEIS, BOLETO, MANUAL).
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {settlements.length === 0 ? (
              <div className="text-muted-foreground p-8 text-center text-sm">
                Nenhum repasse cadastrado. Ao registrar um fechamento manual na
                aba <strong>Integrações</strong>, o repasse líquido é gerado
                automaticamente aqui.
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">Canal / ID Repasse</TableHead>
                    <TableHead>Tipo</TableHead>
                    <TableHead>Data Prevista</TableHead>
                    <TableHead>Data Efetiva</TableHead>
                    <TableHead className="text-right">Valor Líquido</TableHead>
                    <TableHead className="text-center">Status</TableHead>
                    <TableHead className="pr-4 text-right">Conciliar</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {settlements.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell className="pl-4">
                        <p className="text-foreground text-xs font-semibold">
                          {SALES_CHANNEL_LABELS[s.channel] ?? s.channel}
                        </p>
                        <p className="text-muted-foreground text-[11px]">
                          {s.notes || s.external_settlement_id}
                        </p>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-[10px]">
                          {s.settlement_type}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {s.original_payment_date}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {s.payment_date || '—'}
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">
                        {formatCentsBRL(s.amount_cents)}
                      </TableCell>
                      <TableCell className="text-center">
                        <Badge
                          variant={
                            s.status === 'PAID'
                              ? 'secondary'
                              : s.status === 'FAILED'
                                ? 'destructive'
                                : 'outline'
                          }
                        >
                          {s.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        {s.status === 'SCHEDULED' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => markSettlementPaid(s)}
                          >
                            Confirmar Depósito
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {/* Modal Nova / Editar Despesa */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingEntry ? 'Editar Despesa / Conta' : 'Nova Despesa / Conta'}
            </DialogTitle>
            <DialogDescription>
              Classifique a despesa na linha correspondente do DRE Gerencial.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <Label htmlFor="ent-cat">Categoria do DRE</Label>
              <select
                id="ent-cat"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="border-input bg-background text-foreground h-9 w-full rounded-lg border px-2.5 text-xs"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    [{c.code}] {c.name} ({c.direction === 'inflow' ? '+' : '-'})
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="ent-desc">Descrição</Label>
                <Input
                  id="ent-desc"
                  placeholder="Ex: Aluguel Loja Dezembro"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ent-cp">Fornecedor / Favorecido</Label>
                <Input
                  id="ent-cp"
                  placeholder="Ex: Imobiliária Central"
                  value={counterparty}
                  onChange={(e) => setCounterparty(e.target.value)}
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label htmlFor="ent-amt">Valor (R$)</Label>
                <Input
                  id="ent-amt"
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={amountBrl}
                  onChange={(e) => setAmountBrl(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ent-comp">Competência</Label>
                <Input
                  id="ent-comp"
                  type="date"
                  value={competenceDate}
                  onChange={(e) => setCompetenceDate(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ent-due">Vencimento</Label>
                <Input
                  id="ent-due"
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label htmlFor="ent-status">Situação</Label>
                <select
                  id="ent-status"
                  value={status}
                  onChange={(e) =>
                    setStatus(e.target.value as FinancialEntryStatus)
                  }
                  className="border-input bg-background text-foreground h-8 w-full rounded-lg border px-2 text-xs"
                >
                  <option value="pending">Pendente</option>
                  <option value="paid">Pago</option>
                </select>
              </div>
              {status === 'paid' && (
                <div className="space-y-1">
                  <Label htmlFor="ent-paid">Data Pagamento</Label>
                  <Input
                    id="ent-paid"
                    type="date"
                    value={paidDate}
                    onChange={(e) => setPaidDate(e.target.value)}
                  />
                </div>
              )}
              <div className="space-y-1">
                <Label htmlFor="ent-rec">Recorrência</Label>
                <select
                  id="ent-rec"
                  value={recurrence}
                  onChange={(e) =>
                    setRecurrence(e.target.value as FinancialRecurrence)
                  }
                  className="border-input bg-background text-foreground h-8 w-full rounded-lg border px-2 text-xs"
                >
                  <option value="none">Único</option>
                  <option value="weekly">Semanal</option>
                  <option value="monthly">Mensal</option>
                </select>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setModalOpen(false)}
            >
              Cancelar
            </Button>
            <Button type="button" onClick={handleSave} disabled={saving}>
              {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
              Salvar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
