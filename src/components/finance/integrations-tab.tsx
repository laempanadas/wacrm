'use client';

import { useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import {
  Plug,
  Lock,
  Upload,
  FileSpreadsheet,
  Download,
  Loader2,
  CheckCircle2,
  Clock,
  PlusCircle,
  RefreshCw,
  AlertTriangle,
  ShieldCheck,
  FileCheck2,
  ExternalLink,
  KeyRound,
  Star,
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
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toCents } from '@/lib/finance/money';
import type {
  ChannelCredentialStatusView,
  ExternalMarketplaceChannel,
  SalesChannel,
} from '@/lib/finance/types';
import type { IfoodSyncSummary } from '@/lib/integrations/channels/ifood-sync-service';
import { ReceitaIntegraPgdasCard } from './receita-integra-pgdas-card';

interface IntegrationsTabProps {
  integrations: ChannelCredentialStatusView[];
  onRefresh: () => void;
}

const MARKETPLACE_CARDS: Array<{
  channel: ExternalMarketplaceChannel;
  title: string;
  stageLabel: string;
  description: string;
  endpoints: string[];
}> = [
  {
    channel: 'IFOOD',
    title: 'iFood Merchant — Financial API v3.0 + Order v1.0',
    stageLabel: 'Etapa 2 Ativa (OAuth2 + Sync v3.0)',
    description:
      'Sincronização paginada com fatiamento automático em janelas de até 33 dias, conciliação on-demand e cálculo de CMV por externalCode.',
    endpoints: [
      '/oauth/token',
      '/sales',
      '/financial-events',
      '/settlements',
      '/anticipations',
      '/reconciliation/on-demand',
      '/order/v1.0/orders/{id}',
    ],
  },
  {
    channel: 'KEETA',
    title: 'Keeta Delivery',
    stageLabel: 'Etapa 3 (Conector Plugável)',
    description:
      'Suportado nativamente no DRE comparativo, simulador de margem por canal, fechamento manual e importador CSV abaixo.',
    endpoints: ['ChannelFinancialConnector'],
  },
  {
    channel: '99FOOD',
    title: '99Food',
    stageLabel: 'Etapa 3 (Conector Plugável)',
    description:
      'Suportado nativamente no DRE comparativo, simulador de margem por canal, fechamento manual e importador CSV abaixo.',
    endpoints: ['ChannelFinancialConnector'],
  },
];

export function IntegrationsTab({
  integrations,
  onRefresh,
}: IntegrationsTabProps) {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const firstOfMonth = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1))
    .toISOString()
    .slice(0, 10);
  const currentYearMonth = today.slice(0, 7);

  // Modal de Credenciais Seguras (AES-256-GCM)
  const [credChannel, setCredChannel] =
    useState<ExternalMarketplaceChannel | null>(null);
  const [merchantId, setMerchantId] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [savingCreds, setSavingCreds] = useState(false);

  // Controles ao vivo da Etapa 2 — iFood Financial v3.0 + Order v1.0
  const [testingIfood, setTestingIfood] = useState(false);
  const [userCodeModalOpen, setUserCodeModalOpen] = useState(false);
  const [generatingUserCode, setGeneratingUserCode] = useState(false);
  const [exchangingAuthCode, setExchangingAuthCode] = useState(false);
  const [ifoodUserCode, setIfoodUserCode] = useState('');
  const [ifoodVerificationUrl, setIfoodVerificationUrl] = useState('');
  const [ifoodEncryptedVerifier, setIfoodEncryptedVerifier] = useState('');
  const [ifoodAuthCodeInput, setIfoodAuthCodeInput] = useState('');
  const [syncBeginDate, setSyncBeginDate] = useState(firstOfMonth);
  const [syncEndDate, setSyncEndDate] = useState(today);
  const [enrichCmv, setEnrichCmv] = useState(true);
  const [homologationMode, setHomologationMode] = useState(false);
  const [syncingIfood, setSyncingIfood] = useState(false);
  const [lastSyncSummary, setLastSyncSummary] =
    useState<IfoodSyncSummary | null>(null);

  // Conciliação On-Demand iFood v3.0
  const [reconMonth, setReconMonth] = useState(currentYearMonth);
  const [reconRequestId, setReconRequestId] = useState('');
  const [reconStatus, setReconStatus] = useState<string | null>(null);
  const [reconDownloadUrl, setReconDownloadUrl] = useState<string | null>(null);
  const [loadingRecon, setLoadingRecon] = useState(false);

  // Formulário de Fechamento Manual de Canal
  const [manChannel, setManChannel] = useState<SalesChannel>('KEETA');
  const [manDate, setManDate] = useState(today);
  const [manSettleDate, setManSettleDate] = useState(today);
  const [manRef, setManRef] = useState('');
  const [manGrossBrl, setManGrossBrl] = useState('');
  const [manCancelBrl, setManCancelBrl] = useState('0');
  const [manCommBrl, setManCommBrl] = useState('0');
  const [manPayFeeBrl, setManPayFeeBrl] = useState('0');
  const [manAnticBrl, setManAnticBrl] = useState('0');
  const [manCmvBrl, setManCmvBrl] = useState('0');
  const [savingManual, setSavingManual] = useState(false);

  // Importador CSV
  const [csvChannel, setCsvChannel] = useState<SalesChannel>('KEETA');
  const [csvText, setCsvText] = useState('');
  const [importingCsv, setImportingCsv] = useState(false);

  const ifoodStatus = integrations.find((i) => i.channel === 'IFOOD');
  const hasIfoodOAuth = Boolean(
    ifoodStatus?.client_id && ifoodStatus?.has_client_secret
  );
  const isIfoodConfigured = Boolean(
    ifoodStatus?.merchant_id && hasIfoodOAuth
  );

  const openCredentialsDialog = (ch: ExternalMarketplaceChannel) => {
    const existing = integrations.find((i) => i.channel === ch);
    setCredChannel(ch);
    setMerchantId(existing?.merchant_id ?? '');
    setClientId(existing?.client_id ?? '');
    setClientSecret('');
  };

  const handleSaveCredentials = async () => {
    if (!credChannel) return;
    setSavingCreds(true);
    try {
      const res = await fetch('/api/finance/integrations', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: credChannel,
          merchant_id: merchantId.trim(),
          client_id: clientId.trim(),
          client_secret: clientSecret.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao salvar credenciais.');
        return;
      }
      toast.success(
        `Credenciais de ${credChannel} criptografadas (AES-256-GCM) e salvas!`
      );
      setCredChannel(null);
      onRefresh();
    } catch {
      toast.error('Erro de conexão ao salvar credenciais.');
    } finally {
      setSavingCreds(false);
    }
  };

  const handleGenerateIfoodUserCode = async () => {
    setGeneratingUserCode(true);
    try {
      const res = await fetch('/api/finance/integrations/ifood/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'request_user_code' }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(
          json.error || 'Não foi possível gerar código de vínculo no iFood.'
        );
        return;
      }
      setIfoodUserCode(json.userCode || '');
      setIfoodVerificationUrl(
        json.verificationUrlComplete || json.verificationUrl || ''
      );
      setIfoodEncryptedVerifier(json.encryptedVerifier || '');
      setIfoodAuthCodeInput('');
      setUserCodeModalOpen(true);
      toast.success('Código gerado! Autorize no Portal do Parceiro iFood.');
    } catch {
      toast.error('Erro de rede ao gerar código de loja iFood.');
    } finally {
      setGeneratingUserCode(false);
    }
  };

  const handleConfirmIfoodAuthCode = async () => {
    if (!ifoodAuthCodeInput.trim() || !ifoodEncryptedVerifier) {
      toast.error(
        'Cole o código de autorização exibido pelo Portal do Parceiro iFood.'
      );
      return;
    }
    setExchangingAuthCode(true);
    try {
      const res = await fetch('/api/finance/integrations/ifood/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'exchange_code',
          authorization_code: ifoodAuthCodeInput.trim(),
          encrypted_verifier: ifoodEncryptedVerifier,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(
          json.error || 'Falha ao validar código de autorização no iFood.'
        );
        return;
      }
      if (json.discoveredMerchantName) {
        toast.success(
          `iFood vinculado! Loja descoberta automaticamente: ${json.discoveredMerchantName}`
        );
      } else {
        toast.success('Aplicativo iFood autorizado com sucesso!');
      }
      setUserCodeModalOpen(false);
      setIfoodAuthCodeInput('');
      onRefresh();
    } catch {
      toast.error('Erro ao confirmar código de autorização iFood.');
    } finally {
      setExchangingAuthCode(false);
    }
  };

  const handleTestIfoodOAuth = async () => {
    setTestingIfood(true);
    try {
      const res = await fetch(
        '/api/finance/integrations/ifood/test-connection',
        { method: 'POST' }
      );
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha na autenticação OAuth2 do iFood.');
        if (json.diagnosticCode === 'DISTRIBUTED_FLOW_REQUIRED') {
          setUserCodeModalOpen(true);
        }
        onRefresh();
        return;
      }
      const regionInfo = json.serverRegion ? ` [${json.serverRegion}]` : '';
      if (json.discoveredMerchantName) {
        toast.success(
          `iFood conectado${regionInfo}! Loja descoberta automaticamente: ${json.discoveredMerchantName}`
        );
      } else {
        toast.success(
          `Conexão OAuth2 com iFood Merchant API autenticada${regionInfo}!`
        );
      }
      onRefresh();
    } catch {
      toast.error('Erro ao testar conexão com iFood.');
    } finally {
      setTestingIfood(false);
    }
  };

  const handleSyncIfood = async () => {
    setSyncingIfood(true);
    try {
      const res = await fetch('/api/finance/integrations/ifood/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          begin_date: syncBeginDate,
          end_date: syncEndDate,
          enrich_cmv: enrichCmv,
          homologation_mode: homologationMode,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao sincronizar iFood Financial v3.0.');
        onRefresh();
        return;
      }
      const summary = json.summary as IfoodSyncSummary;
      setLastSyncSummary(summary);
      toast.success(
        `iFood sincronizado: ${summary.ledgerEventsUpserted} evento(s) e ${summary.settlementsUpserted} repasse(s) em ${summary.windowsProcessed} janela(s)!`
      );
      onRefresh();
    } catch {
      toast.error('Erro de rede ao sincronizar dados do iFood.');
    } finally {
      setSyncingIfood(false);
    }
  };

  const handleRequestReconciliation = async () => {
    setLoadingRecon(true);
    try {
      const res = await fetch(
        '/api/finance/integrations/ifood/reconciliation',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            competence_month: reconMonth,
            homologation_mode: homologationMode,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        toast.error(
          json.error || 'Falha ao solicitar conciliação on-demand no iFood.'
        );
        return;
      }
      const rec = json.reconciliation;
      setReconRequestId(rec.requestId || '');
      setReconStatus(rec.status || 'PROCESSING');
      setReconDownloadUrl(rec.downloadUrl || null);
      toast.success('Solicitação de conciliação enviada ao iFood!');
    } catch {
      toast.error('Erro ao solicitar conciliação on-demand.');
    } finally {
      setLoadingRecon(false);
    }
  };

  const handleCheckReconciliationStatus = async () => {
    if (!reconRequestId.trim()) return;
    setLoadingRecon(true);
    try {
      const res = await fetch(
        `/api/finance/integrations/ifood/reconciliation?requestId=${encodeURIComponent(reconRequestId.trim())}${homologationMode ? '&homologation=true' : ''}`
      );
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao consultar status da conciliação.');
        return;
      }
      const rec = json.reconciliation;
      setReconStatus(rec.status || null);
      setReconDownloadUrl(rec.downloadUrl || null);
      if (rec.downloadUrl) {
        toast.success('Arquivo de conciliação disponível para download!');
      } else {
        toast.info(`Status atual no iFood: ${rec.status}`);
      }
    } catch {
      toast.error('Erro ao consultar conciliação.');
    } finally {
      setLoadingRecon(false);
    }
  };

  const handleManualClosing = async () => {
    const grossCents = toCents(Number(manGrossBrl.replace(',', '.')) || 0);
    if (grossCents <= 0) {
      toast.error('Informe o faturamento bruto maior que zero.');
      return;
    }

    setSavingManual(true);
    try {
      const res = await fetch('/api/finance/ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'manual_closing',
          channel: manChannel,
          competence_date: manDate,
          expected_settlement_date: manSettleDate,
          reference_label: manRef.trim() || undefined,
          gross_sales_cents: grossCents,
          cancellations_cents: toCents(
            Number(manCancelBrl.replace(',', '.')) || 0
          ),
          commission_cents: toCents(Number(manCommBrl.replace(',', '.')) || 0),
          payment_fee_cents: toCents(
            Number(manPayFeeBrl.replace(',', '.')) || 0
          ),
          anticipation_fee_cents: toCents(
            Number(manAnticBrl.replace(',', '.')) || 0
          ),
          cmv_cents: toCents(Number(manCmvBrl.replace(',', '.')) || 0),
          create_settlement: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Erro ao lançar fechamento manual.');
        return;
      }
      toast.success(
        `Fechamento lançado (${json.createdEventsCount} eventos no Ledger + Repasse agendado)!`
      );
      setManGrossBrl('');
      setManRef('');
      onRefresh();
    } catch {
      toast.error('Erro de conexão ao lançar fechamento.');
    } finally {
      setSavingManual(false);
    }
  };

  const handleDownloadCsvTemplate = () => {
    const sample = [
      'data_competencia;canal;pedido_id;tipo_evento;valor;sku_externo;quantidade;data_repasse;descricao',
      `${today};KEETA;KT-1001;SALE;62.90;combo_coca;1;${today};Venda Combo Coca Keeta`,
      `${today};KEETA;KT-1001;COMMISSION;6.29;;;${today};Comissao Keeta 10%`,
      `${today};99FOOD;99-2040;SALE;52.90;combo_quatro;1;${today};Venda Combo 4 99Food`,
    ].join('\n');
    const blob = new Blob([`\uFEFF${sample}`], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'modelo-importacao-canais-dre.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCsvFileSelect = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
  };

  const handleImportCsv = async () => {
    if (!csvText.trim()) {
      toast.error('Selecione ou cole o conteúdo CSV.');
      return;
    }
    setImportingCsv(true);
    try {
      const res = await fetch('/api/finance/ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'csv',
          channel: csvChannel,
          csv_text: csvText,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha na importação do CSV.');
        return;
      }
      toast.success(
        `${json.importedEventsCount} evento(s) importado(s) no Ledger com cálculo automático de CMV por SKU!`
      );
      setCsvText('');
      onRefresh();
    } catch {
      toast.error('Erro ao importar CSV.');
    } finally {
      setImportingCsv(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Atalho Integrado para Automação de Avaliações iFood (App Separado Review API v2.0) */}
      <div className="flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <Star className="size-4 fill-amber-400 text-amber-400" />
            Piloto Automático de Avaliações iFood (Review API v2.0 — App Separado)
          </p>
          <p className="text-muted-foreground text-xs">
            Responda avaliações de 1★ a 5★ automaticamente com IA sem interferir
            nas credenciais do aplicativo Financeiro em homologação.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={<Link href="/avaliacoes" />}
        >
          Abrir Painel de Avaliações
          <ExternalLink className="ml-1.5 size-3.5" />
        </Button>
      </div>

      {/* Cards de Conectores: iFood, Keeta e 99Food */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {MARKETPLACE_CARDS.map((card) => {
          const st = integrations.find((i) => i.channel === card.channel);
          const isConnected = st?.status === 'connected';
          const hasSavedOAuth = Boolean(
            st?.client_id && st?.has_client_secret
          );
          const isConfigured =
            isConnected ||
            hasSavedOAuth ||
            st?.status === 'configured_pending_activation';
          const hasError = st?.status === 'error';

          return (
            <Card key={card.channel} className="flex flex-col justify-between">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <Badge
                    variant={
                      isConnected
                        ? 'secondary'
                        : hasError
                          ? 'destructive'
                          : 'outline'
                    }
                  >
                    {isConnected ? (
                      <span className="inline-flex items-center gap-1">
                        <CheckCircle2 className="size-3 text-emerald-500" />
                        Conectado (OAuth2)
                      </span>
                    ) : hasError ? (
                      <span className="inline-flex items-center gap-1">
                        <AlertTriangle className="size-3" />
                        Erro de Conexão
                      </span>
                    ) : isConfigured ? (
                      <span className="inline-flex items-center gap-1">
                        <ShieldCheck className="size-3 text-blue-500" />
                        Credenciais Salvas
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3" />
                        {card.stageLabel}
                      </span>
                    )}
                  </Badge>
                  <Plug className="text-primary size-4" />
                </div>
                <CardTitle className="mt-2 text-base">{card.title}</CardTitle>
                <CardDescription className="text-xs">
                  {card.description}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-1">
                  {card.endpoints.map((ep) => (
                    <span
                      key={ep}
                      className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 font-mono text-[10px]"
                    >
                      {ep}
                    </span>
                  ))}
                </div>
                {st?.last_sync_at && (
                  <p className="text-muted-foreground text-[11px]">
                    Última sync:{' '}
                    {new Date(st.last_sync_at).toLocaleString('pt-BR')}
                  </p>
                )}
                {st?.last_error && (
                  <p className="text-destructive text-[11px] font-medium">
                    {st.last_error}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() => openCredentialsDialog(card.channel)}
                  >
                    <Lock className="mr-1.5 size-3.5" />
                    {isConfigured ? 'Credenciais' : 'Configurar'}
                  </Button>
                  {card.channel === 'IFOOD' && hasSavedOAuth && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={handleTestIfoodOAuth}
                        disabled={testingIfood}
                      >
                        {testingIfood ? (
                          <Loader2 className="mr-1 size-3.5 animate-spin" />
                        ) : (
                          <ShieldCheck className="mr-1 size-3.5" />
                        )}
                        Testar OAuth2
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        title="Usar apenas se o aplicativo iFood for Distribuído (autorização por código de loja)"
                        onClick={() => setUserCodeModalOpen(true)}
                      >
                        <KeyRound className="mr-1 size-3.5" />
                        Código Loja
                      </Button>
                    </>
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Painel de Sincronização Ao Vivo — Etapa 2 iFood Financial v3.0 + Order v1.0 */}
      <Card className="border-primary/30">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <RefreshCw className="text-primary size-4" />
            Sincronização Automática iFood Financial v3.0 + Order API v1.0 (CMV)
          </CardTitle>
          <CardDescription>
            Períodos longos são fatiados automaticamente nas janelas oficiais de
            cada endpoint iFood (até 33 dias p/ eventos, 7 dias p/ vendas e 30
            dias p/ repasses). Eventos e repasses são gravados de forma
            idempotente por <code>external_event_id</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-end">
            <div className="space-y-1 lg:col-span-3">
              <Label className="text-xs">Data Inicial</Label>
              <Input
                type="date"
                value={syncBeginDate}
                onChange={(e) => setSyncBeginDate(e.target.value)}
              />
            </div>
            <div className="space-y-1 lg:col-span-3">
              <Label className="text-xs">Data Final</Label>
              <Input
                type="date"
                value={syncEndDate}
                onChange={(e) => setSyncEndDate(e.target.value)}
              />
            </div>
            <div className="space-y-2 pb-0.5 lg:col-span-3">
              <div className="flex items-center gap-2.5">
                <Switch checked={enrichCmv} onCheckedChange={setEnrichCmv} />
                <span className="text-xs">
                  Enriquecer itens/SKUs p/ CMV (Order v1.0)
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <Switch
                  checked={homologationMode}
                  onCheckedChange={setHomologationMode}
                />
                <span
                  className="text-xs"
                  title="Envia o cabeçalho oficial x-request-homologation: true exigido nos testes com o Aplicativo de Teste (C) antes de abrir o ticket de homologação"
                >
                  Modo Homologação (<code>x-request-homologation</code>)
                </span>
              </div>
            </div>
            <div className="lg:col-span-3">
              <Button
                type="button"
                className="w-full"
                disabled={!isIfoodConfigured || syncingIfood}
                onClick={handleSyncIfood}
              >
                {syncingIfood ? (
                  <Loader2 className="mr-2 size-4 animate-spin" />
                ) : (
                  <RefreshCw className="mr-2 size-4" />
                )}
                Sincronizar iFood Agora
              </Button>
            </div>
          </div>

          {!isIfoodConfigured && (
            <p className="text-muted-foreground text-xs">
              Configure <strong>Merchant ID</strong>, <strong>Client ID</strong>{' '}
              e <strong>Client Secret</strong> no card do iFood acima para
              habilitar a sincronização direta.
            </p>
          )}

          {lastSyncSummary && (
            <div className="bg-muted/30 border-border space-y-2 rounded-xl border p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">
                  Resultado da Sincronização ({lastSyncSummary.beginDate} a{' '}
                  {lastSyncSummary.endDate})
                </span>
                <Badge variant="secondary">
                  {lastSyncSummary.windowsProcessed} janela(s) &le; 33d
                </Badge>
              </div>
              <div className="text-muted-foreground grid grid-cols-2 gap-2 sm:grid-cols-4">
                <span>
                  Eventos Ledger:{' '}
                  <strong className="text-foreground">
                    {lastSyncSummary.ledgerEventsUpserted}
                  </strong>
                </span>
                <span>
                  Repasses:{' '}
                  <strong className="text-foreground">
                    {lastSyncSummary.settlementsUpserted}
                  </strong>
                </span>
                <span>
                  Antecipações:{' '}
                  <strong className="text-foreground">
                    {lastSyncSummary.anticipationsFound}
                  </strong>
                </span>
                <span>
                  Pedidos c/ CMV:{' '}
                  <strong className="text-foreground">
                    {lastSyncSummary.ordersCmvEnriched}
                  </strong>
                </span>
              </div>
              {lastSyncSummary.unmatchedSkus.length > 0 && (
                <p className="text-amber-500">
                  SKUs do iFood ainda não mapeados nas fichas técnicas:{' '}
                  <span className="font-mono">
                    {lastSyncSummary.unmatchedSkus.join(', ')}
                  </span>
                </p>
              )}
            </div>
          )}

          {/* Conciliação On-Demand (/reconciliation/on-demand) */}
          <div className="border-border flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex flex-wrap items-end gap-2.5">
              <div className="space-y-1">
                <Label className="flex items-center gap-1 text-xs">
                  <FileCheck2 className="text-primary size-3.5" />
                  Conciliação On-Demand iFood (Competência YYYY-MM)
                </Label>
                <Input
                  type="month"
                  value={reconMonth}
                  onChange={(e) => setReconMonth(e.target.value)}
                  className="w-44"
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!isIfoodConfigured || loadingRecon}
                onClick={handleRequestReconciliation}
              >
                Solicitar Arquivo
              </Button>
              {reconRequestId && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loadingRecon}
                  onClick={handleCheckReconciliationStatus}
                >
                  Consultar Status ({reconStatus ?? '...'})
                </Button>
              )}
            </div>

            {reconDownloadUrl && (
              <a
                href={reconDownloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="bg-primary text-primary-foreground inline-flex h-8 items-center rounded-lg px-3 text-xs font-medium"
              >
                <Download className="mr-1.5 size-3.5" />
                Baixar Conciliação iFood
              </a>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Receita Federal — Simples Nacional / PGDAS-D 2027 (Receita Integra OAuth 2.0 sem .pfx) */}
      <ReceitaIntegraPgdasCard />

      {/* Fechamento Manual & Importação CSV (Keeta, 99Food, iFood) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <PlusCircle className="text-primary size-4" />
              Lançar Fechamento Manual de Canal (Keeta / 99Food / iFood)
            </CardTitle>
            <CardDescription>
              Registre o fechamento diário/semanal de qualquer aplicativo para
              compor o DRE Multi-Canal e agendar o repasse bancário.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Canal</Label>
                <select
                  aria-label="Canal do fechamento"
                  value={manChannel}
                  onChange={(e) => setManChannel(e.target.value as SalesChannel)}
                  className="border-input bg-background text-foreground h-8 w-full rounded-lg border px-2 text-xs"
                >
                  <option value="KEETA">Keeta</option>
                  <option value="99FOOD">99Food</option>
                  <option value="IFOOD">iFood</option>
                  <option value="CARDAPIO_PROPRIO">Cardápio Próprio</option>
                  <option value="WHATSAPP">WhatsApp</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Competência</Label>
                <Input
                  type="date"
                  value={manDate}
                  onChange={(e) => setManDate(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Data Repasse</Label>
                <Input
                  type="date"
                  value={manSettleDate}
                  onChange={(e) => setManSettleDate(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Faturamento Bruto (R$)</Label>
                <Input
                  type="number"
                  step="0.01"
                  placeholder="Ex: 3450.00"
                  value={manGrossBrl}
                  onChange={(e) => setManGrossBrl(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Referência / Período</Label>
                <Input
                  placeholder="Ex: Semana 3 Dez"
                  value={manRef}
                  onChange={(e) => setManRef(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Cancelamentos (R$)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={manCancelBrl}
                  onChange={(e) => setManCancelBrl(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Comissão App (R$)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={manCommBrl}
                  onChange={(e) => setManCommBrl(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Taxa Pagamento (R$)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={manPayFeeBrl}
                  onChange={(e) => setManPayFeeBrl(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Taxa Antecipação (R$)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={manAnticBrl}
                  onChange={(e) => setManAnticBrl(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">CMV Estimado do Lote (R$)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={manCmvBrl}
                  onChange={(e) => setManCmvBrl(e.target.value)}
                />
              </div>
            </div>

            <Button
              type="button"
              className="w-full"
              onClick={handleManualClosing}
              disabled={savingManual}
            >
              {savingManual && (
                <Loader2 className="mr-2 size-4 animate-spin" />
              )}
              Registrar Fechamento no DRE & Repasses
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-start justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <FileSpreadsheet className="text-primary size-4" />
                  Importar CSV Multi-Canal (Keeta / 99Food / iFood)
                </CardTitle>
                <CardDescription>
                  Importe linhas de vendas, comissões e taxas. Informando o{' '}
                  <code>sku_externo</code>, o CMV é calculado automaticamente
                  pela ficha técnica.
                </CardDescription>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleDownloadCsvTemplate}
              >
                <Download className="mr-1 size-3.5" />
                Modelo CSV
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Canal Padrão</Label>
                <select
                  aria-label="Canal padrão CSV"
                  value={csvChannel}
                  onChange={(e) => setCsvChannel(e.target.value as SalesChannel)}
                  className="border-input bg-background text-foreground h-8 w-full rounded-lg border px-2 text-xs"
                >
                  <option value="KEETA">Keeta</option>
                  <option value="99FOOD">99Food</option>
                  <option value="IFOOD">iFood</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Carregar Arquivo .CSV</Label>
                <Input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleCsvFileSelect}
                  className="text-xs"
                />
              </div>
            </div>

            <Textarea
              rows={5}
              placeholder="data_competencia;canal;pedido_id;tipo_evento;valor;sku_externo;quantidade;data_repasse;descricao"
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              className="font-mono text-xs"
            />

            <Button
              type="button"
              variant="secondary"
              className="w-full"
              onClick={handleImportCsv}
              disabled={importingCsv}
            >
              {importingCsv ? (
                <Loader2 className="mr-2 size-4 animate-spin" />
              ) : (
                <Upload className="mr-2 size-4" />
              )}
              Processar e Importar CSV no Ledger
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Modal de Credenciais Encriptadas por Loja */}
      <Dialog
        open={Boolean(credChannel)}
        onOpenChange={(open) => !open && setCredChannel(null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Credenciais Seguras — {credChannel}</DialogTitle>
            <DialogDescription>
              O <code>clientSecret</code> é criptografado no servidor com{' '}
              <strong>AES-256-GCM</strong> antes de ser salvo e nunca é
              reexibido em texto puro.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <Label htmlFor="cred-merchant">
                Merchant ID (UUID da Loja — opcional, descoberto automaticamente no iFood)
              </Label>
              <Input
                id="cred-merchant"
                placeholder="Deixe em branco p/ descobrir automático no Testar OAuth2"
                value={merchantId}
                onChange={(e) => setMerchantId(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cred-client">Client ID</Label>
              <Input
                id="cred-client"
                placeholder="Client ID do Portal Developer"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cred-secret">Client Secret</Label>
              <Input
                id="cred-secret"
                type="password"
                placeholder="Deixe em branco para manter o segredo atual"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCredChannel(null)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              onClick={handleSaveCredentials}
              disabled={savingCreds}
            >
              {savingCreds && (
                <Loader2 className="mr-2 size-4 animate-spin" />
              )}
              Salvar Criptografado
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Fluxo Distribuído iFood (userCode + authorizationCode) */}
      <Dialog open={userCodeModalOpen} onOpenChange={setUserCodeModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Autorizar Loja via Código iFood (userCode)</DialogTitle>
            <DialogDescription>
              Use este assistente apenas quando o aplicativo no iFood Developer
              for do tipo <strong>Distribuído</strong> (que exige vínculo por
              código no Portal do Parceiro). Aplicativos{' '}
              <strong>Centralizados</strong> conectam direto em{' '}
              <em>Testar OAuth2</em>.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1 text-xs">
            <div className="bg-muted/40 border-border space-y-2 rounded-lg border p-3">
              <p className="font-medium">
                1. Gere o código de vínculo para o Portal do Parceiro iFood:
              </p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="w-full"
                onClick={handleGenerateIfoodUserCode}
                disabled={generatingUserCode}
              >
                {generatingUserCode ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : (
                  <KeyRound className="mr-1.5 size-3.5" />
                )}
                Gerar Código de Vínculo (userCode)
              </Button>

              {ifoodUserCode && (
                <div className="bg-background border-border mt-2 space-y-2 rounded-md border p-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Seu código:</span>
                    <span className="font-mono text-sm font-bold tracking-wider">
                      {ifoodUserCode}
                    </span>
                  </div>
                  {ifoodVerificationUrl && (
                    <a
                      href={ifoodVerificationUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary inline-flex items-center gap-1 font-medium underline"
                    >
                      Abrir Portal do Parceiro iFood para autorizar
                      <ExternalLink className="size-3" />
                    </a>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ifood-auth-code" className="text-xs">
                2. Cole o Código de Autorização exibido pelo Portal do Parceiro:
              </Label>
              <Input
                id="ifood-auth-code"
                placeholder="Ex: XXXX-XXXX"
                value={ifoodAuthCodeInput}
                onChange={(e) => setIfoodAuthCodeInput(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setUserCodeModalOpen(false)}
            >
              Fechar
            </Button>
            <Button
              type="button"
              onClick={handleConfirmIfoodAuthCode}
              disabled={exchangingAuthCode || !ifoodEncryptedVerifier}
            >
              {exchangingAuthCode && (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              )}
              Confirmar Autorização
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
