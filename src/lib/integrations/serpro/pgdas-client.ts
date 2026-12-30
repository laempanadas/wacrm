// ============================================================
// SERPRO Integra Contador — Cliente HTTP Receita Federal / PGDAS-D & PGDAS-D 2027
// ============================================================

import { isValidCnpj, onlyDigits } from './config';
import {
  defaultMtlsHttpsTransport,
  SerproAuthService,
  type SerproTransportFn,
} from './mtls-auth';
import {
  assertServerOnlySerpro,
  SerproError,
  type PgdasConsultarDeclaracoesInput,
  type PgdasGerarDasInput,
  type PgdasTransmitirDeclaracaoInput,
  type SerproActorDocumento,
  type SerproEnvConfig,
  type SerproIntegraRequestEnvelope,
  type SerproIntegraResponseResult,
  type SerproMensagemDto,
  type SerproOperationVerb,
  type SerproPedidoDadosInput,
} from './types';

export const PGDAS_SERVICE_IDS = {
  /** Consulta lista de declarações transmitidas por ano-calendário ou PA. */
  CONSULTAR_DECLARACOES: 'CONSDECLARACAO13',
  /** Consulta última declaração completa e recibo de um PA específico. */
  CONSULTAR_ULTIMA_DECLARACAO_RECIBO: 'CONSULTIMADECREC14',
  /** Consulta extrato detalhado de um DAS emitido. */
  CONSULTAR_EXTRATO_DAS: 'CONSEXTRATO16',
  /** Transmite declaração original ou retificadora da apuração mensal. */
  TRANSMITIR_DECLARACAO: 'TRANSDECLARACAO11',
  /** Gera a guia DAS (PDF Base64 + código de barras / PIX) de um PA declarado. */
  GERAR_DAS: 'GERARDAS12',
  /** Consulta tabelas de domínio/apoio do sistema no Integra Contador. */
  CONSULTAR_APOIO: 'CONSAPOIO11',
} as const;

export function isValidPeriodoApuracao(pa: string): boolean {
  return /^20\d{2}(0[1-9]|1[0-2])$/.test(pa.trim());
}

/**
 * Seleciona automaticamente o sistema oficial na Receita Federal / SERPRO:
 * - `PA <= 202612` -> `PGDASD`
 * - `PA >= 202701` -> `PGDASD2027` (Reforma Tributária / Competência obrigatória)
 */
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

function buildCnpjActor(cnpjRaw: string, label: string): SerproActorDocumento {
  const digits = onlyDigits(cnpjRaw);
  if (!isValidCnpj(digits)) {
    throw new SerproError(
      `${label} ausente ou inválido. Configure SERPRO_CNPJ_CONTRATANTE / SERPRO_CNPJ_CONTRIBUINTE com um CNPJ válido de 14 dígitos.`,
      'INVALID_CNPJ',
      { httpStatus: 400 }
    );
  }
  return { numero: digits, tipo: 2 };
}

export function buildPgdasDeclaracaoPayload(
  input: PgdasTransmitirDeclaracaoInput,
  defaultCnpjContribuinte?: string
): {
  idSistema: 'PGDASD' | 'PGDASD2027';
  idServico: string;
  cnpjContribuinte: string;
  dadosObj: Record<string, unknown>;
} {
  const pa = input.periodoApuracao.trim();
  const idSistema = resolvePgdasSistemaByPeriodo(pa);
  const regime = input.regimeApuracao ?? 'COMPETENCIA';

  if (idSistema === 'PGDASD2027' && regime !== 'COMPETENCIA') {
    throw new SerproError(
      'No PGDAS-D 2027 (PA >= 202701) o Regime de Caixa foi extinto: toda apuração deve ocorrer obrigatoriamente pelo Regime de Competência.',
      'VALIDATION_ERROR',
      { httpStatus: 400 }
    );
  }

  if (!Array.isArray(input.atividades) || input.atividades.length === 0) {
    throw new SerproError(
      'Informe ao menos uma atividade econômica com sua respectiva receita bruta para apuração do PGDAS-D.',
      'VALIDATION_ERROR',
      { httpStatus: 400 }
    );
  }

  const cnpj = onlyDigits(input.cnpjContribuinte ?? defaultCnpjContribuinte);
  if (!isValidCnpj(cnpj)) {
    throw new SerproError(
      'CNPJ do contribuinte inválido ou não informado para apuração do PGDAS-D.',
      'INVALID_CNPJ',
      { httpStatus: 400 }
    );
  }

  const sumAtividadesCents = input.atividades.reduce(
    (acc, item) => acc + Math.round(item.receitaBrutaCents),
    0
  );
  if (
    Math.abs(
      sumAtividadesCents -
        Math.round(
          input.receitaPaCompetenciaCents +
            (input.receitaMercadoExternoCents ?? 0)
        )
    ) > 1
  ) {
    throw new SerproError(
      `Soma das atividades (${centsToDecimalNumber(sumAtividadesCents)}) diverge da receita total de competência do PA (${centsToDecimalNumber(input.receitaPaCompetenciaCents)}).`,
      'VALIDATION_ERROR',
      { httpStatus: 400 }
    );
  }

  const dadosObj: Record<string, unknown> = {
    cnpjCompleto: cnpj,
    pa,
    indicadorTransmissao: true,
    indicadorComparacao: true,
    retificadora: Boolean(input.retificadora),
    declaracao: {
      tipoDeclaracao: input.retificadora ? 2 : 1,
      regimeApuracao: regime === 'COMPETENCIA' ? 0 : 1,
      receitaPaCompetenciaInterno: centsToDecimalNumber(
        input.receitaPaCompetenciaCents
      ),
      receitaPaCompetenciaExterno: centsToDecimalNumber(
        input.receitaMercadoExternoCents ?? 0
      ),
      ...(idSistema === 'PGDASD' && input.receitaPaCaixaCents !== undefined
        ? {
            receitaPaCaixaInterno: centsToDecimalNumber(
              input.receitaPaCaixaCents
            ),
          }
        : {}),
      atividades: input.atividades.map((ativ) => ({
        idAtividade: ativ.codigoAtividade.trim(),
        valorAtividade: centsToDecimalNumber(ativ.receitaBrutaCents),
        pisCofinsMonofasico: Boolean(ativ.pisCofinsMonofasico),
        icmsSubstituicaoTributaria: Boolean(ativ.icmsSubstituicaoTributaria),
        ...(ativ.uf ? { uf: ativ.uf.trim().toUpperCase() } : {}),
        ...(ativ.codigoMunicipio
          ? { codMunicipio: ativ.codigoMunicipio.trim() }
          : {}),
      })),
      folhaSalarios: (input.folhaSalarios12Meses ?? []).map((f) => ({
        pa: f.periodo.trim(),
        valorFolha: centsToDecimalNumber(f.valorFolhaCents),
        valorInssCpp: centsToDecimalNumber(f.encargosInssCppCents ?? 0),
      })),
    },
  };

  return {
    idSistema,
    idServico:
      input.idServicoOverride?.trim() ||
      PGDAS_SERVICE_IDS.TRANSMITIR_DECLARACAO,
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
    this.transport = options?.transport ?? defaultMtlsHttpsTransport;
    this.authService =
      options?.authService ??
      new SerproAuthService(config, { transport: this.transport });
  }

  async executeOperation<TDados = unknown>(
    verb: SerproOperationVerb,
    params: {
      cnpjContribuinte?: string;
      cnpjContratante?: string;
      cnpjAutorPedido?: string;
      pedidoDados: SerproPedidoDadosInput;
    }
  ): Promise<SerproIntegraResponseResult<TDados>> {
    const contratante = buildCnpjActor(
      params.cnpjContratante ?? this.config.cnpjContratante ?? '',
      'CNPJ do Contratante (SERPRO_CNPJ_CONTRATANTE)'
    );
    const autorPedidoDados = buildCnpjActor(
      params.cnpjAutorPedido ??
        this.config.cnpjAutorPedido ??
        contratante.numero,
      'CNPJ do Autor do Pedido'
    );
    const contribuinte = buildCnpjActor(
      params.cnpjContribuinte ??
        this.config.cnpjContribuinte ??
        contratante.numero,
      'CNPJ do Contribuinte'
    );

    const serializedDados =
      typeof params.pedidoDados.dados === 'string'
        ? params.pedidoDados.dados
        : JSON.stringify(params.pedidoDados.dados);

    const envelope: SerproIntegraRequestEnvelope = {
      contratante,
      autorPedidoDados,
      contribuinte,
      pedidoDados: {
        idSistema: params.pedidoDados.idSistema,
        idServico: params.pedidoDados.idServico,
        versaoSistema: params.pedidoDados.versaoSistema ?? '1.0',
        dados: serializedDados,
      },
    };

    const url = `${this.config.gatewayBaseUrl}/${verb}`;
    const bodyString = JSON.stringify(envelope);

    let tokenBundle = await this.authService.authenticate();

    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.transport({
        url,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenBundle.accessToken}`,
          jwt_token: tokenBundle.jwtToken,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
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
            `Erro HTTP ${res.status} no Gateway SERPRO (${verb}/${params.pedidoDados.idSistema}/${params.pedidoDados.idServico}).`,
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
        const msgSummary =
          mensagens.map((m) => `[${m.codigo}] ${m.texto}`).join(' | ') ||
          (typeof rawObj.message === 'string' ? rawObj.message : '') ||
          `HTTP ${res.status}`;
        throw new SerproError(
          `SERPRO Integra Contador recusou ${params.pedidoDados.idSistema}/${params.pedidoDados.idServico}: ${msgSummary.slice(0, 320)}`,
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
      'Não autorizado no Gateway SERPRO Integra Contador após renovação do token.',
      'AUTH_FAILED',
      { httpStatus: 401 }
    );
  }

  /** Consulta declarações transmitidas do PGDAS-D ou PGDAS-D 2027 (somente leitura). */
  async consultarDeclaracoes<TDados = unknown>(
    input: PgdasConsultarDeclaracoesInput
  ): Promise<SerproIntegraResponseResult<TDados>> {
    const pa = input.periodoApuracao?.trim();
    const ano = input.anoCalendario?.trim();

    if (!pa && !ano) {
      throw new SerproError(
        'Informe periodoApuracao (AAAAMM) ou anoCalendario (AAAA) para consultar declarações.',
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

    const dados = pa ? { periodoApuracao: pa } : { anoCalendario: ano };

    return this.executeOperation<TDados>('Consultar', {
      cnpjContribuinte: input.cnpjContribuinte,
      pedidoDados: {
        idSistema,
        idServico:
          input.idServicoOverride?.trim() ||
          PGDAS_SERVICE_IDS.CONSULTAR_DECLARACOES,
        dados,
      },
    });
  }

  /** Consulta última declaração completa + recibo de um Período de Apuração (AAAAMM). */
  async consultarUltimaDeclaracaoComRecibo<TDados = unknown>(params: {
    cnpjContribuinte?: string;
    periodoApuracao: string;
    idServicoOverride?: string;
  }): Promise<SerproIntegraResponseResult<TDados>> {
    const idSistema = resolvePgdasSistemaByPeriodo(params.periodoApuracao);
    return this.executeOperation<TDados>('Consultar', {
      cnpjContribuinte: params.cnpjContribuinte,
      pedidoDados: {
        idSistema,
        idServico:
          params.idServicoOverride?.trim() ||
          PGDAS_SERVICE_IDS.CONSULTAR_ULTIMA_DECLARACAO_RECIBO,
        dados: { periodoApuracao: params.periodoApuracao.trim() },
      },
    });
  }

  /** Consulta extrato de um DAS pelo seu número identificador. */
  async consultarExtratoDas<TDados = unknown>(params: {
    cnpjContribuinte?: string;
    numeroDas: string;
    periodoApuracao?: string;
    idServicoOverride?: string;
  }): Promise<SerproIntegraResponseResult<TDados>> {
    const numeroDas = onlyDigits(params.numeroDas);
    if (!numeroDas) {
      throw new SerproError(
        'Informe o numeroDas para consultar o extrato.',
        'VALIDATION_ERROR',
        { httpStatus: 400 }
      );
    }
    const idSistema = params.periodoApuracao
      ? resolvePgdasSistemaByPeriodo(params.periodoApuracao)
      : 'PGDASD2027';

    return this.executeOperation<TDados>('Consultar', {
      cnpjContribuinte: params.cnpjContribuinte,
      pedidoDados: {
        idSistema,
        idServico:
          params.idServicoOverride?.trim() ||
          PGDAS_SERVICE_IDS.CONSULTAR_EXTRATO_DAS,
        dados: { numeroDas },
      },
    });
  }

  /** Consulta tabelas de apoio/documentação operacional do PGDAS-D 2027 no endpoint `/Apoiar`. */
  async consultarApoioPgdas2027<TDados = unknown>(params?: {
    cnpjContribuinte?: string;
    idServico?: string;
    dados?: Record<string, unknown>;
  }): Promise<SerproIntegraResponseResult<TDados>> {
    return this.executeOperation<TDados>('Apoiar', {
      cnpjContribuinte: params?.cnpjContribuinte,
      pedidoDados: {
        idSistema: 'PGDASD2027',
        idServico:
          params?.idServico?.trim() || PGDAS_SERVICE_IDS.CONSULTAR_APOIO,
        dados: params?.dados ?? {},
      },
    });
  }

  /** Simula e valida localmente o payload do PGDAS-D / PGDAS-D 2027 (Custo R$ 0 no SERPRO). */
  simularPayloadDeclaracao(input: Omit<
    PgdasTransmitirDeclaracaoInput,
    'confirmarTransmissaoOficial'
  >) {
    return buildPgdasDeclaracaoPayload(
      { ...input, confirmarTransmissaoOficial: false },
      this.config.cnpjContribuinte
    );
  }

  /** Transmite oficialmente a apuração mensal à Receita Federal (exige confirmarTransmissaoOficial = true). */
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
      input,
      this.config.cnpjContribuinte
    );

    return this.executeOperation<TDados>('Declarar', {
      cnpjContribuinte: built.cnpjContribuinte,
      pedidoDados: {
        idSistema: built.idSistema,
        idServico: built.idServico,
        dados: built.dadosObj,
      },
    });
  }

  /** Emite a guia oficial do DAS (PDF Base64 + código de barras / PIX Copia e Cola). */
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

    return this.executeOperation<TDados>('Emitir', {
      cnpjContribuinte: input.cnpjContribuinte,
      pedidoDados: {
        idSistema,
        idServico:
          input.idServicoOverride?.trim() || PGDAS_SERVICE_IDS.GERAR_DAS,
        dados: {
          periodoApuracao: pa,
          ...(input.dataConsolidacao?.trim()
            ? { dataConsolidacao: onlyDigits(input.dataConsolidacao) }
            : {}),
        },
      },
    });
  }
}
