'use server';

// ============================================================
// Server Actions Protegidas — SERPRO Integra Contador & PGDAS-D 2027 (Admin+)
// Cada Server Action valida autenticação e role ('admin' / 'owner') no servidor
// e nunca retorna tokens ou chaves privadas ao cliente.
// ============================================================

import { requireRole } from '@/lib/auth/account';
import {
  getSerproConfigDiagnostic,
  loadSerproConfigFromEnv,
} from '@/lib/integrations/serpro/config';
import { SerproAuthService } from '@/lib/integrations/serpro/mtls-auth';
import { SerproPgdasClient } from '@/lib/integrations/serpro/pgdas-client';
import type {
  PgdasConsultarDeclaracoesInput,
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
}): Promise<{
  authenticated: true;
  contrato: string;
  fromCache: boolean;
  expiresAtIso: string;
  hasJwtToken: boolean;
  serverRegion: string;
}> {
  await requireRole('admin');
  const config = loadSerproConfigFromEnv();
  const authService = new SerproAuthService(config);
  const bundle = await authService.authenticate({
    forceRefresh: options?.forceRefresh,
  });

  return {
    authenticated: true,
    contrato: config.contrato,
    fromCache: bundle.fromCache,
    expiresAtIso: bundle.expiresAtIso,
    hasJwtToken: Boolean(bundle.jwtToken),
    serverRegion: process.env.VERCEL_REGION ?? 'local',
  };
}

export async function consultarPgdasDeclaracoesAction(
  input: PgdasConsultarDeclaracoesInput
) {
  await requireRole('admin');
  const config = loadSerproConfigFromEnv();
  const client = new SerproPgdasClient(config);
  const res = await client.consultarDeclaracoes(input);

  return {
    ok: true as const,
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
