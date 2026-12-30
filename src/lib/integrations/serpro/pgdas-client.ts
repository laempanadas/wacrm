// ============================================================
// Receita Integra — Cliente Oficial PGDAS-D 2027 (`api.receitafederal.gov.br/pgdasd2027/v1`)
// + Compatibilidade Legada SERPRO Integra Contador (`PA <= 202612`)
//
// Endpoints Oficiais PGDAS-D 2027 (Receita Integra):
//   - POST /consultar-declaracao-recibo (PGDASD2027 / CONSDECREC13 / 1.0)
//   - POST /entregar-declaracao         (PGDASD2027 / TRANSDECLARACAO11 / 1.0)
//   - POST /gerar-das                   (PGDASD2027 / GERARDAS12 / 1.0)
// ============================================================

import { isValidCnpj, isValidCpf, onlyDigits } from './config';
import {
  defaultHttpsTransport,
  SerproAuthService,
  type SerproTransportFn,
} from './mtls-auth';
import {
  assertServerOnlySerpro,
  PGDAS2027_ATIVIDADES,
  PGDAS2027_QUALIFICACOES,
  PGDAS2027_TRIBUTOS,
  SerproError,
  type Pgdas2027QualificacaoTributaria,
  type PgdasConsultarDeclaracaoReciboInput,
  type PgdasConsultarDeclaracoesInput,
  type PgdasGerarDasInput,
  type PgdasTransmitirDeclaracaoInput,
  type ReceitaIntegraRequestEnvelope,
  type SerproActorDocumento,
  type SerproEnvConfig,
  type SerproIntegraRequestEnvelope,
  type SerproIntegraResponseResult,
  type SerproMensagemDto,
  type SerproOperationVerb,
  type SerproPedidoDadosInput,
} from './types';

export const PGDAS_SERVICE_IDS = {
  /** Oficial PGDAS-D 2027 (/consultar-declaracao-recibo) */
  CONSULTAR_DECLARACAO_RECIBO_2027: 'CONSDECREC13',
  /** Oficial PGDAS-D 2027 (/entregar-declaracao) */
  ENTREGAR_DECLARACAO_2027: 'TRANSDECLARACAO11',
  /** Oficial PGDAS-D 2027 (/gerar-das) */
  GERAR_DAS_2027: 'GERARDAS12',
  /** Legado PGDAS-D <= 2026 (Integra Contador) */
  CONSULTAR_DECLARACOES_LEGADO: 'CONSDECLARACAO13',
  CONSULTAR_EXTRATO_DAS_LEGADO: 'CONSEXTRATO16',
} as const;

export const PGDAS2027_ENDPOINTS = {
  CONSULTAR_DECLARACAO_RECIBO: '/consultar-declaracao-recibo',
  ENTREGAR_DECLARACAO: '/entregar-declaracao',
  GERAR_DAS: '/gerar-das',
} as const;

export function isValidPeriodoApuracao(pa: string): boolean {
  return /^20\d{2}(0[1-9]|1[0-2])$/.test(pa.trim());
}

export function resolvePgdasSistemaByPeriodo(
  periodoApuracao: string
): 'PGDASD' | 'PGDASD2027' {
  const pa = periodoApuracao.trim();
  if (!isValidPeriodoApuracao(pa)) {
    throw new SerproError(
      `Período de Apuração inválido ("${periodoApuracao}"). Utilize o formato AAAAMM (ex: "202701").`,
      'VALIDATION_ERROR',
      { httpStatus: 400 }
    );
  }
  return pa >= '202701' ? 'PGDASD2027' : 'PGDASD';
}

function centsToDecimalNumber(cents: number): number {
  if (!Number.isFinite(cents) || cents < 0) {
    throw new SerproError(
      `Valor monetário inválido em centavos (${cents}). Deve ser inteiro não-negativo.`,
      'VALIDATION_ERROR',
      { httpStatus: 400 }
    );
  }
  return Number((Math.round(cents) / 100).toFixed(2));
}

function buildContribuintePjActor(cnpjRaw: string): SerproActorDocumento {
  const digits = onlyDigits(cnpjRaw);
  if (!isValidCnpj(digits)) {
    throw new SerproError(
      'CNPJ do contribuinte ausente ou inválido. No PGDAS-D 2027 o contribuinte deve ser Pessoa Jurídica (CNPJ válido de 14 dígitos em RECEITA_INTEGRA_CNPJ).',
      'INVALID_CNPJ',
      { httpStatus: 400 }
    );
  }
  return { numero: digits, tipo: 2 };
}

function buildAutorActor(
  docRaw: string,
  fallbackCnpj: string
): SerproActorDocumento {
  const digits = onlyDigits(docRaw) || onlyDigits(fallbackCnpj);
  if (isValidCnpj(digits)) {
    return { numero: digits, tipo: 2 };
  }
  if (isValidCpf(digits)) {
    return { numero: digits, tipo: 1 };
  }
  throw new SerproError(
    'Documento do Autor do Pedido inválido (informe um CPF de 11 dígitos ou CNPJ de 14 dígitos válido).',
    'INVALID_DOCUMENTO_AUTOR',
    { httpStatus: 400 }
  );
}

/**
 * Monta o payload oficial de `TRANSDECLARACAO11` exatamente conforme a especificação de
 * `https://docs-integrarfb.estaleiro.serpro.gov.br/servicos/simples-nacional/pgdasd2027/servicos/entregar_declaracao/`
 */
export function buildPgdasDeclaracaoPayload(
  input: PgdasTransmitirDeclaracaoInput,
  defaultCnpjContribuinte?: string
): {
  idSistema: 'PGDASD' | 'PGDASD2027';
  idServico: string;
  cnpjContribuinte: string;
  dadosObj: Record<string, unknown>;
} {
  const paStr = input.periodoApuracao.trim();
  const idSistema = resolvePgdasSistemaByPeriodo(paStr);
  const paNumber = Number(paStr);
  const regime = input.regimeApuracao ?? 'COMPETENCIA';

  if (idSistema === 'PGDASD2027' && regime !== 'COMPETENCIA') {
    throw new SerproError(
      'No PGDAS-D 2027 (PA >= 202701) o Regime de Caixa foi extinto: toda apuração ocorre exclusivamente pelo Regime de Competência.',
      'VALIDATION_ERROR',
      { httpStatus: 400 }
    );
  }

  if (!Array.isArray(input.atividades) || input.atividades.length === 0) {
    throw new SerproError(
      'Informe ao menos uma atividade econômica com receita bruta para apuração do PGDAS-D 2027.',
      'VALIDATION_ERROR',
      { httpStatus: 400 }
    );
  }

  const cnpj = onlyDigits(input.cnpjContribuinte ?? defaultCnpjContribuinte);
  if (!isValidCnpj(cnpj)) {
    throw new SerproError(
      'CNPJ do contribuinte inválido ou não configurado (defina RECEITA_INTEGRA_CNPJ ou informe cnpj_contribuinte).',
      'INVALID_CNPJ',
      { httpStatus: 400 }
    );
  }

  const sumAtividadesCents = input.atividades.reduce(
    (acc, item) => acc + Math.round(item.receitaBrutaCents),
    0
  );
  const expectedTotalCents =
    Math.round(input.receitaPaCompetenciaCents) +
    Math.round(input.receitaMercadoExternoCents ?? 0);

  if (Math.abs(sumAtividadesCents - expectedTotalCents) > 1) {
    throw new SerproError(
      `Soma das atividades (R$ ${centsToDecimalNumber(sumAtividadesCents).toFixed(2)}) diverge da receita total do PA (R$ ${centsToDecimalNumber(expectedTotalCents).toFixed(2)}).`,
      'VALIDATION_ERROR',
      { httpStatus: 400 }
    );
  }

  // Agrupa parcelas de mesmo (idAtividade + mercadoExterno) no formato oficial Atividade -> receitasAtividade[]
  const groupedActivities = new Map<
    string,
    {
      idAtividade: number;
      mercadoExterno: boolean;
      valorAtividadeCents: number;
      receitasAtividade: Array<Record<string, unknown>>;
    }
  >();

  for (const ativ of input.atividades) {
    const parsedId = Number(String(ativ.codigoAtividade).trim());
    const idAtividade =
      Number.isFinite(parsedId) && parsedId >= 1 && parsedId <= 14
        ? Math.trunc(parsedId)
        : PGDAS2027_ATIVIDADES.ANEXO_I_COMERCIO_OU_PRODUCAO_PROPRIA;
    const mercadoExterno = Boolean(ativ.mercadoExterno);
    const key = `${idAtividade}:${mercadoExterno ? 'EXT' : 'INT'}`;

    const qualificacoes: Pgdas2027QualificacaoTributaria[] = [
      ...(ativ.qualificacoesTributarias ?? []),
    ];
    if (
      ativ.icmsSubstituicaoTributaria &&
      !qualificacoes.some(
        (q) =>
          q.codigoTributo === PGDAS2027_TRIBUTOS.ICMS &&
          q.id === PGDAS2027_QUALIFICACOES.SUBSTITUICAO_TRIBUTARIA
      )
    ) {
      qualificacoes.push({
        codigoTributo: PGDAS2027_TRIBUTOS.ICMS,
        id: PGDAS2027_QUALIFICACOES.SUBSTITUICAO_TRIBUTARIA,
      });
    }
    if (
      ativ.pisCofinsMonofasico &&
      !qualificacoes.some(
        (q) => q.id === PGDAS2027_QUALIFICACOES.TRIBUTACAO_MONOFASICA
      )
    ) {
      qualificacoes.push({
        codigoTributo: PGDAS2027_TRIBUTOS.CBS,
        id: PGDAS2027_QUALIFICACOES.TRIBUTACAO_MONOFASICA,
      });
    }

    const existing = groupedActivities.get(key) ?? {
      idAtividade,
      mercadoExterno,
      valorAtividadeCents: 0,
      receitasAtividade: [],
    };
    existing.valorAtividadeCents += Math.round(ativ.receitaBrutaCents);
    existing.receitasAtividade.push({
      estabelecimento: cnpj,
      codigoMunicipio: ativ.codigoMunicipio?.trim() || null,
      uf: ativ.uf?.trim().toUpperCase() || null,
      exigibilidadesSuspensas: null,
      qualificacoesTributarias: qualificacoes,
      reducoes:
        ativ.reducoes && ativ.reducoes.length > 0 ? ativ.reducoes : null,
      reducoesCestaBasica: null,
      valor: centsToDecimalNumber(ativ.receitaBrutaCents),
    });
    groupedActivities.set(key, existing);
  }

  const shouldTransmit = input.indicadorTransmissao !== false;
  const valoresComparacao = input.valoresParaComparacao ?? [];
  const shouldCompare =
    input.indicadorComparacao !== undefined
      ? Boolean(input.indicadorComparacao)
      : valoresComparacao.length > 0;

  const dadosObj: Record<string, unknown> = {
    cnpjCompleto: cnpj,
    pa: paNumber,
    declaracao: {
      tipoDeclaracao: input.retificadora ? 2 : 1,
      naoOptante: null,
      receitaPaMercadoExterno: centsToDecimalNumber(
        input.receitaMercadoExternoCents ?? 0
      ),
      receitaPaMercadoInterno: centsToDecimalNumber(
        input.receitaPaCompetenciaCents
      ),
      valorFixoIcms:
        input.valorFixoIcmsCents !== undefined &&
        input.valorFixoIcmsCents !== null &&
        input.valorFixoIcmsCents > 0
          ? centsToDecimalNumber(input.valorFixoIcmsCents)
          : null,
      valorFixoIss:
        input.valorFixoIssCents !== undefined &&
        input.valorFixoIssCents !== null &&
        input.valorFixoIssCents > 0
          ? centsToDecimalNumber(input.valorFixoIssCents)
          : null,
      ...(input.receitasBrutasAnteriores &&
      input.receitasBrutasAnteriores.length > 0
        ? {
            receitasBrutasAnteriores: input.receitasBrutasAnteriores.map(
              (r) => ({
                pa: Number(r.periodo.trim()),
                valorInterno: centsToDecimalNumber(r.valorInternoCents),
                valorExterno: centsToDecimalNumber(r.valorExternoCents ?? 0),
              })
            ),
          }
        : {}),
      atividades: Array.from(groupedActivities.values()).map((g) => ({
        idAtividade: g.idAtividade,
        valorAtividade: centsToDecimalNumber(g.valorAtividadeCents),
        mercadoExterno: g.mercadoExterno,
        receitasAtividade: g.receitasAtividade,
      })),
      folhasSalario: (input.folhaSalarios12Meses ?? []).map((f) => ({
        pa: Number(f.periodo.trim()),
        valor: centsToDecimalNumber(f.valorFolhaCents),
      })),
    },
    indicadorComparacao: shouldCompare,
    indicadorTransmissao: shouldTransmit,
    ...(valoresComparacao.length > 0
      ? { valoresParaComparacao: valoresComparacao }
      : {}),
  };

  return {
    idSistema,
    idServico:
      input.idServicoOverride?.trim() ||
      PGDAS_SERVICE_IDS.ENTREGAR_DECLARACAO_2027,
    cnpjContribuinte: cnpj,
    dadosObj,
  };
}

export interface SerproPgdasClientOptions {
  authService?: SerproAuthService;
  transport?: SerproTransportFn;
}

export class SerproPgdasClient {
  private readonly config: SerproEnvConfig;
  private readonly authService: SerproAuthService;
  private readonly transport: SerproTransportFn;

  constructor(config: SerproEnvConfig, options?: SerproPgdasClientOptions) {
    assertServerOnlySerpro();
    this.config = config;
    this.transport = options?.transport ?? defaultHttpsTransport;
    this.authService =
      options?.authService ??
      new SerproAuthService(config, { transport: this.transport });
  }

  private async sendEnvelopeRequest<TDados = unknown>(
    fullUrl: string,
    params: {
      cnpjContribuinte?: string;
      autorPedidoDocumento?: string;
      cnpjContratante?: string;
      includeContratanteBlock: boolean;
      includeLegacyJwtHeader: boolean;
      pedidoDados: SerproPedidoDadosInput;
    }
  ): Promise<SerproIntegraResponseResult<TDados>> {
    const contribuinte = buildContribuintePjActor(
      params.cnpjContribuinte ??
        this.config.cnpjContribuinte ??
        this.config.cnpjContratante ??
        ''
    );
    const autorPedidoDados = buildAutorActor(
      params.autorPedidoDocumento ?? this.config.autorPedidoDocumento ?? '',
      contribuinte.numero
    );

    const serializedDados =
      typeof params.pedidoDados.dados === 'string'
        ? params.pedidoDados.dados
        : JSON.stringify(params.pedidoDados.dados);

    const baseEnvelope: ReceitaIntegraRequestEnvelope = {
      autorPedidoDados,
      contribuinte,
      pedidoDados: {
        idSistema: params.pedidoDados.idSistema,
        idServico: params.pedidoDados.idServico,
        versaoSistema: params.pedidoDados.versaoSistema ?? '1.0',
        dados: serializedDados,
      },
    };

    const envelope:
      | ReceitaIntegraRequestEnvelope
      | SerproIntegraRequestEnvelope = params.includeContratanteBlock
      ? {
          contratante: buildContribuintePjActor(
            params.cnpjContratante ??
              this.config.cnpjContratante ??
              contribuinte.numero
          ),
          ...baseEnvelope,
        }
      : baseEnvelope;

    const bodyString = JSON.stringify(envelope);
    let tokenBundle = await this.authService.authenticate();

    for (let attempt = 0; attempt < 2; attempt++) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${tokenBundle.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (params.includeLegacyJwtHeader) {
        headers.jwt_token = tokenBundle.jwtToken;
      }

      const res = await this.transport({
        url: fullUrl,
        method: 'POST',
        headers,
        body: bodyString,
        timeoutMs: this.config.requestTimeoutMs,
        agent: this.authService.getOrCreateAgent(),
      });

      if (res.status === 401 && attempt === 0) {
        tokenBundle = await this.authService.authenticate({
          forceRefresh: true,
        });
        continue;
      }

      let rawObj: Record<string, unknown> = {};
      try {
        rawObj = res.bodyText.trim()
          ? (JSON.parse(res.bodyText) as Record<string, unknown>)
          : {};
      } catch {
        if (res.status >= 400) {
          throw new SerproError(
            `Erro HTTP ${res.status} na API da Receita Federal (${params.pedidoDados.idSistema}/${params.pedidoDados.idServico}).`,
            'UPSTREAM_ERROR',
            { httpStatus: res.status }
          );
        }
      }

      const mensagens: SerproMensagemDto[] = Array.isArray(rawObj.mensagens)
        ? rawObj.mensagens
            .filter(
              (m): m is Record<string, unknown> =>
                Boolean(m && typeof m === 'object')
            )
            .map((m) => ({
              codigo: String(m.codigo ?? ''),
              texto: String(m.texto ?? ''),
            }))
        : [];

      const responseId =
        typeof rawObj.responseId === 'string'
          ? rawObj.responseId
          : typeof res.headers['response-id'] === 'string'
            ? res.headers['response-id']
            : null;
      const etag =
        typeof res.headers.etag === 'string' ? res.headers.etag : null;
      const envelopeStatus = Number(rawObj.status ?? res.status) || res.status;

      if (res.status < 200 || res.status >= 300 || envelopeStatus >= 400) {
        const rawMessage =
          typeof rawObj.message === 'string' ? rawObj.message : '';
        if (
          res.status === 404 &&
          /no Route matched with those values/i.test(rawMessage)
        ) {
          throw new SerproError(
            'A Receita Federal ainda não ativou a rota /pgdasd2027/v1 no gateway oficial (HTTP 404 no Kong da RFB). Conforme a documentação do Receita Integra, a liberação dos serviços do PGDAS-D 2027 está prevista para Janeiro/2027 (competência 202701). Suas chaves OAuth 2.0 já estão válidas e prontas!',
            'UPSTREAM_ERROR',
            { httpStatus: 503, responseId }
          );
        }

        const msgSummary =
          mensagens.map((m) => `[${m.codigo}] ${m.texto}`).join(' | ') ||
          rawMessage ||
          `HTTP ${res.status}`;
        throw new SerproError(
          `Receita Federal recusou ${params.pedidoDados.idSistema}/${params.pedidoDados.idServico}: ${msgSummary.slice(0, 320)}`,
          'UPSTREAM_ERROR',
          {
            httpStatus: envelopeStatus >= 400 ? envelopeStatus : res.status,
            serproMessages: mensagens,
            responseId,
          }
        );
      }

      const rawDadosText =
        typeof rawObj.dados === 'string'
          ? rawObj.dados
          : rawObj.dados && typeof rawObj.dados === 'object'
            ? JSON.stringify(rawObj.dados)
            : null;

      let parsedDados: TDados | null = null;
      if (rawDadosText && rawDadosText.trim()) {
        try {
          parsedDados = JSON.parse(rawDadosText) as TDados;
        } catch {
          parsedDados = rawDadosText as unknown as TDados;
        }
      }

      return {
        httpStatus: res.status,
        envelopeStatus,
        mensagens,
        rawDadosText,
        parsedDados,
        responseId,
        etag,
      };
    }

    throw new SerproError(
      'Não autorizado na API da Receita Federal após renovação do token OAuth 2.0.',
      'AUTH_FAILED',
      { httpStatus: 401 }
    );
  }

  /**
   * Endpoint Oficial Receita Integra PGDAS-D 2027:
   * `POST https://api.receitafederal.gov.br/pgdasd2027/v1/consultar-declaracao-recibo`
   * (`PGDASD2027` / `CONSDECREC13` / `1.0`)
   */
  async consultarDeclaracaoRecibo2027<TDados = unknown>(
    input: PgdasConsultarDeclaracaoReciboInput
  ): Promise<SerproIntegraResponseResult<TDados>> {
    const numeroDeclaracao = onlyDigits(input.numeroDeclaracao);
    if (!numeroDeclaracao) {
      throw new SerproError(
        'Informe o numeroDeclaracao (17 dígitos, ex: "00000000202701001") para consultar declaração e recibo no PGDAS-D 2027.',
        'VALIDATION_ERROR',
        { httpStatus: 400 }
      );
    }

    const isReceitaIntegra = this.config.mode === 'receita_integra_2027';
    const url = isReceitaIntegra
      ? `${this.config.pgdas2027BaseUrl}${PGDAS2027_ENDPOINTS.CONSULTAR_DECLARACAO_RECIBO}`
      : `${this.config.gatewayBaseUrl}/Consultar`;

    return this.sendEnvelopeRequest<TDados>(url, {
      cnpjContribuinte: input.cnpjContribuinte,
      autorPedidoDocumento: input.autorPedidoDocumento,
      includeContratanteBlock: !isReceitaIntegra,
      includeLegacyJwtHeader: !isReceitaIntegra,
      pedidoDados: {
        idSistema: 'PGDASD2027',
        idServico:
          input.idServicoOverride?.trim() ||
          PGDAS_SERVICE_IDS.CONSULTAR_DECLARACAO_RECIBO_2027,
        versaoSistema: '1.0',
        dados: { numeroDeclaracao },
      },
    });
  }

  /**
   * Consulta compatível:
   * - Se `numeroDeclaracao` for informado -> chama `CONSDECREC13` (`/consultar-declaracao-recibo`)
   * - Caso contrário (modo legado Loja SERPRO <= 2026) -> chama `CONSDECLARACAO13`
   */
  async consultarDeclaracoes<TDados = unknown>(
    input: PgdasConsultarDeclaracoesInput
  ): Promise<SerproIntegraResponseResult<TDados>> {
    if (input.numeroDeclaracao?.trim()) {
      return this.consultarDeclaracaoRecibo2027<TDados>({
        cnpjContribuinte: input.cnpjContribuinte,
        autorPedidoDocumento: input.autorPedidoDocumento,
        numeroDeclaracao: input.numeroDeclaracao,
        idServicoOverride: input.idServicoOverride,
      });
    }

    if (this.config.mode === 'receita_integra_2027') {
      throw new SerproError(
        'Na API oficial PGDAS-D 2027 (Receita Integra), a consulta utiliza /consultar-declaracao-recibo (CONSDECREC13) informando o numeroDeclaracao (17 dígitos).',
        'VALIDATION_ERROR',
        { httpStatus: 400 }
      );
    }

    const pa = input.periodoApuracao?.trim();
    const ano = input.anoCalendario?.trim();
    if (!pa && !ano) {
      throw new SerproError(
        'Informe numeroDeclaracao, periodoApuracao (AAAAMM) ou anoCalendario (AAAA).',
        'VALIDATION_ERROR',
        { httpStatus: 400 }
      );
    }

    const idSistema =
      input.idSistemaOverride ??
      (pa
        ? resolvePgdasSistemaByPeriodo(pa)
        : Number(ano) >= 2027
          ? 'PGDASD2027'
          : 'PGDASD');

    return this.executeLegacyOperation<TDados>('Consultar', {
      cnpjContribuinte: input.cnpjContribuinte,
      autorPedidoDocumento: input.autorPedidoDocumento,
      pedidoDados: {
        idSistema,
        idServico:
          input.idServicoOverride?.trim() ||
          PGDAS_SERVICE_IDS.CONSULTAR_DECLARACOES_LEGADO,
        dados: pa ? { periodoApuracao: pa } : { anoCalendario: ano },
      },
    });
  }

  /** Simula localmente o JSON oficial sem chamar a rede (Custo R$ 0). */
  simularPayloadDeclaracao(
    input: Omit<PgdasTransmitirDeclaracaoInput, 'confirmarTransmissaoOficial'>
  ) {
    return buildPgdasDeclaracaoPayload(
      {
        ...input,
        indicadorTransmissao: false,
        confirmarTransmissaoOficial: false,
      },
      this.config.cnpjContribuinte
    );
  }

  /**
   * Simulação Oficial na Receita Federal SEM transmitir a declaração!
   * Chama `POST /entregar-declaracao` (`TRANSDECLARACAO11`) com `indicadorTransmissao: false`,
   * devolvendo os `valoresDevidos` calculados pelo motor oficial da Receita Federal!
   */
  async calcularValoresDevidosSemTransmitir<TDados = unknown>(
    input: Omit<
      PgdasTransmitirDeclaracaoInput,
      'confirmarTransmissaoOficial' | 'indicadorTransmissao'
    >
  ): Promise<SerproIntegraResponseResult<TDados>> {
    const built = buildPgdasDeclaracaoPayload(
      {
        ...input,
        indicadorTransmissao: false,
        indicadorComparacao: false,
        confirmarTransmissaoOficial: false,
      },
      this.config.cnpjContribuinte
    );

    const isReceitaIntegra = this.config.mode === 'receita_integra_2027';
    const url = isReceitaIntegra
      ? `${this.config.pgdas2027BaseUrl}${PGDAS2027_ENDPOINTS.ENTREGAR_DECLARACAO}`
      : `${this.config.gatewayBaseUrl}/Declarar`;

    return this.sendEnvelopeRequest<TDados>(url, {
      cnpjContribuinte: built.cnpjContribuinte,
      autorPedidoDocumento: input.autorPedidoDocumento,
      includeContratanteBlock: !isReceitaIntegra,
      includeLegacyJwtHeader: !isReceitaIntegra,
      pedidoDados: {
        idSistema: built.idSistema,
        idServico: built.idServico,
        versaoSistema: '1.0',
        dados: built.dadosObj,
      },
    });
  }

  /**
   * Endpoint Oficial Receita Integra PGDAS-D 2027:
   * `POST https://api.receitafederal.gov.br/pgdasd2027/v1/entregar-declaracao`
   * (`PGDASD2027` / `TRANSDECLARACAO11` / `1.0`) — exige `confirmarTransmissaoOficial: true`.
   */
  async transmitirDeclaracaoPgdas<TDados = unknown>(
    input: PgdasTransmitirDeclaracaoInput
  ): Promise<SerproIntegraResponseResult<TDados>> {
    if (input.confirmarTransmissaoOficial !== true) {
      throw new SerproError(
        'Transmissão bloqueada por segurança: confirmarTransmissaoOficial deve ser explicitamente true após revisão dos valores.',
        'CONFIRMATION_REQUIRED',
        { httpStatus: 400 }
      );
    }

    const built = buildPgdasDeclaracaoPayload(
      { ...input, indicadorTransmissao: true },
      this.config.cnpjContribuinte
    );

    const isReceitaIntegra = this.config.mode === 'receita_integra_2027';
    const url = isReceitaIntegra
      ? `${this.config.pgdas2027BaseUrl}${PGDAS2027_ENDPOINTS.ENTREGAR_DECLARACAO}`
      : `${this.config.gatewayBaseUrl}/Declarar`;

    return this.sendEnvelopeRequest<TDados>(url, {
      cnpjContribuinte: built.cnpjContribuinte,
      autorPedidoDocumento: input.autorPedidoDocumento,
      includeContratanteBlock: !isReceitaIntegra,
      includeLegacyJwtHeader: !isReceitaIntegra,
      pedidoDados: {
        idSistema: built.idSistema,
        idServico: built.idServico,
        versaoSistema: '1.0',
        dados: built.dadosObj,
      },
    });
  }

  /**
   * Endpoint Oficial Receita Integra PGDAS-D 2027:
   * `POST https://api.receitafederal.gov.br/pgdasd2027/v1/gerar-das`
   * (`PGDASD2027` / `GERARDAS12` / `1.0`) — exige `confirmarEmissaoOficial: true`.
   */
  async gerarDas<TDados = unknown>(
    input: PgdasGerarDasInput
  ): Promise<SerproIntegraResponseResult<TDados>> {
    if (input.confirmarEmissaoOficial !== true) {
      throw new SerproError(
        'Emissão de DAS bloqueada por segurança: confirmarEmissaoOficial deve ser explicitamente true.',
        'CONFIRMATION_REQUIRED',
        { httpStatus: 400 }
      );
    }

    const pa = input.periodoApuracao.trim();
    const idSistema = resolvePgdasSistemaByPeriodo(pa);
    const isReceitaIntegra = this.config.mode === 'receita_integra_2027';
    const url = isReceitaIntegra
      ? `${this.config.pgdas2027BaseUrl}${PGDAS2027_ENDPOINTS.GERAR_DAS}`
      : `${this.config.gatewayBaseUrl}/Emitir`;

    return this.sendEnvelopeRequest<TDados>(url, {
      cnpjContribuinte: input.cnpjContribuinte,
      autorPedidoDocumento: input.autorPedidoDocumento,
      includeContratanteBlock: !isReceitaIntegra,
      includeLegacyJwtHeader: !isReceitaIntegra,
      pedidoDados: {
        idSistema,
        idServico:
          input.idServicoOverride?.trim() || PGDAS_SERVICE_IDS.GERAR_DAS_2027,
        versaoSistema: '1.0',
        dados: {
          periodoApuracao: pa,
          ...(input.dataConsolidacao?.trim()
            ? { dataConsolidacao: onlyDigits(input.dataConsolidacao) }
            : {}),
        },
      },
    });
  }

  /** Operação genérica legada da Loja SERPRO Integra Contador (`/Consultar`, `/Declarar`, `/Emitir`, `/Apoiar`). */
  async executeLegacyOperation<TDados = unknown>(
    verb: SerproOperationVerb,
    params: {
      cnpjContribuinte?: string;
      autorPedidoDocumento?: string;
      cnpjContratante?: string;
      pedidoDados: SerproPedidoDadosInput;
    }
  ): Promise<SerproIntegraResponseResult<TDados>> {
    return this.sendEnvelopeRequest<TDados>(
      `${this.config.gatewayBaseUrl}/${verb}`,
      {
        ...params,
        includeContratanteBlock: true,
        includeLegacyJwtHeader: true,
      }
    );
  }
}
