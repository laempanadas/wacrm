import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  authenticate: vi.fn(),
  consultarDeclaracaoRecibo2027: vi.fn(),
  calcularValoresDevidosSemTransmitir: vi.fn(),
  transmitirDeclaracaoPgdas: vi.fn(),
}));

vi.mock('@/lib/auth/account', () => ({
  requireRole: (...args: unknown[]) => mocks.requireRole(...args),
  toErrorResponse: (err: unknown) =>
    new Response(
      JSON.stringify({
        error: err instanceof Error ? err.message : 'Unauthorized',
      }),
      { status: 403 }
    ),
}));

vi.mock('@/lib/integrations/serpro/config', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/integrations/serpro/config')>();
  return {
    ...actual,
    getSerproConfigDiagnostic: () => ({
      configured: true,
      mode: 'receita_integra_2027',
      requiresCertificate: false,
      contrato: null,
      roleType: 'TERCEIROS',
      hasClientId: true,
      hasClientSecret: true,
      hasCnpjContribuinte: true,
      hasCertPfxBase64: false,
      hasCertPassword: false,
      hasPemFallback: false,
      pfxDecodedBytes: 0,
      tlsContextReady: true,
      tlsErrorCode: null,
      tlsErrorMessage: null,
      autorDocumentoMasked: '11.222.***/0001-81',
      cnpjContribuinteMasked: '11.222.***/0001-81',
      authUrl: 'https://api.receitafederal.gov.br/token',
      apiBaseUrl: 'https://api.receitafederal.gov.br/pgdasd2027/v1',
      serverRegion: 'gru1',
      missingVars: [],
    }),
    loadSerproConfigFromEnv: () => ({
      mode: 'receita_integra_2027',
      consumerKey: 'hidden-client-id',
      consumerSecret: 'hidden-client-secret',
      certPfxBase64: '',
      certPassword: '',
      autorPedidoDocumento: '11222333000181',
      cnpjContribuinte: '11222333000181',
      roleType: 'TERCEIROS',
      authUrl: 'https://api.receitafederal.gov.br/token',
      gatewayBaseUrl:
        'https://gateway.apiserpro.serpro.gov.br/integra-contador/v1',
      pgdas2027BaseUrl: 'https://api.receitafederal.gov.br/pgdasd2027/v1',
      requestTimeoutMs: 25000,
    }),
  };
});

vi.mock('@/lib/integrations/serpro/mtls-auth', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@/lib/integrations/serpro/mtls-auth')
    >();
  return {
    ...actual,
    SerproAuthService: class {
      authenticate = mocks.authenticate;
    },
  };
});

vi.mock('@/lib/integrations/serpro/pgdas-client', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@/lib/integrations/serpro/pgdas-client')
    >();
  return {
    ...actual,
    SerproPgdasClient: class {
      consultarDeclaracaoRecibo2027 = mocks.consultarDeclaracaoRecibo2027;
      calcularValoresDevidosSemTransmitir =
        mocks.calcularValoresDevidosSemTransmitir;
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

describe('Receita Integra / PGDAS-D 2027 Protected Next.js Route Handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireRole.mockResolvedValue({
      accountId: 'acc-1',
      userId: 'usr-admin',
      role: 'owner',
    });
  });

  it('uses nodejs runtime and enforces admin RBAC', async () => {
    expect(healthRuntime).toBe('nodejs');
    expect(pgdasRuntime).toBe('nodejs');

    mocks.requireRole.mockRejectedValueOnce(new Error('Forbidden'));
    const denied = await getHealth();
    expect(denied.status).toBe(403);

    const okDiag = await getHealth();
    expect(okDiag.status).toBe(200);
    const json = await okDiag.json();
    expect(json.configured).toBe(true);
    expect(json.mode).toBe('receita_integra_2027');
    expect(json.requiresCertificate).toBe(false);
  });

  it('validates OAuth2 token on POST /api/finance/serpro/health without leaking accessToken', async () => {
    mocks.authenticate.mockResolvedValueOnce({
      accessToken: 'raw-secret-rfb-token',
      jwtToken: 'raw-secret-rfb-token',
      tokenType: 'Bearer',
      expiresInSeconds: 3600,
      expiresAtMs: Date.now() + 3_600_000,
      expiresAtIso: '2026-12-30T04:00:00.000Z',
      fromCache: false,
    });

    const res = await postHealth(
      new Request('https://test.invalid/api/finance/serpro/health', {
        method: 'POST',
      })
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('raw-secret-rfb-token');
    const parsed = JSON.parse(text);
    expect(parsed.authenticated).toBe(true);
    expect(parsed.mode).toBe('receita_integra_2027');
  });

  it('queries CONSDECREC13 on GET /api/finance/serpro/pgdas?numeroDeclaracao=...', async () => {
    mocks.consultarDeclaracaoRecibo2027.mockResolvedValueOnce({
      httpStatus: 200,
      envelopeStatus: 200,
      mensagens: [{ codigo: 'Sucesso-PGDASD2027', texto: 'OK' }],
      parsedDados: { numeroDeclaracao: '11222333202701001' },
      responseId: 'req-2027',
    });

    const res = await getPgdas(
      new NextRequest(
        'https://test.invalid/api/finance/serpro/pgdas?numeroDeclaracao=11222333202701001'
      )
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.data).toMatchObject({ numeroDeclaracao: '11222333202701001' });
  });

  it('supports dry-run payload build and official calculation without transmission on POST /api/finance/serpro/pgdas', async () => {
    const dryRes = await postPgdas(
      new Request('https://test.invalid/api/finance/serpro/pgdas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'simular_declaracao',
          cnpj_contribuinte: '11222333000181',
          periodo_apuracao: '202701',
          receita_competencia_cents: 5000000,
          atividades: [
            { codigoAtividade: 1, receitaBrutaCents: 4200000 },
            {
              codigoAtividade: 1,
              receitaBrutaCents: 800000,
              pisCofinsMonofasico: true,
              icmsSubstituicaoTributaria: true,
            },
          ],
        }),
      })
    );
    expect(dryRes.status).toBe(200);
    const dryJson = await dryRes.json();
    expect(dryJson.ok).toBe(true);
    expect(dryJson.idSistema).toBe('PGDASD2027');

    mocks.calcularValoresDevidosSemTransmitir.mockResolvedValueOnce({
      httpStatus: 200,
      envelopeStatus: 200,
      mensagens: [{ codigo: 'Sucesso-PGDASD2027', texto: 'Cálculo concluído.' }],
      parsedDados: {
        valoresDevidos: [{ codigoTributo: 333333, valor: 215.4 }],
      },
      responseId: 'calc-1',
    });

    const calcRes = await postPgdas(
      new Request('https://test.invalid/api/finance/serpro/pgdas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'calcular_oficial_sem_transmitir',
          periodo_apuracao: '202701',
          receita_competencia_cents: 5000000,
          atividades: [{ codigoAtividade: 1, receitaBrutaCents: 5000000 }],
        }),
      })
    );
    expect(calcRes.status).toBe(200);
    const calcJson = await calcRes.json();
    expect(calcJson.transmitted).toBe(false);
    expect(calcJson.data.valoresDevidos[0].codigoTributo).toBe(333333);
    expect(mocks.transmitirDeclaracaoPgdas).not.toHaveBeenCalled();
  });
});
