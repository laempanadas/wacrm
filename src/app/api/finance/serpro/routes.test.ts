import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  authenticate: vi.fn(),
  consultarDeclaracoes: vi.fn(),
  transmitirDeclaracaoPgdas: vi.fn(),
}));

vi.mock('@/lib/auth/account', () => ({
  requireRole: (...args: unknown[]) => mocks.requireRole(...args),
  toErrorResponse: (err: unknown) =>
    new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Unauthorized' }),
      { status: 403 }
    ),
}));

vi.mock('@/lib/integrations/serpro/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/integrations/serpro/config')>();
  return {
    ...actual,
    getSerproConfigDiagnostic: () => ({
      configured: true,
      contrato: '325003',
      roleType: 'TERCEIROS',
      hasConsumerKey: true,
      hasConsumerSecret: true,
      hasCertPfxBase64: true,
      hasCertPassword: true,
      pfxDecodedBytes: 2610,
      tlsContextReady: true,
      tlsError: null,
      cnpjContratanteMasked: '11.222.***/0001-81',
      cnpjContribuinteMasked: '11.222.***/0001-81',
      serverRegion: 'gru1',
      missingVars: [],
    }),
    loadSerproConfigFromEnv: () => ({
      contrato: '325003',
      consumerKey: 'hidden-key',
      consumerSecret: 'hidden-secret',
      certPfxBase64: 'hidden-b64',
      certPassword: 'hidden-password',
      cnpjContratante: '11222333000181',
      cnpjAutorPedido: '11222333000181',
      cnpjContribuinte: '11222333000181',
      roleType: 'TERCEIROS',
      authUrl: 'https://autenticacao.sapi.serpro.gov.br/authenticate',
      gatewayBaseUrl: 'https://gateway.apiserpro.serpro.gov.br/integra-contador/v1',
      requestTimeoutMs: 25000,
    }),
  };
});

vi.mock('@/lib/integrations/serpro/mtls-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/integrations/serpro/mtls-auth')>();
  return {
    ...actual,
    SerproAuthService: class {
      authenticate = mocks.authenticate;
    },
  };
});

vi.mock('@/lib/integrations/serpro/pgdas-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/integrations/serpro/pgdas-client')>();
  return {
    ...actual,
    SerproPgdasClient: class {
      consultarDeclaracoes = mocks.consultarDeclaracoes;
      transmitirDeclaracaoPgdas = mocks.transmitirDeclaracaoPgdas;
    },
  };
});

import {
  GET as getHealth,
  POST as postHealth,
  runtime as healthRuntime,
} from './health/route';
import {
  GET as getPgdas,
  POST as postPgdas,
  runtime as pgdasRuntime,
} from './pgdas/route';

describe('SERPRO / PGDAS-D 2027 Protected Next.js Route Handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireRole.mockResolvedValue({
      accountId: 'acc-1',
      userId: 'usr-admin',
      role: 'owner',
    });
  });

  it('pins runtime = nodejs for Vercel mTLS compatibility and protects routes with requireRole(admin)', async () => {
    expect(healthRuntime).toBe('nodejs');
    expect(pgdasRuntime).toBe('nodejs');

    mocks.requireRole.mockRejectedValueOnce(new Error('Forbidden'));
    const denied = await getHealth();
    expect(denied.status).toBe(403);

    const okDiag = await getHealth();
    expect(okDiag.status).toBe(200);
    const json = await okDiag.json();
    expect(json.configured).toBe(true);
    expect(json.contrato).toBe('325003');
  });

  it('validates mTLS handshake on POST /api/finance/serpro/health without ever returning raw tokens to client', async () => {
    mocks.authenticate.mockResolvedValueOnce({
      accessToken: 'raw-secret-bearer-token',
      jwtToken: 'raw-secret-jwt-token',
      tokenType: 'Bearer',
      expiresInSeconds: 1800,
      expiresAtMs: Date.now() + 1_800_000,
      expiresAtIso: '2026-12-30T03:00:00.000Z',
      fromCache: false,
    });

    const res = await postHealth(
      new Request('https://test.invalid/api/finance/serpro/health', {
        method: 'POST',
      })
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('raw-secret-bearer-token');
    expect(text).not.toContain('raw-secret-jwt-token');
    const parsed = JSON.parse(text);
    expect(parsed.authenticated).toBe(true);
    expect(parsed.hasJwtToken).toBe(true);
  });

  it('queries PGDAS-D 2027 declarations on GET /api/finance/serpro/pgdas', async () => {
    mocks.consultarDeclaracoes.mockResolvedValueOnce({
      httpStatus: 200,
      envelopeStatus: 200,
      mensagens: [{ codigo: 'Sucesso', texto: 'OK' }],
      parsedDados: { declaracoes: [{ pa: '202701' }] },
      responseId: 'req-123',
    });

    const res = await getPgdas(
      new NextRequest(
        'https://test.invalid/api/finance/serpro/pgdas?action=declaracoes&pa=202701'
      )
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.data).toMatchObject({ declaracoes: [{ pa: '202701' }] });
  });

  it('supports dry-run simulation on POST /api/finance/serpro/pgdas without calling SERPRO', async () => {
    const res = await postPgdas(
      new Request('https://test.invalid/api/finance/serpro/pgdas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'simular_declaracao',
          periodo_apuracao: '202701',
          receita_competencia_cents: 5000000,
          atividades: [
            { codigoAtividade: '01', receitaBrutaCents: 4200000 },
            {
              codigoAtividade: '02',
              receitaBrutaCents: 800000,
              pisCofinsMonofasico: true,
              icmsSubstituicaoTributaria: true,
            },
          ],
        }),
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.idSistema).toBe('PGDASD2027');
    expect(mocks.transmitirDeclaracaoPgdas).not.toHaveBeenCalled();
  });
});
