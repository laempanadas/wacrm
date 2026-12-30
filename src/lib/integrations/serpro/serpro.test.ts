import { describe, expect, it, vi } from 'vitest';
import {
  getSerproConfigDiagnostic,
  isValidCnpj,
  loadSerproConfigFromEnv,
} from './config';
import {
  clearSerproTokenCache,
  createSerproTlsContext,
  SerproAuthService,
  type SerproTransportFn,
} from './mtls-auth';
import {
  resolvePgdasSistemaByPeriodo,
  SerproPgdasClient,
} from './pgdas-client';
import { SerproError } from './types';

// Certificado autoassinado 100% fictício gerado apenas para testes locais/CI (CN=FICTICIA TESTE LTDA:11222333000181)
const DUMMY_TEST_PFX_BASE64 =
  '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';

function makeDummyEnv(overrides?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    SERPRO_CONTRATO: '325003',
    SERPRO_CONSUMER_KEY: 'dummy-consumer-key',
    SERPRO_CONSUMER_SECRET: 'dummy-consumer-secret',
    SERPRO_CERT_PFX_BASE64: DUMMY_TEST_PFX_BASE64,
    SERPRO_CERT_PASSWORD: 'dummy-test-pass',
    SERPRO_CNPJ_CONTRATANTE: '11.222.333/0001-81',
    ...overrides,
  };
}

describe('SERPRO Integra Contador Config, Security & OpenSSL 3 mTLS', () => {
  it('validates CNPJs, loads server-only config, sanitizes Base64 whitespace and blocks NEXT_PUBLIC_SERPRO_* leaks', () => {
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11.111.111/1111-11')).toBe(false);

    const cfg = loadSerproConfigFromEnv(
      makeDummyEnv({
        SERPRO_CERT_PFX_BASE64: `  ${DUMMY_TEST_PFX_BASE64.slice(0, 40)}\r\n${DUMMY_TEST_PFX_BASE64.slice(40)}  `,
      })
    );
    expect(cfg.contrato).toBe('325003');
    expect(cfg.cnpjContratante).toBe('11222333000181');
    expect(cfg.cnpjContribuinte).toBe('11222333000181');
    expect(cfg.certPfxBase64).toBe(DUMMY_TEST_PFX_BASE64);

    // Deve rejeitar imediatamente se alguém criar NEXT_PUBLIC_SERPRO_*
    expect(() =>
      loadSerproConfigFromEnv(
        makeDummyEnv({
          NEXT_PUBLIC_SERPRO_CONSUMER_SECRET: 'leaked-secret',
        })
      )
    ).toThrow(SerproError);
  });

  it('builds a real OpenSSL 3 TLS SecureContext from Base64 PFX and never leaks secrets in diagnostics', () => {
    const env = makeDummyEnv();
    const cfg = loadSerproConfigFromEnv(env);
    const ctx = createSerproTlsContext(cfg);
    expect(ctx).toBeTruthy();

    const diag = getSerproConfigDiagnostic(env);
    expect(diag.configured).toBe(true);
    expect(diag.tlsContextReady).toBe(true);
    expect(diag.contrato).toBe('325003');
    const serialized = JSON.stringify(diag);
    expect(serialized).not.toContain('dummy-consumer-secret');
    expect(serialized).not.toContain('dummy-test-pass');
    expect(serialized).not.toContain(DUMMY_TEST_PFX_BASE64.slice(0, 24));

    // Senha errada do PFX deve mapear para INVALID_CERT_PASSWORD
    const wrongPassCfg = loadSerproConfigFromEnv(
      makeDummyEnv({ SERPRO_CERT_PASSWORD: 'wrong-password' })
    );
    expect(() => createSerproTlsContext(wrongPassCfg)).toThrowError(
      expect.objectContaining({ code: 'INVALID_CERT_PASSWORD' })
    );
  });
});

describe('SERPRO OAuth2 + mTLS Token Cache & PGDAS-D / PGDAS-D 2027 Client', () => {
  it('authenticates via mTLS Basic Auth + Role-Type TERCEIROS, caches access_token + jwt_token, and executes PGDAS-D 2027 operations', async () => {
    clearSerproTokenCache();
    const cfg = loadSerproConfigFromEnv(makeDummyEnv());

    const calls: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
    }> = [];

    const mockTransport: SerproTransportFn = vi.fn(async (req) => {
      calls.push({
        url: req.url,
        method: req.method,
        headers: req.headers,
        body: req.body,
      });

      if (req.url.endsWith('/authenticate')) {
        expect(req.headers['Role-Type']).toBe('TERCEIROS');
        expect(req.headers.Authorization).toBe(
          `Basic ${Buffer.from('dummy-consumer-key:dummy-consumer-secret').toString('base64')}`
        );
        expect(req.body).toBe('grant_type=client_credentials');
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          bodyText: JSON.stringify({
            access_token: 'serpro-bearer-tok-1',
            jwt_token: 'serpro-jwt-ctx-1',
            token_type: 'Bearer',
            expires_in: 1800,
          }),
        };
      }

      if (req.url.endsWith('/Consultar')) {
        expect(req.headers.Authorization).toBe('Bearer serpro-bearer-tok-1');
        expect(req.headers.jwt_token).toBe('serpro-jwt-ctx-1');
        const parsedReq = JSON.parse(req.body ?? '{}');
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          bodyText: JSON.stringify({
            status: 200,
            mensagens: [{ codigo: 'Sucesso', texto: 'Requisição efetuada com sucesso.' }],
            dados: JSON.stringify({
              sistemaAcionado: parsedReq.pedidoDados.idSistema,
              servicoAcionado: parsedReq.pedidoDados.idServico,
              declaracoes: [{ pa: '202701', situacao: 'TRANSMITIDA' }],
            }),
          }),
        };
      }

      if (req.url.endsWith('/Declarar')) {
        const parsedReq = JSON.parse(req.body ?? '{}');
        const innerDados = JSON.parse(parsedReq.pedidoDados.dados);
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          bodyText: JSON.stringify({
            status: 200,
            mensagens: [{ codigo: 'Sucesso', texto: 'Declaração transmitida.' }],
            dados: JSON.stringify({
              pa: innerDados.pa,
              numeroRecibo: 'REC-2027-0001',
              valorTotalDas: 1420.55,
            }),
          }),
        };
      }

      return { status: 404, headers: {}, bodyText: '{}' };
    });

    const authService = new SerproAuthService(cfg, { transport: mockTransport });
    const tok1 = await authService.authenticate();
    expect(tok1.fromCache).toBe(false);
    expect(tok1.accessToken).toBe('serpro-bearer-tok-1');
    expect(tok1.jwtToken).toBe('serpro-jwt-ctx-1');

    // Segunda chamada deve reutilizar cache em memória sem bater novamente em /authenticate
    const tok2 = await authService.authenticate();
    expect(tok2.fromCache).toBe(true);
    expect(calls.filter((c) => c.url.endsWith('/authenticate'))).toHaveLength(1);

    // Roteamento automático de versão do sistema PGDAS-D vs PGDAS-D 2027
    expect(resolvePgdasSistemaByPeriodo('202612')).toBe('PGDASD');
    expect(resolvePgdasSistemaByPeriodo('202701')).toBe('PGDASD2027');

    const client = new SerproPgdasClient(cfg, {
      authService,
      transport: mockTransport,
    });

    const consulta2027 = await client.consultarDeclaracoes({
      periodoApuracao: '202701',
    });
    expect(consulta2027.parsedDados).toMatchObject({
      sistemaAcionado: 'PGDASD2027',
      servicoAcionado: 'CONSDECLARACAO13',
    });

    // Em 2027 o Regime de Caixa foi extinto: deve rejeitar CAIXA antes de chamar o SERPRO
    await expect(
      client.transmitirDeclaracaoPgdas({
        periodoApuracao: '202701',
        regimeApuracao: 'CAIXA' as 'COMPETENCIA',
        receitaPaCompetenciaCents: 4500000,
        atividades: [{ codigoAtividade: '01', receitaBrutaCents: 4500000 }],
        confirmarTransmissaoOficial: true,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    // Deve exigir confirmarTransmissaoOficial: true para evitar transmissão acidental
    await expect(
      client.transmitirDeclaracaoPgdas({
        periodoApuracao: '202701',
        regimeApuracao: 'COMPETENCIA',
        receitaPaCompetenciaCents: 4500000,
        atividades: [{ codigoAtividade: '01', receitaBrutaCents: 4500000 }],
        confirmarTransmissaoOficial: false,
      })
    ).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });

    // Transmissão válida PGDASD2027 em regime de competência
    const declarada = await client.transmitirDeclaracaoPgdas({
      periodoApuracao: '202701',
      regimeApuracao: 'COMPETENCIA',
      receitaPaCompetenciaCents: 4500000,
      atividades: [
        {
          codigoAtividade: '01',
          receitaBrutaCents: 3800000,
        },
        {
          codigoAtividade: '02',
          receitaBrutaCents: 700000,
          pisCofinsMonofasico: true,
          icmsSubstituicaoTributaria: true,
        },
      ],
      confirmarTransmissaoOficial: true,
    });
    expect(declarada.parsedDados).toMatchObject({
      pa: '202701',
      numeroRecibo: 'REC-2027-0001',
    });

    // Garante que apenas 1 única chamada de /authenticate foi feita para toda a sessão
    expect(calls.filter((c) => c.url.endsWith('/authenticate'))).toHaveLength(1);
  });
});
