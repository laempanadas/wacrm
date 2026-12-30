// ============================================================
// GET & POST /api/finance/serpro/health
// Diagnóstico de configuração e validação do handshake OAuth2 + mTLS SERPRO (Admin+)
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  getSerproConfigDiagnostic,
  loadSerproConfigFromEnv,
} from '@/lib/integrations/serpro/config';
import { SerproAuthService } from '@/lib/integrations/serpro/mtls-auth';
import { SerproError } from '@/lib/integrations/serpro/types';

// Obrigatório Node.js Runtime na Vercel para suporte nativo a node:https / node:tls (mTLS)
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

    // NUNCA retorna accessToken ou jwtToken para o cliente
    return NextResponse.json({
      authenticated: true,
      contrato: config.contrato,
      roleType: config.roleType,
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
