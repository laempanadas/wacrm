'use server';

// ============================================================
// Server Actions Protegidas — Receita Integra PGDAS-D 2027 (Admin+)
// ============================================================

import { requireRole } from '@/lib/auth/account';
import {
  getSerproConfigDiagnostic,
  loadSerproConfigFromEnv,
} from '@/lib/integrations/serpro/config';
import { SerproAuthService } from '@/lib/integrations/serpro/mtls-auth';
import { SerproPgdasClient } from '@/lib/integrations/serpro/pgdas-client';
import type {
  PgdasConsultarDeclaracaoReciboInput,
  PgdasGerarDasInput,
  PgdasTransmitirDeclaracaoInput,
  SerproConfigDiagnostic,
} from '@/lib/integrations/serpro/types';

export async function checkSerproHealthAction(): Promise<SerproConfigDiagnostic> {
  await requireRole('admin');
  return getSerproConfigDiagnostic();
}

export async function testSerproAuthHandshakeAction(options?: {
  forceRefresh?: boolean;
}) {
  await requireRole('admin');
  const config = loadSerproConfigFromEnv();
  const authService = new SerproAuthService(config);
  const bundle = await authService.authenticate({
    forceRefresh: options?.forceRefresh,
  });

  return {
    authenticated: true as const,
    mode: config.mode,
    requiresCertificate: config.mode === 'loja_serpro_mtls',
    fromCache: bundle.fromCache,
    expiresAtIso: bundle.expiresAtIso,
    serverRegion: process.env.VERCEL_REGION ?? 'local',
  };
}

export async function consultarDeclaracaoRecibo2027Action(
  input: PgdasConsultarDeclaracaoReciboInput
) {
  await requireRole('admin');
  const config = loadSerproConfigFromEnv();
  const client = new SerproPgdasClient(config);
  const res = await client.consultarDeclaracaoRecibo2027(input);

  return {
    ok: true as const,
    mensagens: res.mensagens,
    responseId: res.responseId,
    data: res.parsedDados,
  };
}

export async function calcularPgdas2027SemTransmitirAction(
  input: Omit<
    PgdasTransmitirDeclaracaoInput,
    'confirmarTransmissaoOficial' | 'indicadorTransmissao'
  >
) {
  await requireRole('admin');
  const config = loadSerproConfigFromEnv();
  const client = new SerproPgdasClient(config);
  const res = await client.calcularValoresDevidosSemTransmitir(input);

  return {
    ok: true as const,
    transmitted: false as const,
    mensagens: res.mensagens,
    responseId: res.responseId,
    data: res.parsedDados,
  };
}

export async function transmitirDeclaracaoPgdas2027Action(
  input: PgdasTransmitirDeclaracaoInput
) {
  await requireRole('admin');
  const config = loadSerproConfigFromEnv();
  const client = new SerproPgdasClient(config);
  const res = await client.transmitirDeclaracaoPgdas(input);

  return {
    ok: true as const,
    transmitted: true as const,
    mensagens: res.mensagens,
    responseId: res.responseId,
    data: res.parsedDados,
  };
}

export async function emitirDasPgdasAction(input: PgdasGerarDasInput) {
  await requireRole('admin');
  const config = loadSerproConfigFromEnv();
  const client = new SerproPgdasClient(config);
  const res = await client.gerarDas(input);

  return {
    ok: true as const,
    mensagens: res.mensagens,
    responseId: res.responseId,
    data: res.parsedDados,
  };
}
