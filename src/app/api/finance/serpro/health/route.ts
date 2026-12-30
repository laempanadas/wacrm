// ============================================================
// GET & POST /api/finance/serpro/health
// Diagnóstico de configuração e teste do token OAuth 2.0 Receita Integra (PGDAS-D 2027) (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  getSerproConfigDiagnostic,
  loadSerproConfigFromEnv,
} from '@/lib/integrations/serpro/config';
import { SerproAuthService } from '@/lib/integrations/serpro/mtls-auth';
import { SerproError } from '@/lib/integrations/serpro/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await requireRole('admin');
    const diagnostic = getSerproConfigDiagnostic();
    return NextResponse.json(diagnostic);
  } catch (err) {
    if (err instanceof SerproError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.httpStatus }
      );
    }
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    await requireRole('admin');
    const body = (await request.json().catch(() => null)) as {
      force_refresh?: boolean;
    } | null;

    const startedAt = Date.now();
    const config = loadSerproConfigFromEnv();
    const authService = new SerproAuthService(config);
    const tokenBundle = await authService.authenticate({
      forceRefresh: Boolean(body?.force_refresh),
    });

    // NUNCA retorna accessToken ou jwtToken para o navegador
    return NextResponse.json({
      authenticated: true,
      mode: config.mode,
      requiresCertificate: config.mode === 'loja_serpro_mtls',
      contrato: config.contrato ?? null,
      authUrl: config.authUrl,
      apiBaseUrl:
        config.mode === 'receita_integra_2027'
          ? config.pgdas2027BaseUrl
          : config.gatewayBaseUrl,
      tokenType: tokenBundle.tokenType,
      hasAccessToken: Boolean(tokenBundle.accessToken),
      hasJwtToken: Boolean(tokenBundle.jwtToken),
      fromCache: tokenBundle.fromCache,
      expiresInSeconds: tokenBundle.expiresInSeconds,
      expiresAtIso: tokenBundle.expiresAtIso,
      durationMs: Date.now() - startedAt,
      serverRegion: process.env.VERCEL_REGION ?? 'local',
    });
  } catch (err) {
    if (err instanceof SerproError) {
      return NextResponse.json(
        {
          authenticated: false,
          error: err.message,
          code: err.code,
          serverRegion: process.env.VERCEL_REGION ?? 'local',
        },
        { status: err.httpStatus }
      );
    }
    return toErrorResponse(err);
  }
}
