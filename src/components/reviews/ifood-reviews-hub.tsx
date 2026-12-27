'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Star,
  Bot,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Database,
  ExternalLink,
  KeyRound,
  Lock,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Sparkles,
  Send,
  Loader2,
  Eye,
  EyeOff,
  ChefHat,
  Search,
} from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { canAccessFinance } from '@/lib/auth/roles';
import {
  IFOOD_DEVELOPER_REVIEW_DOCS_URL,
  IFOOD_OFFICIAL_REVIEW_POLICY_URL,
  IFOOD_REVIEW_MAX_ANSWER_LENGTH,
  IFOOD_REVIEW_MIN_ANSWER_LENGTH,
} from '@/lib/integrations/channels/ifood-review-connector';
import {
  KITCHEN_TAG_LABELS,
  type KitchenAttentionTag,
} from '@/lib/integrations/channels/ifood-review-responder';
import type {
  IfoodReviewRowView,
  IfoodReviewSettingsView,
  IfoodReviewSyncSummary,
  KitchenReviewsDigest,
  ReviewAutomationMode,
} from '@/lib/integrations/channels/ifood-review-service';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

type ReviewListFilter = 'all' | 'attention' | 'replied' | 'pending';

const AUTOMATION_MODE_OPTIONS: Array<{
  mode: ReviewAutomationMode;
  title: string;
  badge: string;
  description: string;
}> = [
  {
    mode: 'full_autopilot',
    title: 'Piloto Automático Total (1★ a 5★)',
    badge: 'Recomendado — Zero Esforço',
    description:
      'A IA responde sozinha todas as avaliações de 1★ a 5★ com calor humano, retratação educada nas críticas e respeito às regras do iFood.',
  },
  {
    mode: 'grace_period_autopilot',
    title: 'Carência Inteligente + Auto-Envio',
    badge: 'Rede de Segurança',
    description:
      'Responde 4★ e 5★ positivas na hora; em 1★–3★ aguarda 12h caso queira editar e, se você estiver na correria, publica sozinho antes do prazo.',
  },
  {
    mode: 'manual_negative',
    title: 'Automático 4★–5★ + Aprovação 1★–3★',
    badge: 'Semi-Automático',
    description:
      'Responde 4★ e 5★ positivas na hora e segura avaliações 1★–3★ com rascunho pronto aguardando seu clique manual.',
  },
];

function renderStars(score: number) {
  const rounded = Math.round(score);
  return (
    <span className="inline-flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((idx) => (
        <Star
          key={idx}
          className={`size-3.5 ${
            idx <= rounded
              ? 'fill-amber-400 text-amber-400'
              : 'text-muted-foreground/30'
          }`}
        />
      ))}
    </span>
  );
}

function formatDeadlineRemaining(deadlineIso: string): {
  label: string;
  expired: boolean;
} {
  const diffMs = Date.parse(deadlineIso) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) {
    return { label: 'Prazo de 6 dias encerrado', expired: true };
  }
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    return { label: `${days}d restantes p/ responder`, expired: false };
  }
  return { label: `${Math.max(1, hours)}h restantes p/ responder`, expired: false };
}

export function IfoodReviewsHub() {
  const { profileLoading, accountRole } = useAuth();
  const hasAccess = Boolean(accountRole && canAccessFinance(accountRole));

  const [loading, setLoading] = useState(true);
  const [migrationPending, setMigrationPending] = useState(false);
  const [settings, setSettings] = useState<IfoodReviewSettingsView | null>(
    null
  );
  const [reviews, setReviews] = useState<IfoodReviewRowView[]>([]);
  const [digest, setDigest] = useState<KitchenReviewsDigest | null>(null);
  const [policyUrl, setPolicyUrl] = useState(IFOOD_OFFICIAL_REVIEW_POLICY_URL);
  const [filter, setFilter] = useState<ReviewListFilter>('all');

  // Estado de sincronização e salvamento de configurações
  const [syncing, setSyncing] = useState(false);
  const [savingMode, setSavingMode] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [lastSyncSummary, setLastSyncSummary] =
    useState<IfoodReviewSyncSummary | null>(null);

  // Modal de Credenciais do App Separado iFood Review v2.0
  const [credModalOpen, setCredModalOpen] = useState(false);
  const [merchantIdInput, setMerchantIdInput] = useState('');
  const [clientIdInput, setClientIdInput] = useState('');
  const [clientSecretInput, setClientSecretInput] = useState('');
  const [savingCreds, setSavingCreds] = useState(false);

  // Modal de Fluxo Distribuído (userCode) caso o novo App seja Distribuído
  const [userCodeModalOpen, setUserCodeModalOpen] = useState(false);
  const [generatingCode, setGeneratingCode] = useState(false);
  const [exchangingCode, setExchangingCode] = useState(false);
  const [ifoodUserCode, setIfoodUserCode] = useState('');
  const [ifoodVerifyUrl, setIfoodVerifyUrl] = useState('');
  const [encryptedVerifier, setEncryptedVerifier] = useState('');
  const [authCodeInput, setAuthCodeInput] = useState('');

  // Rascunhos editáveis por external_review_id
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);

  // Validador rápido de GET /reviews/{reviewId} para homologação iFood v2.0
  const [lookupReviewId, setLookupReviewId] = useState('');
  const [lookingUpReview, setLookingUpReview] = useState(false);
  const [lookupResultText, setLookupResultText] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!hasAccess) return;
    setLoading(true);
    try {
      const res = await fetch('/api/reviews/ifood');
      if (!res.ok) return;
      const json = await res.json();
      setSettings(json.settings ?? null);
      const loadedReviews = (json.reviews ?? []) as IfoodReviewRowView[];
      setReviews(loadedReviews);
      setDigest(json.digest ?? null);
      if (typeof json.policyUrl === 'string' && json.policyUrl) {
        setPolicyUrl(json.policyUrl);
      }
      if (typeof json.migrationPending === 'boolean') {
        setMigrationPending(json.migrationPending);
      }
      setDraftEdits((prev) => {
        const next = { ...prev };
        for (const r of loadedReviews) {
          if (next[r.external_review_id] === undefined) {
            next[r.external_review_id] = r.ai_draft_reply ?? '';
          }
        }
        return next;
      });
    } catch (err) {
      console.error('[reviews] falha ao carregar avaliações iFood:', err);
    } finally {
      setLoading(false);
    }
  }, [hasAccess]);

  useEffect(() => {
    if (!profileLoading && hasAccess) {
      void loadData();
    }
  }, [profileLoading, hasAccess, loadData]);

  const handleUpdateSetting = async (patch: Record<string, unknown>) => {
    setSavingMode(true);
    try {
      const res = await fetch('/api/reviews/ifood', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Não foi possível salvar configuração.');
        return;
      }
      setSettings(json.settings);
      toast.success('Configuração do Piloto Automático atualizada!');
    } catch {
      toast.error('Erro de conexão ao salvar configuração.');
    } finally {
      setSavingMode(false);
    }
  };

  const openCredsModal = () => {
    setMerchantIdInput(settings?.merchant_id ?? '');
    setClientIdInput(
      settings?.credential_source === 'dedicated_review_app'
        ? (settings?.client_id ?? '')
        : ''
    );
    setClientSecretInput('');
    setCredModalOpen(true);
  };

  const handleSaveDedicatedCreds = async () => {
    setSavingCreds(true);
    try {
      const res = await fetch('/api/reviews/ifood', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchant_id: merchantIdInput.trim(),
          client_id: clientIdInput.trim(),
          client_secret: clientSecretInput.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao salvar credenciais do App Review.');
        return;
      }
      setSettings(json.settings);
      setCredModalOpen(false);
      toast.success(
        'Credenciais do App separado de Avaliações salvas com AES-256-GCM (sem alterar o App Financeiro)!'
      );
    } catch {
      toast.error('Erro de rede ao salvar credenciais.');
    } finally {
      setSavingCreds(false);
    }
  };

  const handleTestConnection = async () => {
    setTestingConn(true);
    try {
      const res = await fetch('/api/reviews/ifood/test-connection', {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao testar conexão com Review API v2.0.');
        if (json.diagnosticCode === 'DISTRIBUTED_FLOW_REQUIRED') {
          setUserCodeModalOpen(true);
        }
        void loadData();
        return;
      }
      const scoreMsg =
        json.summary?.score !== undefined
          ? ` | Nota oficial loja: ${Number(json.summary.score).toFixed(2)}★`
          : '';
      toast.success(
        `App iFood Review v2.0 autenticado [${json.serverRegion ?? 'local'}]${scoreMsg}!`
      );
      void loadData();
    } catch {
      toast.error('Erro ao testar conexão com iFood.');
    } finally {
      setTestingConn(false);
    }
  };

  const handleRequestUserCode = async () => {
    setGeneratingCode(true);
    try {
      const res = await fetch('/api/reviews/ifood/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'request_user_code' }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao gerar userCode no iFood.');
        return;
      }
      setIfoodUserCode(json.userCode || '');
      setIfoodVerifyUrl(
        json.verificationUrlComplete || json.verificationUrl || ''
      );
      setEncryptedVerifier(json.encryptedVerifier || '');
      setAuthCodeInput('');
      setUserCodeModalOpen(true);
    } catch {
      toast.error('Erro ao solicitar código de vínculo iFood.');
    } finally {
      setGeneratingCode(false);
    }
  };

  const handleConfirmAuthCode = async () => {
    if (!authCodeInput.trim() || !encryptedVerifier) {
      toast.error('Informe o código exibido no Portal do Parceiro iFood.');
      return;
    }
    setExchangingCode(true);
    try {
      const res = await fetch('/api/reviews/ifood/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'exchange_code',
          authorization_code: authCodeInput.trim(),
          encrypted_verifier: encryptedVerifier,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao concluir autorização.');
        return;
      }
      toast.success('Aplicativo de Avaliações vinculado com sucesso!');
      setUserCodeModalOpen(false);
      void loadData();
    } catch {
      toast.error('Erro de conexão ao confirmar código.');
    } finally {
      setExchangingCode(false);
    }
  };

  const handleSyncAndAutoReply = async () => {
    setSyncing(true);
    try {
      const res = await fetch('/api/reviews/ifood/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          homologation_mode: settings?.homologation_mode ?? false,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao sincronizar avaliações iFood.');
        void loadData();
        return;
      }
      const sum = json.summary as IfoodReviewSyncSummary;
      setLastSyncSummary(sum);
      toast.success(
        `Sincronizado! ${sum.fetchedCount} avaliação(ões) lidas e ${sum.autoRepliedNow} respondida(s) automaticamente pela IA!`
      );
      void loadData();
    } catch {
      toast.error('Erro de rede ao sincronizar avaliações.');
    } finally {
      setSyncing(false);
    }
  };

  const handlePublishReply = async (externalReviewId: string) => {
    const text = (draftEdits[externalReviewId] ?? '').trim();
    if (
      text.length < IFOOD_REVIEW_MIN_ANSWER_LENGTH ||
      text.length > IFOOD_REVIEW_MAX_ANSWER_LENGTH
    ) {
      toast.error(
        `A resposta deve ter entre ${IFOOD_REVIEW_MIN_ANSWER_LENGTH} e ${IFOOD_REVIEW_MAX_ANSWER_LENGTH} caracteres (atual: ${text.length}).`
      );
      return;
    }
    setPublishingId(externalReviewId);
    try {
      const res = await fetch('/api/reviews/ifood/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'publish',
          external_review_id: externalReviewId,
          text,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Não foi possível publicar a resposta.');
        return;
      }
      toast.success('Resposta publicada com sucesso no iFood (201 Created)!');
      void loadData();
    } catch {
      toast.error('Erro de rede ao publicar resposta.');
    } finally {
      setPublishingId(null);
    }
  };

  const handleRegenerateDraft = async (externalReviewId: string) => {
    setRegeneratingId(externalReviewId);
    try {
      const res = await fetch('/api/reviews/ifood/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'regenerate',
          external_review_id: externalReviewId,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Falha ao regerar resposta com IA.');
        return;
      }
      setDraftEdits((prev) => ({
        ...prev,
        [externalReviewId]: json.draftText ?? '',
      }));
      toast.success('Novo rascunho gerado pela IA!');
    } catch {
      toast.error('Erro de rede ao regerar resposta.');
    } finally {
      setRegeneratingId(null);
    }
  };

  const handleLookupById = async () => {
    if (!lookupReviewId.trim()) return;
    setLookingUpReview(true);
    setLookupResultText(null);
    try {
      const res = await fetch(
        `/api/reviews/ifood/reply?reviewId=${encodeURIComponent(lookupReviewId.trim())}`
      );
      const json = await res.json();
      if (res.status === 404) {
        setLookupResultText(
          `HTTP 404 validado com sucesso: avaliação "${lookupReviewId.trim()}" não encontrada no iFood.`
        );
        return;
      }
      if (!res.ok) {
        setLookupResultText(
          `HTTP ${res.status}: ${json.error || 'Erro ao consultar avaliação.'}`
        );
        return;
      }
      setLookupResultText(
        `HTTP 200 OK — Nota: ${json.review?.score}★ | Visibilidade: ${json.review?.visibility} | Status: ${json.review?.status}`
      );
    } catch {
      setLookupResultText('Falha de rede ao consultar avaliação.');
    } finally {
      setLookingUpReview(false);
    }
  };

  const filteredReviews = useMemo(() => {
    return reviews.filter((r) => {
      if (filter === 'attention') {
        return (
          r.score <= 3 ||
          r.attention_tags.some((t) => t.startsWith('alerta_'))
        );
      }
      if (filter === 'replied') {
        return (
          r.reply_status === 'auto_replied' ||
          r.reply_status === 'manual_replied' ||
          r.reply_status === 'already_replied_ifood'
        );
      }
      if (filter === 'pending') {
        return (
          r.reply_status === 'pending' ||
          r.reply_status === 'needs_approval' ||
          r.reply_status === 'scheduled_auto' ||
          r.reply_status === 'failed'
        );
      }
      return true;
    });
  }, [reviews, filter]);

  if (profileLoading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="text-muted-foreground size-6 animate-spin" />
      </div>
    );
  }

  if (!hasAccess) {
    return (
      <Card className="mx-auto mt-10 max-w-lg">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldAlert className="text-destructive size-5" />
            Acesso Restrito à Administração
          </CardTitle>
          <CardDescription>
            A gestão automatizada de avaliações do iFood é exclusiva para Donos
            e Administradores da La Empanadas.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const isConnected = settings?.connection_status === 'connected';
  const hasCreds = Boolean(settings?.client_id && settings?.has_client_secret);

  return (
    <div className="space-y-6">
      {/* Banner caso a migration 055 ainda não tenha sido rodada no Supabase */}
      {migrationPending && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
          <Database className="mt-0.5 size-5 shrink-0 text-amber-400" />
          <div className="space-y-1">
            <p className="font-semibold text-amber-300">
              Banco de Dados Pendente (Migration 055)
            </p>
            <p className="text-muted-foreground text-xs">
              Execute o arquivo{' '}
              <code className="bg-muted rounded px-1 py-0.5">
                supabase/migrations/055_ifood_reviews_automation.sql
              </code>{' '}
              no SQL Editor do Supabase para ativar o salvamento das credenciais
              separadas e o histórico automático de avaliações.
            </p>
          </div>
        </div>
      )}

      {/* Cabeçalho Principal + Link Obrigatório da Política de Avaliações iFood */}
      <div className="flex flex-col gap-4 rounded-xl border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-lg font-bold">
              <Star className="size-5 fill-amber-400 text-amber-400" />
              Avaliações iFood — Piloto Automático IA (Review API v2.0)
            </h2>
            <Badge variant={isConnected ? 'secondary' : 'outline'}>
              {isConnected ? (
                <span className="inline-flex items-center gap-1">
                  <CheckCircle2 className="size-3 text-emerald-500" />
                  {settings?.credential_source === 'dedicated_review_app'
                    ? 'App Separado Conectado'
                    : 'Conectado'}
                </span>
              ) : hasCreds ? (
                <span className="inline-flex items-center gap-1">
                  <ShieldCheck className="size-3 text-blue-500" />
                  Credenciais Salvas
                </span>
              ) : (
                'Aguardando App Review v2.0'
              )}
            </Badge>
          </div>
          <p className="text-muted-foreground text-xs">
            Responde automaticamente suas avaliações dentro do prazo oficial de 6
            dias (10 a 300 caracteres), protegendo sua rotina na cozinha.{' '}
            <a
              href={policyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary inline-flex items-center gap-1 font-semibold underline underline-offset-4"
            >
              Política de Avaliações do iFood
              <ExternalLink className="size-3" />
            </a>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="border-border bg-muted/40 flex items-center gap-2 rounded-lg border px-2.5 py-1.5">
            <Switch
              id="review-homolog-switch"
              checked={Boolean(settings?.homologation_mode)}
              disabled={savingMode || migrationPending}
              onCheckedChange={(checked) =>
                void handleUpdateSetting({ homologation_mode: checked })
              }
            />
            <Label
              htmlFor="review-homolog-switch"
              className="cursor-pointer text-xs"
              title="Envia o cabeçalho x-request-homologation: true nas chamadas para validação com a equipe do iFood Developer"
            >
              Homologação
            </Label>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={openCredsModal}
            disabled={migrationPending}
          >
            <Lock className="mr-1.5 size-3.5" />
            App Separado iFood
          </Button>

          {hasCreds && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleTestConnection()}
              disabled={testingConn || migrationPending}
            >
              {testingConn ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="mr-1.5 size-3.5" />
              )}
              Testar OAuth2
            </Button>
          )}

          <Button
            type="button"
            size="sm"
            onClick={() => void handleSyncAndAutoReply()}
            disabled={syncing || !hasCreds || migrationPending}
          >
            {syncing ? (
              <Loader2 className="mr-1.5 size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="mr-1.5 size-3.5" />
            )}
            Sincronizar e Responder Agora
          </Button>
        </div>
      </div>

      {/* Seletor de Modo do Piloto Automático (Combina as 2 opções sem esforço manual!) */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        {AUTOMATION_MODE_OPTIONS.map((opt) => {
          const active =
            (settings?.automation_mode ?? 'full_autopilot') === opt.mode;
          return (
            <button
              key={opt.mode}
              type="button"
              disabled={savingMode || migrationPending}
              onClick={() =>
                void handleUpdateSetting({ automation_mode: opt.mode })
              }
              className={`flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all ${
                active
                  ? 'border-primary bg-primary/10 ring-primary/30 ring-1'
                  : 'border-border bg-card hover:bg-muted/40'
              }`}
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-sm font-semibold">
                    <Bot className="text-primary size-4" />
                    {opt.title}
                  </span>
                  <Badge variant={active ? 'default' : 'outline'} className="text-[10px]">
                    {active ? 'Ativo' : opt.badge}
                  </Badge>
                </div>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {opt.description}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      {/* 4 KPIs Executivos + Raio-X Rápido da Cozinha */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs">
              Nota Média Oficial (`/summary`)
            </CardDescription>
            <CardTitle className="flex items-center gap-2 text-2xl">
              {settings?.cached_score !== null &&
              settings?.cached_score !== undefined
                ? Number(settings.cached_score).toFixed(2)
                : '—'}
              {settings?.cached_score ? renderStars(settings.cached_score) : null}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-xs">
            {settings?.cached_valid_reviews_count !== null &&
            settings?.cached_valid_reviews_count !== undefined
              ? `${settings.cached_valid_reviews_count} válidas de ${settings.cached_total_reviews_count ?? settings.cached_valid_reviews_count} avaliações`
              : 'Sincronize para carregar o score oficial da loja'}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs">
              Respondidas Automaticamente
            </CardDescription>
            <CardTitle className="text-2xl text-emerald-500">
              {(digest?.autoRepliedCount ?? 0) +
                (digest?.manualRepliedCount ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-xs">
            {digest?.autoRepliedCount ?? 0} pela IA •{' '}
            {digest?.manualRepliedCount ?? 0} ajustadas manualmente
            {lastSyncSummary
              ? ` (+${lastSyncSummary.autoRepliedNow} neste ciclo)`
              : ''}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs">
              Fila & Auto-Envio Agendado
            </CardDescription>
            <CardTitle className="text-2xl">
              {(digest?.pendingActionCount ?? 0) +
                (digest?.scheduledAutoCount ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-xs">
            {digest?.scheduledAutoCount ?? 0} em carência auto-envio •{' '}
            {digest?.pendingActionCount ?? 0} aguardando clique
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1 text-xs">
              <ChefHat className="size-3.5" />
              Raio-X Rápido da Cozinha
            </CardDescription>
            <CardTitle className="text-sm font-semibold">
              {digest?.topAlerts?.length
                ? `${digest.topAlerts[0].label} (${digest.topAlerts[0].count})`
                : 'Zero alertas críticos recentes'}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-1">
            {(digest?.topPraises ?? []).slice(0, 2).map((p) => (
              <Badge key={p.tag} variant="secondary" className="text-[10px]">
                👍 {p.label} ({p.count})
              </Badge>
            ))}
            {(digest?.topAlerts ?? []).slice(0, 2).map((a) => (
              <Badge key={a.tag} variant="destructive" className="text-[10px]">
                ⚠️ {a.label} ({a.count})
              </Badge>
            ))}
            {!digest?.topPraises?.length && !digest?.topAlerts?.length && (
              <span className="text-muted-foreground text-xs">
                Resumo gerado automaticamente ao sincronizar
              </span>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Filtros da Lista + Consulta Direta por reviewId (Critério Homologação v2.0 GET /reviews/{id}) */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['all', `Todas (${reviews.length})`],
              [
                'attention',
                `Atenção 1★–3★ (${reviews.filter((r) => r.score <= 3 || r.attention_tags.some((t) => t.startsWith('alerta_'))).length})`,
              ],
              [
                'pending',
                `Pendentes / Carência (${(digest?.pendingActionCount ?? 0) + (digest?.scheduledAutoCount ?? 0)})`,
              ],
              [
                'replied',
                `Respondidas (${reviews.filter((r) => ['auto_replied', 'manual_replied', 'already_replied_ifood'].includes(r.reply_status)).length})`,
              ],
            ] as const
          ).map(([key, label]) => (
            <Button
              key={key}
              type="button"
              size="sm"
              variant={filter === key ? 'default' : 'outline'}
              onClick={() => setFilter(key)}
              className="h-8 text-xs"
            >
              {label}
            </Button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <Input
            placeholder="Testar reviewId (Homologação v2.0)"
            value={lookupReviewId}
            onChange={(e) => setLookupReviewId(e.target.value)}
            className="h-8 w-56 text-xs"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            disabled={lookingUpReview || !lookupReviewId.trim() || !hasCreds}
            onClick={() => void handleLookupById()}
          >
            {lookingUpReview ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Search className="size-3.5" />
            )}
          </Button>
        </div>
      </div>

      {lookupResultText && (
        <div className="bg-muted/60 text-foreground rounded-lg border px-3 py-2 font-mono text-xs">
          {lookupResultText}
        </div>
      )}

      {/* Lista de Avaliações */}
      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="text-muted-foreground size-5 animate-spin" />
        </div>
      ) : filteredReviews.length === 0 ? (
        <Card>
          <CardContent className="text-muted-foreground py-10 text-center text-sm">
            {hasCreds
              ? 'Nenhuma avaliação encontrada neste filtro. Clique em "Sincronizar e Responder Agora" para buscar as avaliações da loja.'
              : 'Clique em "App Separado iFood" acima para salvar o Client ID e Client Secret do seu aplicativo de Avaliações (Review v2.0) e ativar o Piloto Automático.'}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {filteredReviews.map((rev) => {
            const isReplied =
              rev.reply_status === 'auto_replied' ||
              rev.reply_status === 'manual_replied' ||
              rev.reply_status === 'already_replied_ifood';
            const deadline = formatDeadlineRemaining(rev.reply_deadline_at);
            const currentDraft =
              draftEdits[rev.external_review_id] ?? rev.ai_draft_reply ?? '';
            const charLen = currentDraft.trim().length;
            const charInvalid =
              charLen < IFOOD_REVIEW_MIN_ANSWER_LENGTH ||
              charLen > IFOOD_REVIEW_MAX_ANSWER_LENGTH;

            return (
              <Card key={rev.id}>
                <CardContent className="space-y-3 pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {renderStars(rev.score)}
                      <span className="text-sm font-bold">
                        {Number(rev.score).toFixed(1)}
                      </span>
                      {rev.customer_name && (
                        <span className="text-sm font-medium">
                          • {rev.customer_name}
                        </span>
                      )}
                      {rev.short_order_number && (
                        <Badge variant="outline" className="text-[10px]">
                          Pedido #{rev.short_order_number}
                        </Badge>
                      )}
                      <Badge
                        variant="outline"
                        className="inline-flex items-center gap-1 text-[10px]"
                        title={
                          rev.visibility === 'PRIVATE'
                            ? 'Avaliação privada: visível apenas para a loja e não impacta a nota pública no iFood.'
                            : 'Avaliação pública na vitrine da loja no iFood.'
                        }
                      >
                        {rev.visibility === 'PRIVATE' ? (
                          <>
                            <EyeOff className="size-3" />
                            Privada (não afeta nota)
                          </>
                        ) : (
                          <>
                            <Eye className="size-3" />
                            Pública
                          </>
                        )}
                      </Badge>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-muted-foreground">
                        {new Date(rev.review_created_at).toLocaleString('pt-BR')}
                      </span>
                      {isReplied ? (
                        <Badge variant="secondary" className="text-[10px]">
                          <CheckCircle2 className="mr-1 size-3 text-emerald-500" />
                          {rev.reply_status === 'auto_replied'
                            ? 'Respondida pela IA'
                            : 'Respondida'}
                        </Badge>
                      ) : rev.reply_status === 'scheduled_auto' &&
                        rev.scheduled_auto_send_at ? (
                        <Badge variant="outline" className="text-[10px] text-amber-400">
                          <Clock className="mr-1 size-3" />
                          Auto-envio às{' '}
                          {new Date(
                            rev.scheduled_auto_send_at
                          ).toLocaleTimeString('pt-BR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </Badge>
                      ) : (
                        <Badge
                          variant={deadline.expired ? 'destructive' : 'outline'}
                          className="text-[10px]"
                        >
                          {deadline.label}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {rev.order_items_summary && (
                    <p className="text-muted-foreground text-xs">
                      🥟 <span className="font-medium">Itens do pedido:</span>{' '}
                      {rev.order_items_summary}
                    </p>
                  )}

                  {rev.comment ? (
                    <p className="bg-muted/50 rounded-lg p-3 text-sm">
                      “{rev.comment}”
                    </p>
                  ) : (
                    <p className="text-muted-foreground text-xs italic">
                      Avaliação sem comentário em texto.
                    </p>
                  )}

                  {(rev.questions.length > 0 ||
                    rev.attention_tags.length > 0) && (
                    <div className="flex flex-wrap gap-1.5">
                      {rev.attention_tags.map((tag) => {
                        const meta =
                          KITCHEN_TAG_LABELS[tag as KitchenAttentionTag];
                        return (
                          <Badge
                            key={tag}
                            variant={
                              meta?.kind === 'alert'
                                ? 'destructive'
                                : 'secondary'
                            }
                            className="text-[10px]"
                          >
                            {meta?.label ?? tag}
                          </Badge>
                        );
                      })}
                      {rev.questions.flatMap((q, qi) =>
                        q.answers.map((a, ai) => (
                          <Badge
                            key={`${qi}-${ai}`}
                            variant="outline"
                            className="text-[10px]"
                          >
                            {a.title}
                          </Badge>
                        ))
                      )}
                    </div>
                  )}

                  {isReplied && rev.published_reply_text ? (
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs">
                      <p className="mb-1 font-semibold text-emerald-400">
                        Resposta publicada pela La Empanadas:
                      </p>
                      <p className="text-foreground leading-relaxed">
                        {rev.published_reply_text}
                      </p>
                    </div>
                  ) : !deadline.expired ? (
                    <div className="space-y-2 rounded-lg border p-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium">
                          Rascunho pronto da IA (editável antes de publicar):
                        </span>
                        <span
                          className={
                            charInvalid
                              ? 'text-destructive font-semibold'
                              : 'text-muted-foreground'
                          }
                        >
                          {charLen} / {IFOOD_REVIEW_MAX_ANSWER_LENGTH} caracteres
                          (mín. {IFOOD_REVIEW_MIN_ANSWER_LENGTH})
                        </span>
                      </div>
                      <Textarea
                        rows={3}
                        value={currentDraft}
                        onChange={(e) =>
                          setDraftEdits((prev) => ({
                            ...prev,
                            [rev.external_review_id]: e.target.value,
                          }))
                        }
                        className="text-xs"
                      />
                      {rev.last_reply_error && (
                        <p className="text-destructive flex items-center gap-1 text-xs">
                          <AlertTriangle className="size-3.5" />
                          {rev.last_reply_error}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-8 text-xs"
                          disabled={regeneratingId === rev.external_review_id}
                          onClick={() =>
                            void handleRegenerateDraft(rev.external_review_id)
                          }
                        >
                          {regeneratingId === rev.external_review_id ? (
                            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="mr-1.5 size-3.5" />
                          )}
                          Regerar com IA
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          className="h-8 text-xs"
                          disabled={
                            publishingId === rev.external_review_id ||
                            charInvalid
                          }
                          onClick={() =>
                            void handlePublishReply(rev.external_review_id)
                          }
                        >
                          {publishingId === rev.external_review_id ? (
                            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                          ) : (
                            <Send className="mr-1.5 size-3.5" />
                          )}
                          Publicar Resposta no iFood
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Rodapé Oficial de Conformidade com a Homologação iFood Review v2.0 */}
      <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-xs">
        <span>
          Integração Oficial iFood Review API v2.0 (`pageSize &lt;= 50` • respostas `10–300` caracteres • prazo `6 dias`).
        </span>
        <div className="flex flex-wrap items-center gap-4">
          <a
            href={policyUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-foreground inline-flex items-center gap-1 underline"
          >
            Política de Avaliações do iFood
            <ExternalLink className="size-3" />
          </a>
          <a
            href={IFOOD_DEVELOPER_REVIEW_DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-foreground inline-flex items-center gap-1 underline"
          >
            Documentação Técnica Review v2.0
            <ExternalLink className="size-3" />
          </a>
        </div>
      </div>

      {/* Modal de Credenciais Dedicadas do App Separado iFood Review v2.0 */}
      <Dialog open={credModalOpen} onOpenChange={setCredModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              Credenciais do App Separado — iFood Review v2.0
            </DialogTitle>
            <DialogDescription className="text-xs">
              Salvas com criptografia <strong>AES-256-GCM</strong> em tabela
              própria (<code>ifood_review_settings</code>).{' '}
              <strong>
                Não altera nem interfere nas credenciais do aplicativo Financeiro
                (`Financial v3.0`).
              </strong>
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <Label htmlFor="rev-client-id" className="text-xs">
                Client ID (App de Avaliações ou App de Teste)
              </Label>
              <Input
                id="rev-client-id"
                placeholder="ex: 3298cecc-debe-4832-ad4a-80e855313170"
                value={clientIdInput}
                onChange={(e) => setClientIdInput(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rev-client-secret" className="text-xs">
                Client Secret
              </Label>
              <Input
                id="rev-client-secret"
                type="password"
                placeholder={
                  settings?.credential_source === 'dedicated_review_app' &&
                  settings?.has_client_secret
                    ? '•••••••• (deixe em branco para manter o atual)'
                    : 'Cole o Client Secret gerado no iFood Developer'
                }
                value={clientSecretInput}
                onChange={(e) => setClientSecretInput(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rev-merchant-id" className="text-xs">
                Merchant ID (UUID da Loja Real ou Loja de Teste)
              </Label>
              <Input
                id="rev-merchant-id"
                placeholder="ex: 949f6fe1-4069-450f-b698-6e6a04ee90b6"
                value={merchantIdInput}
                onChange={(e) => setMerchantIdInput(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter className="flex flex-wrap justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={generatingCode || !hasCreds}
              onClick={() => void handleRequestUserCode()}
            >
              <KeyRound className="mr-1.5 size-3.5" />
              App Distribuído (userCode)
            </Button>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCredModalOpen(false)}
              >
                Cancelar
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={savingCreds}
                onClick={() => void handleSaveDedicatedCreds()}
              >
                {savingCreds && (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                )}
                Salvar Criptografado
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal de Autorização Distribuída (userCode) */}
      <Dialog open={userCodeModalOpen} onOpenChange={setUserCodeModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Autorizar Loja via Código iFood</DialogTitle>
            <DialogDescription className="text-xs">
              Caso seu novo aplicativo tenha sido criado como{' '}
              <strong>Distribuído</strong>, autorize o código abaixo no Portal do
              Parceiro iFood e cole o código retornado.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            {!ifoodUserCode ? (
              <Button
                type="button"
                size="sm"
                disabled={generatingCode}
                onClick={() => void handleRequestUserCode()}
              >
                {generatingCode && (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                )}
                Gerar Código de Vínculo (`userCode`)
              </Button>
            ) : (
              <>
                <div className="bg-muted rounded-lg p-3 text-xs">
                  <p>
                    Código da Loja: <strong className="font-mono">{ifoodUserCode}</strong>
                  </p>
                  {ifoodVerifyUrl && (
                    <a
                      href={ifoodVerifyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary mt-1 inline-flex items-center gap-1 underline"
                    >
                      Abrir Portal do Parceiro iFood
                      <ExternalLink className="size-3" />
                    </a>
                  )}
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">
                    Código de Autorização (`authorizationCode`)
                  </Label>
                  <Input
                    value={authCodeInput}
                    onChange={(e) => setAuthCodeInput(e.target.value)}
                    placeholder="Cole o código exibido após aprovar no Portal"
                  />
                </div>
              </>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setUserCodeModalOpen(false)}
            >
              Fechar
            </Button>
            {ifoodUserCode && (
              <Button
                type="button"
                size="sm"
                disabled={exchangingCode}
                onClick={() => void handleConfirmAuthCode()}
              >
                {exchangingCode && (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                )}
                Confirmar Vínculo
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
