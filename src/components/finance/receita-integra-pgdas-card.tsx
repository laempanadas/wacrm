'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  ShieldCheck,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Download,
  FileCheck2,
  Search,
  Send,
  ExternalLink,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toCents } from '@/lib/finance/money';

interface HealthDiagView {
  configured: boolean;
  mode: 'receita_integra_2027' | 'loja_serpro_mtls';
  requiresCertificate: boolean;
  hasClientId: boolean;
  hasClientSecret: boolean;
  hasCnpjContribuinte: boolean;
  cnpjContribuinteMasked: string | null;
  autorDocumentoMasked: string | null;
  authUrl: string;
  apiBaseUrl: string;
  serverRegion: string;
  missingVars: string[];
}

interface ValorDevidoView {
  codigoTributo: number;
  valor: number;
}

const TRIBUTO_LABELS: Record<number, string> = {
  1001: 'IRPJ',
  1002: 'CSLL',
  1006: 'INSS/CPP',
  1007: 'ICMS',
  1008: 'IPI',
  1010: 'ISS',
  333333: 'CBS (Reforma)',
  2756: 'IBS (Reforma)',
};

function downloadBase64Pdf(base64Raw: string, filename: string) {
  const cleaned = base64Raw.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function ReceitaIntegraPgdasCard() {
  const [diag, setDiag] = useState<HealthDiagView | null>(null);
  const [testingToken, setTestingToken] = useState(false);
  const [tokenVerifiedUntil, setTokenVerifiedUntil] = useState<string | null>(
    null
  );
  const [tokenStatusBanner, setTokenStatusBanner] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  // Campos de apuração / simulação PGDAS-D 2027
  const [periodoApuracao, setPeriodoApuracao] = useState('202701');
  const [cnpjInput, setCnpjInput] = useState('');
  const [receitaNormalBrl, setReceitaNormalBrl] = useState('');
  const [receitaBebidasMonofasicaBrl, setReceitaBebidasMonofasicaBrl] =
    useState('0');
  const [folhaSalarioBrl, setFolhaSalarioBrl] = useState('0');

  const [simulating, setSimulating] = useState(false);
  const [transmitting, setTransmitting] = useState(false);
  const [confirmTransmitChecked, setConfirmTransmitChecked] = useState(false);
  const [valoresCalculados, setValoresCalculados] = useState<
    ValorDevidoView[] | null
  >(null);
  const [lastIdDeclaracao, setLastIdDeclaracao] = useState<string | null>(null);
  const [lastReciboPdfB64, setLastReciboPdfB64] = useState<string | null>(null);
  const [lastDeclaracaoPdfB64, setLastDeclaracaoPdfB64] = useState<
    string | null
  >(null);

  // Consulta de recibo (CONSDECREC13) e geração de DAS (GERARDAS12)
  const [numeroDeclaracaoQuery, setNumeroDeclaracaoQuery] = useState('');
  const [queryingRecibo, setQueryingRecibo] = useState(false);
  const [emittingDas, setEmittingDas] = useState(false);

  const loadHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/finance/serpro/health');
      if (!res.ok) return;
      const json = (await res.json()) as HealthDiagView;
      setDiag(json);
    } catch {
      // silencioso
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  const handleTestToken = async () => {
    setTestingToken(true);
    setTokenStatusBanner(null);
    try {
      const res = await fetch('/api/finance/serpro/health', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force_refresh: false }),
      });
      const json = await res.json();
      if (!res.ok || !json.authenticated) {
        const errText =
          json.error || 'Falha ao obter token OAuth 2.0 na Receita Federal.';
        setTokenStatusBanner({ ok: false, text: errText });
        toast.error(errText);
        return;
      }
      setTokenVerifiedUntil(json.expiresAtIso ?? null);
      const expLabel = json.expiresAtIso
        ? new Date(json.expiresAtIso).toLocaleTimeString('pt-BR')
        : '1h';
      const okMsg = `Conectado com sucesso em api.receitafederal.gov.br [${json.serverRegion ?? 'local'}]! Token Bearer ativo até ${expLabel} (${json.fromCache ? 'em cache' : 'novo token emitido'}).`;
      setTokenStatusBanner({ ok: true, text: okMsg });
      toast.success(okMsg);
      void loadHealth();
    } catch {
      const netMsg = 'Erro de conexão ao testar token da Receita Federal.';
      setTokenStatusBanner({ ok: false, text: netMsg });
      toast.error(netMsg);
    } finally {
      setTestingToken(false);
    }
  };

  const buildAtividadesPayload = () => {
    const normalCents = toCents(Number(receitaNormalBrl) || 0);
    const bebidasCents = toCents(Number(receitaBebidasMonofasicaBrl) || 0);
    const totalCents = normalCents + bebidasCents;

    const atividades = [];
    if (normalCents > 0 || totalCents === 0) {
      atividades.push({
        codigoAtividade: 1, // Anexo I - Produção própria / Revenda normal
        receitaBrutaCents: normalCents,
      });
    }
    if (bebidasCents > 0) {
      atividades.push({
        codigoAtividade: 1, // Anexo I - Bebidas com Tributação Monofásica e ICMS-ST
        receitaBrutaCents: bebidasCents,
        pisCofinsMonofasico: true,
        icmsSubstituicaoTributaria: true,
      });
    }
    return {
      totalCents,
      atividades,
      folhaCents: toCents(Number(folhaSalarioBrl) || 0),
    };
  };

  const handleCalcularNaReceitaSemTransmitir = async () => {
    const pa = periodoApuracao.replace(/\D+/g, '');
    if (pa.length !== 6) {
      toast.error('Informe a competência no formato AAAAMM (ex: 202701).');
      return;
    }
    const { totalCents, atividades, folhaCents } = buildAtividadesPayload();
    setSimulating(true);
    setValoresCalculados(null);
    try {
      const res = await fetch('/api/finance/serpro/pgdas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'calcular_oficial_sem_transmitir',
          periodo_apuracao: pa,
          cnpj_contribuinte: cnpjInput.trim() || undefined,
          receita_competencia_cents: totalCents,
          atividades,
          folha_salarios_12m:
            folhaCents > 0
              ? [{ periodo: pa, valorFolhaCents: folhaCents }]
              : [],
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        toast.error(
          json.error || 'Não foi possível calcular apuração na Receita Federal.'
        );
        return;
      }
      const valores = Array.isArray(json.data?.valoresDevidos)
        ? (json.data.valoresDevidos as ValorDevidoView[])
        : [];
      setValoresCalculados(valores);
      toast.success(
        'Simulação oficial concluída na Receita Federal (sem transmitir declaração)!'
      );
    } catch {
      toast.error('Erro de rede ao simular apuração na Receita Federal.');
    } finally {
      setSimulating(false);
    }
  };

  const handleTransmitirOficial = async () => {
    if (!confirmTransmitChecked) {
      toast.error(
        'Marque a caixa de confirmação antes de transmitir oficialmente à Receita Federal.'
      );
      return;
    }
    const pa = periodoApuracao.replace(/\D+/g, '');
    const { totalCents, atividades, folhaCents } = buildAtividadesPayload();
    setTransmitting(true);
    try {
      const res = await fetch('/api/finance/serpro/pgdas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'transmitir_declaracao',
          periodo_apuracao: pa,
          cnpj_contribuinte: cnpjInput.trim() || undefined,
          receita_competencia_cents: totalCents,
          atividades,
          folha_salarios_12m:
            folhaCents > 0
              ? [{ periodo: pa, valorFolhaCents: folhaCents }]
              : [],
          valores_para_comparacao: valoresCalculados ?? undefined,
          confirmar_transmissao: true,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        toast.error(json.error || 'Falha ao transmitir declaração PGDAS-D 2027.');
        return;
      }
      const idDec =
        typeof json.data?.idDeclaracao === 'string'
          ? json.data.idDeclaracao
          : null;
      if (idDec) {
        setLastIdDeclaracao(idDec);
        setNumeroDeclaracaoQuery(idDec);
      }
      if (typeof json.data?.recibo === 'string') {
        setLastReciboPdfB64(json.data.recibo);
      }
      if (typeof json.data?.declaracao === 'string') {
        setLastDeclaracaoPdfB64(json.data.declaracao);
      }
      setConfirmTransmitChecked(false);
      toast.success(
        `Declaração PGDAS-D 2027 transmitida com sucesso${idDec ? ` (Nº ${idDec})` : ''}!`
      );
    } catch {
      toast.error('Erro de rede ao transmitir declaração.');
    } finally {
      setTransmitting(false);
    }
  };

  const handleConsultarRecibo = async () => {
    const num = numeroDeclaracaoQuery.replace(/\D+/g, '');
    if (!num) {
      toast.error('Informe o número identificador da declaração (17 dígitos).');
      return;
    }
    setQueryingRecibo(true);
    try {
      const qs = new URLSearchParams({
        action: 'declaracao_recibo',
        numeroDeclaracao: num,
      });
      if (cnpjInput.trim()) qs.set('cnpj', cnpjInput.trim());

      const res = await fetch(`/api/finance/serpro/pgdas?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok || !json.ok) {
        toast.error(
          json.error || 'Declaração/recibo não encontrado na Receita Federal.'
        );
        return;
      }
      const recPdf = json.data?.recibo?.pdf;
      const decPdf = json.data?.declaracao?.pdf;
      if (typeof recPdf === 'string') setLastReciboPdfB64(recPdf);
      if (typeof decPdf === 'string') setLastDeclaracaoPdfB64(decPdf);
      setLastIdDeclaracao(num);
      toast.success(`Declaração ${num} carregada com sucesso!`);
    } catch {
      toast.error('Erro de rede ao consultar declaração/recibo.');
    } finally {
      setQueryingRecibo(false);
    }
  };

  const handleGerarDasPdf = async () => {
    const pa = periodoApuracao.replace(/\D+/g, '');
    if (pa.length !== 6) {
      toast.error('Informe a competência no formato AAAAMM (ex: 202701).');
      return;
    }
    setEmittingDas(true);
    try {
      const res = await fetch('/api/finance/serpro/pgdas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'gerar_das',
          periodo_apuracao: pa,
          cnpj_contribuinte: cnpjInput.trim() || undefined,
          confirmar_emissao: true,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        toast.error(
          json.error || 'Não foi possível gerar o DAS para este período.'
        );
        return;
      }
      const list = Array.isArray(json.data) ? json.data : [json.data];
      const first = list[0] as {
        pdf?: string;
        detalhamento?: {
          numeroDocumento?: string;
          valores?: { total?: number };
        };
      } | null;

      if (first?.pdf) {
        downloadBase64Pdf(
          first.pdf,
          `DAS-PGDASD2027-${pa}-${first.detalhamento?.numeroDocumento ?? 'guia'}.pdf`
        );
        toast.success(
          `Guia DAS ${pa} baixada em PDF${first.detalhamento?.valores?.total !== undefined ? ` (Total R$ ${Number(first.detalhamento.valores.total).toFixed(2)})` : ''}!`
        );
      } else {
        toast.success('Solicitação de DAS processada pela Receita Federal.');
      }
    } catch {
      toast.error('Erro de rede ao emitir guia DAS.');
    } finally {
      setEmittingDas(false);
    }
  };

  const isReady = Boolean(diag?.configured);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <FileCheck2 className="text-primary size-4" />
                Receita Federal — Simples Nacional / PGDAS-D 2027 (Receita Integra)
              </CardTitle>
              <Badge variant={isReady ? 'secondary' : 'outline'}>
                {tokenVerifiedUntil ? (
                  <span className="inline-flex items-center gap-1">
                    <CheckCircle2 className="size-3 text-emerald-500" />
                    Token OAuth2 Ativo
                  </span>
                ) : isReady ? (
                  <span className="inline-flex items-center gap-1">
                    <ShieldCheck className="size-3 text-blue-500" />
                    Chaves Detectadas na Vercel
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <AlertTriangle className="size-3 text-amber-500" />
                    Aguardando Variáveis / Redeploy
                  </span>
                )}
              </Badge>
            </div>
            <CardDescription className="text-xs">
              Integração direta com <code>api.receitafederal.gov.br</code> via
              OAuth 2.0 (sem envio de certificado <code>.pfx</code>), com
              segregação Anexo I para produção própria e bebidas monofásicas /
              ICMS-ST.{' '}
              <a
                href="https://docs-integrarfb.estaleiro.serpro.gov.br/servicos/simples-nacional/pgdasd2027/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary inline-flex items-center gap-1 underline"
              >
                Documentação Receita Integra
                <ExternalLink className="size-3" />
              </a>
            </CardDescription>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleTestToken()}
            disabled={testingToken || !isReady}
          >
            {testingToken ? (
              <Loader2 className="mr-1.5 size-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="mr-1.5 size-3.5" />
            )}
            Testar Token Receita Federal
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {tokenStatusBanner && (
          <div
            className={`rounded-lg border p-3 text-xs ${
              tokenStatusBanner.ok
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                : 'border-destructive/40 bg-destructive/10 text-destructive'
            }`}
          >
            {tokenStatusBanner.text}
          </div>
        )}

        {diag && !diag.configured && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
            <p className="font-semibold text-amber-400">
              Variáveis ainda não carregadas neste deploy:{' '}
              <code>{diag.missingVars.join(', ')}</code>
            </p>
            <p className="text-muted-foreground mt-1">
              Após salvar <code>RECEITA_INTEGRA_CLIENT_ID</code>,{' '}
              <code>RECEITA_INTEGRA_CLIENT_SECRET</code> e{' '}
              <code>RECEITA_INTEGRA_CNPJ</code> na Vercel, clique em{' '}
              <strong>Redeploy</strong> no painel da Vercel para ativá-las.
            </p>
          </div>
        )}

        {/* Campos de Apuração Mensal PGDAS-D 2027 */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1">
            <Label className="text-xs">Competência (`AAAAMM`)</Label>
            <Input
              placeholder="202701"
              maxLength={6}
              value={periodoApuracao}
              onChange={(e) => setPeriodoApuracao(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">
              CNPJ Contribuinte{' '}
              {diag?.cnpjContribuinteMasked
                ? `(${diag.cnpjContribuinteMasked})`
                : '(14 dígitos)'}
            </Label>
            <Input
              placeholder={
                diag?.cnpjContribuinteMasked
                  ? 'Usando CNPJ salvo na Vercel'
                  : '00000000000100'
              }
              value={cnpjInput}
              onChange={(e) => setCnpjInput(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">
              Receita Empanadas / Normal (R$)
            </Label>
            <Input
              type="number"
              step="0.01"
              placeholder="Ex: 38000.00"
              value={receitaNormalBrl}
              onChange={(e) => setReceitaNormalBrl(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">
              Receita Bebidas Monofásicas/ST (R$)
            </Label>
            <Input
              type="number"
              step="0.01"
              placeholder="Ex: 7000.00"
              value={receitaBebidasMonofasicaBrl}
              onChange={(e) => setReceitaBebidasMonofasicaBrl(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Folha de Salários no Mês (R$)</Label>
            <Input
              type="number"
              step="0.01"
              placeholder="0.00"
              value={folhaSalarioBrl}
              onChange={(e) => setFolhaSalarioBrl(e.target.value)}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={simulating || !isReady}
              onClick={() => void handleCalcularNaReceitaSemTransmitir()}
            >
              {simulating && (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              )}
              Calcular Impostos na Receita (Sem Transmitir)
            </Button>

            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={emittingDas || !isReady}
              onClick={() => void handleGerarDasPdf()}
            >
              {emittingDas ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <Download className="mr-1.5 size-3.5" />
              )}
              Emitir Guia DAS (PDF)
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="text-muted-foreground flex cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={confirmTransmitChecked}
                onChange={(e) => setConfirmTransmitChecked(e.target.checked)}
                className="rounded"
              />
              Confirmo transmissão oficial
            </label>
            <Button
              type="button"
              size="sm"
              disabled={transmitting || !isReady || !confirmTransmitChecked}
              onClick={() => void handleTransmitirOficial()}
            >
              {transmitting ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <Send className="mr-1.5 size-3.5" />
              )}
              Entregar Declaração PGDAS-D 2027
            </Button>
          </div>
        </div>

        {valoresCalculados && (
          <div className="bg-muted/50 space-y-2 rounded-lg border p-3 text-xs">
            <p className="font-semibold">
              Valores calculados pela Receita Federal (prévia sem transmissão):
            </p>
            {valoresCalculados.length === 0 ? (
              <p className="text-muted-foreground">
                Nenhum valor devido retornado para os parâmetros informados.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {valoresCalculados.map((item, idx) => (
                  <Badge key={idx} variant="outline" className="text-xs">
                    {TRIBUTO_LABELS[item.codigoTributo] ??
                      `Tributo ${item.codigoTributo}`}
                    : R$ {Number(item.valor).toFixed(2)}
                  </Badge>
                ))}
                <Badge variant="default" className="text-xs">
                  Total: R${' '}
                  {valoresCalculados
                    .reduce((acc, v) => acc + (Number(v.valor) || 0), 0)
                    .toFixed(2)}
                </Badge>
              </div>
            )}
          </div>
        )}

        {/* Consulta de Declaração / Recibo por ID (CONSDECREC13) + Download PDFs */}
        <div className="border-border flex flex-col gap-2 border-t pt-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              placeholder="Nº da Declaração (17 dígitos p/ consultar recibo)"
              value={numeroDeclaracaoQuery}
              onChange={(e) => setNumeroDeclaracaoQuery(e.target.value)}
              className="h-8 w-72 font-mono text-xs"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              disabled={queryingRecibo || !isReady}
              onClick={() => void handleConsultarRecibo()}
            >
              {queryingRecibo ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <Search className="mr-1.5 size-3.5" />
              )}
              Consultar Declaração / Recibo
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {lastReciboPdfB64 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() =>
                  downloadBase64Pdf(
                    lastReciboPdfB64,
                    `PGDASD2027-RECIBO-${lastIdDeclaracao ?? periodoApuracao}.pdf`
                  )
                }
              >
                <Download className="mr-1.5 size-3.5" />
                Baixar Recibo PDF
              </Button>
            )}
            {lastDeclaracaoPdfB64 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() =>
                  downloadBase64Pdf(
                    lastDeclaracaoPdfB64,
                    `PGDASD2027-DECLARACAO-${lastIdDeclaracao ?? periodoApuracao}.pdf`
                  )
                }
              >
                <Download className="mr-1.5 size-3.5" />
                Baixar Declaração PDF
              </Button>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
