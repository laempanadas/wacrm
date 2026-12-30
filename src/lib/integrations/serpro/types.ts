// ============================================================
// Types & Contracts — SERPRO Integra Contador (OAuth2 + mTLS) & Receita Federal / PGDAS-D 2027
// SERVER-ONLY: Nunca importe este módulo em Client Components ('use client').
// ============================================================

export type SerproErrorCode =
  | 'CLIENT_BUNDLE_FORBIDDEN'
  | 'PUBLIC_ENV_LEAK_DETECTED'
  | 'MISSING_CONFIG'
  | 'INVALID_CNPJ'
  | 'INVALID_CERT_BASE64'
  | 'INVALID_CERT_PASSWORD'
  | 'LEGACY_PFX_CIPHER'
  | 'TLS_CONTEXT_ERROR'
  | 'AUTH_FAILED'
  | 'UPSTREAM_ERROR'
  | 'VALIDATION_ERROR'
  | 'CONFIRMATION_REQUIRED'
  | 'NETWORK_TIMEOUT';

export interface SerproMensagemDto {
  codigo: string;
  texto: string;
}

export class SerproError extends Error {
  readonly code: SerproErrorCode;
  readonly httpStatus: number;
  readonly serproMessages: SerproMensagemDto[];
  readonly responseId: string | null;

  constructor(
    message: string,
    code: SerproErrorCode,
    options?: {
      httpStatus?: number;
      serproMessages?: SerproMensagemDto[];
      responseId?: string | null;
    }
  ) {
    super(message);
    this.name = 'SerproError';
    this.code = code;
    this.httpStatus = options?.httpStatus ?? 500;
    this.serproMessages = options?.serproMessages ?? [];
    this.responseId = options?.responseId ?? null;
  }
}

export function assertServerOnlySerpro(): void {
  if (typeof window !== 'undefined') {
    throw new SerproError(
      'O módulo SERPRO Integra Contador é estritamente server-only e nunca pode executar no navegador.',
      'CLIENT_BUNDLE_FORBIDDEN',
      { httpStatus: 500 }
    );
  }
}

export interface SerproEnvConfig {
  contrato: string;
  consumerKey: string;
  consumerSecret: string;
  certPfxBase64: string;
  certPassword: string;
  /** Fallback opcional em PEM Base64 caso o operador opte por chave/cert separados. */
  certPemBase64?: string;
  keyPemBase64?: string;
  /** CNPJ de 14 dígitos titular do contrato SERPRO (ex: próprio CNPJ da empresa ou escritório). */
  cnpjContratante?: string;
  /** CNPJ de 14 dígitos do certificado digital que assina a requisição (padrão = cnpjContratante). */
  cnpjAutorPedido?: string;
  /** CNPJ de 14 dígitos do contribuinte alvo (padrão = cnpjContratante quando autoatendimento). */
  cnpjContribuinte?: string;
  roleType: string;
  authUrl: string;
  gatewayBaseUrl: string;
  requestTimeoutMs: number;
}

export interface SerproConfigDiagnostic {
  configured: boolean;
  contrato: string | null;
  roleType: string;
  hasConsumerKey: boolean;
  hasConsumerSecret: boolean;
  hasCertPfxBase64: boolean;
  hasCertPassword: boolean;
  hasPemFallback: boolean;
  pfxDecodedBytes: number;
  tlsContextReady: boolean;
  tlsErrorCode: SerproErrorCode | null;
  tlsErrorMessage: string | null;
  cnpjContratanteMasked: string | null;
  cnpjContribuinteMasked: string | null;
  serverRegion: string;
  missingVars: string[];
}

export interface SerproAuthTokenBundle {
  accessToken: string;
  jwtToken: string;
  tokenType: string;
  expiresInSeconds: number;
  expiresAtMs: number;
  expiresAtIso: string;
  fromCache: boolean;
}

export type SerproOperationVerb =
  | 'Consultar'
  | 'Declarar'
  | 'Emitir'
  | 'Apoiar';

export interface SerproActorDocumento {
  /** 11 dígitos (CPF) ou 14 dígitos (CNPJ), sem pontuação. */
  numero: string;
  /** 1 = CPF, 2 = CNPJ (padrão SERPRO Integra Contador). */
  tipo: 1 | 2;
}

export type SerproSistemaId =
  | 'PGDASD'
  | 'PGDASD2027'
  | 'SITFIS'
  | 'CAIXAPOSTAL'
  | 'DCTFWEB'
  | 'MIT'
  | 'PAGTOWEB'
  | (string & {});

export interface SerproPedidoDadosInput {
  idSistema: SerproSistemaId;
  idServico: string;
  versaoSistema?: string;
  dados: Record<string, unknown> | string;
}

export interface SerproIntegraRequestEnvelope {
  contratante: SerproActorDocumento;
  autorPedidoDados: SerproActorDocumento;
  contribuinte: SerproActorDocumento;
  pedidoDados: {
    idSistema: string;
    idServico: string;
    versaoSistema: string;
    dados: string;
  };
}

export interface SerproIntegraResponseResult<TDados = unknown> {
  httpStatus: number;
  envelopeStatus: number;
  mensagens: SerproMensagemDto[];
  rawDadosText: string | null;
  parsedDados: TDados | null;
  responseId: string | null;
  etag: string | null;
}

export type PgdasRegimeApuracao = 'COMPETENCIA' | 'CAIXA';

export interface PgdasAtividadeReceitaInput {
  /** Código da atividade na tabela vigente do PGDAS-D / PGDAS-D 2027 (14 atividades condensadas em 2027). */
  codigoAtividade: string;
  /** Receita bruta da atividade em centavos (inteiro >= 0). */
  receitaBrutaCents: number;
  /** Marca revenda com PIS/COFINS Monofásico (ex: refrigerantes/bebidas frias Lei 13.097/2015). */
  pisCofinsMonofasico?: boolean;
  /** Marca revenda sujeita a Substituição Tributária de ICMS (ICMS-ST). */
  icmsSubstituicaoTributaria?: boolean;
  /** UF destino opcional para segregações interestaduais/ST. */
  uf?: string;
  /** Código TOM/IBGE do município quando aplicável. */
  codigoMunicipio?: string;
}

export interface PgdasFolhaSalarioMesInput {
  /** Competência no formato AAAAMM (últimos 12 meses — FS12 obrigatório em 2027). */
  periodo: string;
  valorFolhaCents: number;
  encargosInssCppCents?: number;
}

export interface PgdasTransmitirDeclaracaoInput {
  /** CNPJ de 14 dígitos do contribuinte (usa SERPRO_CNPJ_CONTRIBUINTE por padrão). */
  cnpjContribuinte?: string;
  /** Período de Apuração no formato AAAAMM (ex: '202612' -> PGDASD | '202701' -> PGDASD2027). */
  periodoApuracao: string;
  /** Em 2027 (PA >= 202701) o Regime de Competência é estritamente obrigatório. */
  regimeApuracao?: PgdasRegimeApuracao;
  /** Receita bruta total do PA por competência em centavos. */
  receitaPaCompetenciaCents: number;
  /** Receita bruta do PA por caixa em centavos (apenas legado PA <= 202612). */
  receitaPaCaixaCents?: number;
  /** Operação original (false) ou retificadora (true). */
  retificadora?: boolean;
  /** Lista segregada de receitas por atividade e tributação (normal vs monofásico / ICMS-ST). */
  atividades: PgdasAtividadeReceitaInput[];
  /** Folha de salários dos últimos 12 meses (FS12). */
  folhaSalarios12Meses?: PgdasFolhaSalarioMesInput[];
  /** Receitas de mercado externo em centavos (opcional, padrão 0). */
  receitaMercadoExternoCents?: number;
  /**
   * Trava obrigatória de segurança humana: deve ser explicitamente `true`
   * para efetivar a chamada tarifada de transmissão oficial à Receita Federal.
   */
  confirmarTransmissaoOficial: boolean;
  /** Permite sobrepor idServico caso o catálogo do contrato exija variante específica. */
  idServicoOverride?: string;
}

export interface PgdasConsultarDeclaracoesInput {
  cnpjContribuinte?: string;
  /** Ano-calendário AAAA (ex: '2027') ou Período de Apuração AAAAMM (ex: '202701'). */
  anoCalendario?: string;
  periodoApuracao?: string;
  idSistemaOverride?: 'PGDASD' | 'PGDASD2027';
  idServicoOverride?: string;
}

export interface PgdasGerarDasInput {
  cnpjContribuinte?: string;
  /** Período de Apuração no formato AAAAMM (ex: '202701'). */
  periodoApuracao: string;
  /** Data opcional de consolidação/pagamento no formato AAAAMMDD. */
  dataConsolidacao?: string;
  /** Trava explícita para evitar geração acidental de guia tarifada. */
  confirmarEmissaoOficial: boolean;
  idServicoOverride?: string;
}
