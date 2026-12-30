// ============================================================
// Config & Env Validator — Receita Integra PGDAS-D 2027 (OAuth2 puro) & Loja SERPRO (mTLS)
// ============================================================

import { createSerproTlsContext } from './mtls-auth';
import {
  assertServerOnlySerpro,
  SerproError,
  type SerproConfigDiagnostic,
  type SerproEnvConfig,
  type SerproProviderMode,
} from './types';

export const RECEITA_INTEGRA_DEFAULT_TOKEN_URL =
  'https://api.receitafederal.gov.br/token';
export const RECEITA_INTEGRA_DEFAULT_PGDAS2027_BASE_URL =
  'https://api.receitafederal.gov.br/pgdasd2027/v1';

export const SERPRO_DEFAULT_AUTH_URL =
  'https://autenticacao.sapi.serpro.gov.br/authenticate';
export const SERPRO_DEFAULT_GATEWAY_BASE_URL =
  'https://gateway.apiserpro.serpro.gov.br/integra-contador/v1';
export const SERPRO_DEFAULT_ROLE_TYPE = 'TERCEIROS';
export const SERPRO_DEFAULT_TIMEOUT_MS = 25_000;

export function onlyDigits(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.replace(/\D+/g, '');
}

/** Validação oficial Mod-11 de CPF (11 dígitos). */
export function isValidCpf(raw: string | null | undefined): boolean {
  const cpf = onlyDigits(raw);
  if (cpf.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(cpf)) return false;

  const calc = (sliceLen: number): number => {
    let sum = 0;
    for (let i = 0; i < sliceLen; i++) {
      sum += Number(cpf[i]) * (sliceLen + 1 - i);
    }
    const rem = (sum * 10) % 11;
    return rem === 10 ? 0 : rem;
  };

  return calc(9) === Number(cpf[9]) && calc(10) === Number(cpf[10]);
}

/** Validação oficial Mod-11 de CNPJ (14 dígitos). */
export function isValidCnpj(raw: string | null | undefined): boolean {
  const cnpj = onlyDigits(raw);
  if (cnpj.length !== 14) return false;
  if (/^(\d)\1{13}$/.test(cnpj)) return false;

  const calcDigit = (slice: string, weights: readonly number[]): number => {
    let sum = 0;
    for (let i = 0; i < weights.length; i++) {
      sum += Number(slice[i]) * weights[i];
    }
    const rem = sum % 11;
    return rem < 2 ? 0 : 11 - rem;
  };

  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const d1 = calcDigit(cnpj.slice(0, 12), w1);
  const d2 = calcDigit(cnpj.slice(0, 13), w2);

  return Number(cnpj[12]) === d1 && Number(cnpj[13]) === d2;
}

export function maskDocumento(raw: string | null | undefined): string | null {
  const d = onlyDigits(raw);
  if (d.length === 14) {
    return `${d.slice(0, 2)}.${d.slice(2, 5)}.***/${d.slice(8, 12)}-${d.slice(12)}`;
  }
  if (d.length === 11) {
    return `${d.slice(0, 3)}.***.***-${d.slice(9)}`;
  }
  return null;
}

function sanitizeEnvValue(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim();
}

export function sanitizeBase64Payload(raw: string | undefined): string {
  return sanitizeEnvValue(raw)
    .replace(/-----BEGIN [^-]+-----/gi, '')
    .replace(/-----END [^-]+-----/gi, '')
    .replace(/\s+/g, '');
}

export function assertNoPublicSerproEnvLeaks(
  env: NodeJS.ProcessEnv = process.env
): void {
  assertServerOnlySerpro();
  const leakedKeys = Object.keys(env).filter(
    (k) =>
      /^NEXT_PUBLIC_(?:SERPRO|RECEITA_INTEGRA)_/i.test(k) &&
      Boolean(String(env[k] ?? '').trim())
  );
  if (leakedKeys.length > 0) {
    throw new SerproError(
      `Violação de segurança bloqueada: variáveis com prefixo NEXT_PUBLIC_ não são permitidas para credenciais fiscais (${leakedKeys.join(', ')}). Remova o prefixo NEXT_PUBLIC_ imediatamente.`,
      'PUBLIC_ENV_LEAK_DETECTED',
      { httpStatus: 500 }
    );
  }
}

function detectProviderMode(env: NodeJS.ProcessEnv): SerproProviderMode {
  const explicitMode = sanitizeEnvValue(env.RECEITA_INTEGRA_MODE).toLowerCase();
  if (explicitMode === 'loja_serpro_mtls') return 'loja_serpro_mtls';
  if (explicitMode === 'receita_integra_2027') return 'receita_integra_2027';

  const hasReceitaIntegraVars = Boolean(
    sanitizeEnvValue(env.RECEITA_INTEGRA_CLIENT_ID) ||
      sanitizeEnvValue(env.RECEITA_INTEGRA_CLIENT_SECRET)
  );
  if (hasReceitaIntegraVars) {
    return 'receita_integra_2027';
  }

  const hasLegacyCertificate = Boolean(
    sanitizeBase64Payload(env.SERPRO_CERT_PFX_BASE64) ||
      (sanitizeBase64Payload(env.SERPRO_CERT_PEM_BASE64) &&
        sanitizeBase64Payload(env.SERPRO_KEY_PEM_BASE64))
  );
  if (hasLegacyCertificate) {
    return 'loja_serpro_mtls';
  }

  // Padrão moderno 2027: OAuth 2.0 puro no Receita Integra (sem .pfx!)
  return 'receita_integra_2027';
}

export function loadSerproConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): SerproEnvConfig {
  assertNoPublicSerproEnvLeaks(env);

  const mode = detectProviderMode(env);

  // Aceita RECEITA_INTEGRA_*, RECEITA_* ou SERPRO_CLIENT_ID / SERPRO_CONSUMER_KEY!
  const clientId =
    sanitizeEnvValue(env.RECEITA_INTEGRA_CLIENT_ID) ||
    sanitizeEnvValue(env.RECEITA_CLIENT_ID) ||
    sanitizeEnvValue(env.SERPRO_CLIENT_ID) ||
    sanitizeEnvValue(env.SERPRO_CONSUMER_KEY);
  const clientSecret =
    sanitizeEnvValue(env.RECEITA_INTEGRA_CLIENT_SECRET) ||
    sanitizeEnvValue(env.RECEITA_CLIENT_SECRET) ||
    sanitizeEnvValue(env.SERPRO_CLIENT_SECRET) ||
    sanitizeEnvValue(env.SERPRO_CONSUMER_SECRET);

  const contrato = sanitizeEnvValue(env.SERPRO_CONTRATO) || undefined;
  const certPfxBase64 = sanitizeBase64Payload(env.SERPRO_CERT_PFX_BASE64);
  const certPassword = sanitizeEnvValue(env.SERPRO_CERT_PASSWORD);
  const certPemBase64 = sanitizeBase64Payload(env.SERPRO_CERT_PEM_BASE64);
  const keyPemBase64 = sanitizeBase64Payload(env.SERPRO_KEY_PEM_BASE64);

  const missing: string[] = [];
  if (!clientId) {
    missing.push(
      mode === 'receita_integra_2027'
        ? 'RECEITA_INTEGRA_CLIENT_ID'
        : 'SERPRO_CONSUMER_KEY'
    );
  }
  if (!clientSecret) {
    missing.push(
      mode === 'receita_integra_2027'
        ? 'RECEITA_INTEGRA_CLIENT_SECRET'
        : 'SERPRO_CONSUMER_SECRET'
    );
  }

  if (mode === 'loja_serpro_mtls') {
    const hasPemPair = Boolean(certPemBase64 && keyPemBase64);
    const hasPfx = Boolean(certPfxBase64 && certPassword);
    if (!contrato) missing.push('SERPRO_CONTRATO');
    if (!hasPfx && !hasPemPair) {
      if (!certPfxBase64) missing.push('SERPRO_CERT_PFX_BASE64');
      if (!certPassword) missing.push('SERPRO_CERT_PASSWORD');
    }
  }

  if (missing.length > 0) {
    throw new SerproError(
      `Credenciais fiscais ausentes nas variáveis de ambiente: ${missing.join(', ')}.`,
      'MISSING_CONFIG',
      { httpStatus: 503 }
    );
  }

  const rawCnpjContribuinte =
    onlyDigits(env.RECEITA_INTEGRA_CNPJ) ||
    onlyDigits(env.RECEITA_CNPJ) ||
    onlyDigits(env.SERPRO_CNPJ) ||
    onlyDigits(env.SERPRO_CNPJ_CONTRIBUINTE) ||
    onlyDigits(env.SERPRO_CNPJ_CONTRATANTE);

  const rawCnpjContratante =
    onlyDigits(env.SERPRO_CNPJ_CONTRATANTE) || rawCnpjContribuinte;

  const rawAutorDoc =
    onlyDigits(env.RECEITA_INTEGRA_AUTOR_DOC) ||
    onlyDigits(env.SERPRO_CNPJ_AUTOR_PEDIDO) ||
    rawCnpjContribuinte ||
    rawCnpjContratante;

  if (rawCnpjContribuinte && !isValidCnpj(rawCnpjContribuinte)) {
    throw new SerproError(
      'CNPJ do contribuinte inválido (RECEITA_INTEGRA_CNPJ deve ter 14 dígitos válidos).',
      'INVALID_CNPJ',
      { httpStatus: 400 }
    );
  }
  if (rawCnpjContratante && !isValidCnpj(rawCnpjContratante)) {
    throw new SerproError(
      'CNPJ contratante inválido (14 dígitos válidos).',
      'INVALID_CNPJ',
      { httpStatus: 400 }
    );
  }
  if (
    rawAutorDoc &&
    !(isValidCnpj(rawAutorDoc) || isValidCpf(rawAutorDoc))
  ) {
    throw new SerproError(
      'Documento do autor do pedido inválido (informe um CPF de 11 dígitos ou CNPJ de 14 dígitos válido).',
      'INVALID_DOCUMENTO_AUTOR',
      { httpStatus: 400 }
    );
  }

  const roleType =
    sanitizeEnvValue(env.SERPRO_ROLE_TYPE) || SERPRO_DEFAULT_ROLE_TYPE;

  const authUrl = (
    mode === 'receita_integra_2027'
      ? sanitizeEnvValue(env.RECEITA_INTEGRA_TOKEN_URL) ||
        RECEITA_INTEGRA_DEFAULT_TOKEN_URL
      : sanitizeEnvValue(env.SERPRO_AUTH_URL) || SERPRO_DEFAULT_AUTH_URL
  ).replace(/\/+$/, '');

  const pgdas2027BaseUrl = (
    sanitizeEnvValue(env.RECEITA_INTEGRA_PGDAS2027_BASE_URL) ||
    RECEITA_INTEGRA_DEFAULT_PGDAS2027_BASE_URL
  ).replace(/\/+$/, '');

  const gatewayBaseUrl = (
    sanitizeEnvValue(env.SERPRO_GATEWAY_BASE_URL) ||
    SERPRO_DEFAULT_GATEWAY_BASE_URL
  ).replace(/\/+$/, '');

  const parsedTimeout = Number(
    env.RECEITA_INTEGRA_TIMEOUT_MS ?? env.SERPRO_REQUEST_TIMEOUT_MS
  );
  const requestTimeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout >= 3_000
      ? Math.min(60_000, Math.trunc(parsedTimeout))
      : SERPRO_DEFAULT_TIMEOUT_MS;

  return {
    mode,
    contrato,
    consumerKey: clientId,
    consumerSecret: clientSecret,
    certPfxBase64,
    certPassword,
    certPemBase64: certPemBase64 || undefined,
    keyPemBase64: keyPemBase64 || undefined,
    cnpjContratante: rawCnpjContratante || undefined,
    autorPedidoDocumento: rawAutorDoc || undefined,
    cnpjContribuinte: rawCnpjContribuinte || undefined,
    roleType,
    authUrl,
    gatewayBaseUrl,
    pgdas2027BaseUrl,
    requestTimeoutMs,
  };
}

export function getSerproConfigDiagnostic(
  env: NodeJS.ProcessEnv = process.env
): SerproConfigDiagnostic {
  assertNoPublicSerproEnvLeaks(env);

  const mode = detectProviderMode(env);
  const requiresCertificate = mode === 'loja_serpro_mtls';
  const contrato = sanitizeEnvValue(env.SERPRO_CONTRATO) || null;

  const hasClientId = Boolean(
    sanitizeEnvValue(env.RECEITA_INTEGRA_CLIENT_ID) ||
      sanitizeEnvValue(env.RECEITA_CLIENT_ID) ||
      sanitizeEnvValue(env.SERPRO_CLIENT_ID) ||
      sanitizeEnvValue(env.SERPRO_CONSUMER_KEY)
  );
  const hasClientSecret = Boolean(
    sanitizeEnvValue(env.RECEITA_INTEGRA_CLIENT_SECRET) ||
      sanitizeEnvValue(env.RECEITA_CLIENT_SECRET) ||
      sanitizeEnvValue(env.SERPRO_CLIENT_SECRET) ||
      sanitizeEnvValue(env.SERPRO_CONSUMER_SECRET)
  );

  const pfxB64 = sanitizeBase64Payload(env.SERPRO_CERT_PFX_BASE64);
  const hasCertPfxBase64 = Boolean(pfxB64);
  const hasCertPassword = Boolean(sanitizeEnvValue(env.SERPRO_CERT_PASSWORD));
  const hasPemFallback = Boolean(
    sanitizeBase64Payload(env.SERPRO_CERT_PEM_BASE64) &&
      sanitizeBase64Payload(env.SERPRO_KEY_PEM_BASE64)
  );

  const cnpjContribuinte =
    onlyDigits(env.RECEITA_INTEGRA_CNPJ) ||
    onlyDigits(env.RECEITA_CNPJ) ||
    onlyDigits(env.SERPRO_CNPJ) ||
    onlyDigits(env.SERPRO_CNPJ_CONTRIBUINTE) ||
    onlyDigits(env.SERPRO_CNPJ_CONTRATANTE) ||
    null;

  const autorDoc =
    onlyDigits(env.RECEITA_INTEGRA_AUTOR_DOC) ||
    onlyDigits(env.SERPRO_CNPJ_AUTOR_PEDIDO) ||
    cnpjContribuinte;

  const missingVars: string[] = [];
  if (!hasClientId) {
    missingVars.push(
      mode === 'receita_integra_2027'
        ? 'RECEITA_INTEGRA_CLIENT_ID'
        : 'SERPRO_CONSUMER_KEY'
    );
  }
  if (!hasClientSecret) {
    missingVars.push(
      mode === 'receita_integra_2027'
        ? 'RECEITA_INTEGRA_CLIENT_SECRET'
        : 'SERPRO_CONSUMER_SECRET'
    );
  }

  if (requiresCertificate) {
    if (!contrato) missingVars.push('SERPRO_CONTRATO');
    if (!hasPemFallback) {
      if (!hasCertPfxBase64) missingVars.push('SERPRO_CERT_PFX_BASE64');
      if (!hasCertPassword) missingVars.push('SERPRO_CERT_PASSWORD');
    }
  }

  const pfxDecodedBytes = hasCertPfxBase64
    ? Buffer.from(pfxB64, 'base64').byteLength
    : 0;

  let tlsContextReady = !requiresCertificate;
  let tlsErrorCode: SerproConfigDiagnostic['tlsErrorCode'] = null;
  let tlsErrorMessage: string | null = null;

  if (requiresCertificate && missingVars.length === 0) {
    try {
      const cfg = loadSerproConfigFromEnv(env);
      createSerproTlsContext(cfg);
      tlsContextReady = true;
    } catch (err) {
      tlsContextReady = false;
      if (err instanceof SerproError) {
        tlsErrorCode = err.code;
        tlsErrorMessage = err.message;
      } else {
        tlsErrorCode = 'TLS_CONTEXT_ERROR';
        tlsErrorMessage =
          err instanceof Error
            ? err.message
            : 'Falha ao carregar contexto mTLS.';
      }
    }
  }

  const authUrl =
    mode === 'receita_integra_2027'
      ? sanitizeEnvValue(env.RECEITA_INTEGRA_TOKEN_URL) ||
        RECEITA_INTEGRA_DEFAULT_TOKEN_URL
      : sanitizeEnvValue(env.SERPRO_AUTH_URL) || SERPRO_DEFAULT_AUTH_URL;

  const apiBaseUrl =
    mode === 'receita_integra_2027'
      ? sanitizeEnvValue(env.RECEITA_INTEGRA_PGDAS2027_BASE_URL) ||
        RECEITA_INTEGRA_DEFAULT_PGDAS2027_BASE_URL
      : sanitizeEnvValue(env.SERPRO_GATEWAY_BASE_URL) ||
        SERPRO_DEFAULT_GATEWAY_BASE_URL;

  return {
    configured: missingVars.length === 0 && tlsContextReady,
    mode,
    requiresCertificate,
    contrato,
    roleType: sanitizeEnvValue(env.SERPRO_ROLE_TYPE) || SERPRO_DEFAULT_ROLE_TYPE,
    hasClientId,
    hasClientSecret,
    hasCnpjContribuinte: Boolean(cnpjContribuinte && isValidCnpj(cnpjContribuinte)),
    hasCertPfxBase64,
    hasCertPassword,
    hasPemFallback,
    pfxDecodedBytes,
    tlsContextReady,
    tlsErrorCode,
    tlsErrorMessage,
    autorDocumentoMasked: maskDocumento(autorDoc),
    cnpjContribuinteMasked: maskDocumento(cnpjContribuinte),
    authUrl,
    apiBaseUrl,
    serverRegion: env.VERCEL_REGION ?? process.env.VERCEL_REGION ?? 'local',
    missingVars,
  };
}
