import { describe, expect, it, vi } from 'vitest';
import {
  getSerproConfigDiagnostic,
  isValidCnpj,
  loadSerproConfigFromEnv,
} from './config';
import {
  clearSerproTokenCache,
  SerproAuthService,
  type SerproTransportFn,
} from './mtls-auth';
import {
  resolvePgdasSistemaByPeriodo,
  SerproPgdasClient,
} from './pgdas-client';
import {
  PGDAS2027_ATIVIDADES,
  PGDAS2027_QUALIFICACOES,
  PGDAS2027_TRIBUTOS,
  SerproError,
} from './types';

function makeReceitaIntegraEnv(
  overrides?: Record<string, string | undefined>
): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    RECEITA_INTEGRA_CLIENT_ID: 'dummy-ri-client-id',
    RECEITA_INTEGRA_CLIENT_SECRET: 'dummy-ri-client-secret',
    RECEITA_INTEGRA_CNPJ: '11.222.333/0001-81',
    ...overrides,
  };
}

describe('Receita Integra — PGDAS-D 2027 (OAuth 2.0 puro sem .pfx)', () => {
  it('loads Receita Integra config without requiring any .pfx certificate and blocks NEXT_PUBLIC_* leaks', () => {
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11.111.111/1111-11')).toBe(false);

    const cfg = loadSerproConfigFromEnv(makeReceitaIntegraEnv());
    expect(cfg.mode).toBe('receita_integra_2027');
    expect(cfg.authUrl).toBe('https://api.receitafederal.gov.br/token');
    expect(cfg.pgdas2027BaseUrl).toBe(
      'https://api.receitafederal.gov.br/pgdasd2027/v1'
    );
    expect(cfg.cnpjContribuinte).toBe('11222333000181');

    // Também aceita fallback se o usuário salvou nas variáveis SERPRO_CONSUMER_KEY/SECRET sem .pfx!
    const fallbackCfg = loadSerproConfigFromEnv({
      NODE_ENV: 'test',
      SERPRO_CONSUMER_KEY: 'saved-as-serpro-key',
      SERPRO_CONSUMER_SECRET: 'saved-as-serpro-secret',
      SERPRO_CNPJ_CONTRATANTE: '11222333000181',
    });
    expect(fallbackCfg.mode).toBe('receita_integra_2027');
    expect(fallbackCfg.consumerKey).toBe('saved-as-serpro-key');

    const diag = getSerproConfigDiagnostic(makeReceitaIntegraEnv());
    expect(diag.configured).toBe(true);
    expect(diag.requiresCertificate).toBe(false);
    expect(diag.tlsContextReady).toBe(true);
    expect(JSON.stringify(diag)).not.toContain('dummy-ri-client-secret');

    expect(() =>
      loadSerproConfigFromEnv(
        makeReceitaIntegraEnv({
          NEXT_PUBLIC_RECEITA_INTEGRA_CLIENT_SECRET: 'leaked',
        })
      )
    ).toThrow(SerproError);
  });

  it('authenticates against api.receitafederal.gov.br/token (1h cache) and executes /consultar-declaracao-recibo, /entregar-declaracao (simulação & transmissão) and /gerar-das', async () => {
    clearSerproTokenCache();
    const cfg = loadSerproConfigFromEnv(makeReceitaIntegraEnv());

    const calls: Array<{
      url: string;
      headers: Record<string, string>;
      body?: string;
    }> = [];

    const mockTransport: SerproTransportFn = vi.fn(async (req) => {
      calls.push({ url: req.url, headers: req.headers, body: req.body });

      if (req.url === 'https://api.receitafederal.gov.br/token') {
        expect(req.headers['Content-Type']).toBe(
          'application/x-www-form-urlencoded'
        );
        expect(req.body).toContain('grant_type=client_credentials');
        expect(req.body).toContain('client_id=dummy-ri-client-id');
        expect(req.body).toContain('client_secret=dummy-ri-client-secret');
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          bodyText: JSON.stringify({
            access_token: 'rfb-bearer-2027-tok',
            token_type: 'Bearer',
            expires_in: 3600,
          }),
        };
      }

      if (
        req.url ===
        'https://api.receitafederal.gov.br/pgdasd2027/v1/consultar-declaracao-recibo'
      ) {
        expect(req.headers.Authorization).toBe('Bearer rfb-bearer-2027-tok');
        const envBody = JSON.parse(req.body ?? '{}');
        expect(envBody.contratante).toBeUndefined();
        expect(envBody.pedidoDados).toMatchObject({
          idSistema: 'PGDASD2027',
          idServico: 'CONSDECREC13',
          versaoSistema: '1.0',
        });
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          bodyText: JSON.stringify({
            status: 200,
            mensagens: [
              {
                codigo: 'Sucesso-PGDASD2027',
                texto: 'Requisição efetuada com sucesso.',
              },
            ],
            dados: JSON.stringify({
              numeroDeclaracao: '11222333202701001',
              recibo: {
                nomeArquivo: 'PGDASD2027-RECIBO-11222333202701001.pdf',
                pdf: 'JVBERi0xLjU=',
              },
            }),
          }),
        };
      }

      if (
        req.url ===
        'https://api.receitafederal.gov.br/pgdasd2027/v1/entregar-declaracao'
      ) {
        const envBody = JSON.parse(req.body ?? '{}');
        const inner = JSON.parse(envBody.pedidoDados.dados);
        expect(inner.pa).toBe(202701);
        expect(inner.declaracao.atividades[0].idAtividade).toBe(
          PGDAS2027_ATIVIDADES.ANEXO_I_COMERCIO_OU_PRODUCAO_PROPRIA
        );

        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          bodyText: JSON.stringify({
            status: 200,
            mensagens: [
              {
                codigo: 'Sucesso-PGDASD2027',
                texto: 'Requisição efetuada com sucesso.',
              },
            ],
            dados: JSON.stringify({
              idDeclaracao: inner.indicadorTransmissao
                ? '11222333202701001'
                : null,
              valoresDevidos: [
                { codigoTributo: PGDAS2027_TRIBUTOS.IRPJ, valor: 120.5 },
                { codigoTributo: PGDAS2027_TRIBUTOS.ICMS, valor: 450.0 },
                { codigoTributo: PGDAS2027_TRIBUTOS.CBS, valor: 310.25 },
                { codigoTributo: PGDAS2027_TRIBUTOS.IBS, valor: 95.1 },
              ],
            }),
          }),
        };
      }

      if (
        req.url === 'https://api.receitafederal.gov.br/pgdasd2027/v1/gerar-das'
      ) {
        const envBody = JSON.parse(req.body ?? '{}');
        expect(envBody.pedidoDados.idServico).toBe('GERARDAS12');
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          bodyText: JSON.stringify({
            status: '200',
            dados: JSON.stringify([
              {
                pdf: 'JVBERi0xLjQ=',
                cnpjCompleto: '11222333000181',
                detalhamento: {
                  periodoApuracao: '202701',
                  numeroDocumento: '07202701000012345',
                  dataVencimento: '20270220',
                  valores: {
                    principal: 975.85,
                    multa: 0,
                    juros: 0,
                    total: 975.85,
                  },
                },
              },
            ]),
          }),
        };
      }

      return { status: 404, headers: {}, bodyText: '{}' };
    });

    const authService = new SerproAuthService(cfg, {
      transport: mockTransport,
    });
    const t1 = await authService.authenticate();
    const t2 = await authService.authenticate();
    expect(t1.fromCache).toBe(false);
    expect(t2.fromCache).toBe(true);
    expect(
      calls.filter((c) => c.url === 'https://api.receitafederal.gov.br/token')
    ).toHaveLength(1);

    expect(resolvePgdasSistemaByPeriodo('202701')).toBe('PGDASD2027');

    const client = new SerproPgdasClient(cfg, {
      authService,
      transport: mockTransport,
    });

    // 1. Consulta Declaração/Recibo (CONSDECREC13)
    const reciboRes = await client.consultarDeclaracaoRecibo2027({
      numeroDeclaracao: '11222333202701001',
    });
    expect(reciboRes.parsedDados).toMatchObject({
      numeroDeclaracao: '11222333202701001',
    });

    // 2. Cálculo oficial na Receita SEM transmitir (indicadorTransmissao = false)
    const calcSemTransmitir = await client.calcularValoresDevidosSemTransmitir({
      periodoApuracao: '202701',
      receitaPaCompetenciaCents: 4500000,
      atividades: [
        {
          codigoAtividade: 1, // Empanadas / Produção própria Anexo I
          receitaBrutaCents: 3800000,
        },
        {
          codigoAtividade: 1, // Bebidas Monofásicas + ICMS-ST Anexo I
          receitaBrutaCents: 700000,
          pisCofinsMonofasico: true,
          icmsSubstituicaoTributaria: true,
        },
      ],
      folhaSalarios12Meses: [{ periodo: '202701', valorFolhaCents: 500000 }],
    });
    expect(calcSemTransmitir.parsedDados).toMatchObject({
      idDeclaracao: null,
    });

    // Verifica que as qualificações 9 (ST) e 11 (Monofásica) foram mapeadas no formato oficial 2027
    const entregarCall = calls.find((c) =>
      c.url.endsWith('/entregar-declaracao')
    );
    const sentInner = JSON.parse(
      JSON.parse(entregarCall!.body!).pedidoDados.dados
    );
    expect(sentInner.indicadorTransmissao).toBe(false);
    expect(
      sentInner.declaracao.atividades[0].receitasAtividade[1]
        .qualificacoesTributarias
    ).toEqual(
      expect.arrayContaining([
        {
          codigoTributo: PGDAS2027_TRIBUTOS.ICMS,
          id: PGDAS2027_QUALIFICACOES.SUBSTITUICAO_TRIBUTARIA,
        },
        {
          codigoTributo: PGDAS2027_TRIBUTOS.CBS,
          id: PGDAS2027_QUALIFICACOES.TRIBUTACAO_MONOFASICA,
        },
      ])
    );

    // 3. Bloqueio de segurança se tentar transmitir sem confirmarTransmissaoOficial: true
    await expect(
      client.transmitirDeclaracaoPgdas({
        periodoApuracao: '202701',
        receitaPaCompetenciaCents: 4500000,
        atividades: [{ codigoAtividade: 1, receitaBrutaCents: 4500000 }],
        confirmarTransmissaoOficial: false,
      })
    ).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });

    // 4. Gerar DAS (GERARDAS12)
    const dasRes = await client.gerarDas({
      periodoApuracao: '202701',
      confirmarEmissaoOficial: true,
    });
    expect(Array.isArray(dasRes.parsedDados)).toBe(true);
  });
});
