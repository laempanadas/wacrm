// ============================================================
// SERPRO Integra Contador — OAuth2 + mTLS (Node.js HTTPS / TLS) & Server Token Cache
// ============================================================

import { createHash } from 'node:crypto';
import * as https from 'node:https';
import * as tls from 'node:tls';
import {
  assertServerOnlySerpro,
  SerproError,
  type SerproAuthTokenBundle,
  type SerproEnvConfig,
} from './types';

const TOKEN_EXPIRY_SAFETY_MARGIN_MS = 90_000; // Renova 90s antes de expirar
const DEFAULT_TOKEN_TTL_SECONDS = 1_500; // 25 min caso expires_in não venha explícito

export interface SerproTransportRequest {
  url: string;
  method: 'POST' | 'GET';
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  agent?: https.Agent;
}

export interface SerproTransportResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  bodyText: string;
}

export type SerproTransportFn = (
  req: SerproTransportRequest
) => Promise<SerproTransportResponse>;

interface CachedSerproTokenRecord {
  accessToken: string;
  jwtToken: string;
  tokenType: string;
  expiresInSeconds: number;
  expiresAtMs: number;
}

const serverTokenCache = new Map<string, CachedSerproTokenRecord>();
const inflightAuthRequests = new Map<
  string,
  Promise<SerproAuthTokenBundle>
>();

export function clearSerproTokenCache(): void {
  serverTokenCache.clear();
  inflightAuthRequests.clear();
}

function decodeBase64BufferStrict(base64Input: string, label: string): Buffer {
  if (!base64Input || !/^[A-Za-z0-9+/=]+$/.test(base64Input)) {
    throw new SerproError(
      `${label} não é uma string Base64 válida (verifique se não há espaços ou caracteres truncados).`,
      'INVALID_CERT_BASE64',
      { httpStatus: 500 }
    );
  }
  const buf = Buffer.from(base64Input, 'base64');
  if (buf.byteLength < 64) {
    throw new SerproError(
      `${label} decodificou apenas ${buf.byteLength} bytes — arquivo de certificado parece truncado ou vazio.`,
      'INVALID_CERT_BASE64',
      { httpStatus: 500 }
    );
  }
  return buf;
}

/**
 * Cria o contexto TLS mTLS nativo do Node.js (OpenSSL 3 — compatível com Vercel Node.js Runtime).
 * Suporta `.pfx` em Base64 (`SERPRO_CERT_PFX_BASE64`) e fallback opcional em PEM (`SERPRO_CERT_PEM_BASE64` + `SERPRO_KEY_PEM_BASE64`).
 */
export function createSerproTlsContext(
  config: SerproEnvConfig
): tls.SecureContext {
  assertServerOnlySerpro();

  try {
    if (config.certPemBase64 && config.keyPemBase64) {
      const certPem = decodeBase64BufferStrict(
        config.certPemBase64,
        'SERPRO_CERT_PEM_BASE64'
      );
      const keyPem = decodeBase64BufferStrict(
        config.keyPemBase64,
        'SERPRO_KEY_PEM_BASE64'
      );
      return tls.createSecureContext({
        cert: certPem,
        key: keyPem,
        ...(config.certPassword ? { passphrase: config.certPassword } : {}),
        minVersion: 'TLSv1.2',
      });
    }

    const pfxBuffer = decodeBase64BufferStrict(
      config.certPfxBase64,
      'SERPRO_CERT_PFX_BASE64'
    );
    return tls.createSecureContext({
      pfx: pfxBuffer,
      passphrase: config.certPassword,
      minVersion: 'TLSv1.2',
    });
  } catch (err) {
    if (err instanceof SerproError) throw err;

    const code = String((err as { code?: string })?.code ?? '');
    const msg = String((err as { message?: string })?.message ?? '');

    if (
      code === 'ERR_OSSL_EVP_UNSUPPORTED' ||
      /digital envelope routines::unsupported|RC2-40-CBC/i.test(msg)
    ) {
      throw new SerproError(
        'O arquivo .pfx utiliza criptografia legada (RC2-40-CBC) desativada no OpenSSL 3 da Vercel/Node 20+. Re-exporte o .pfx via comando PowerShell X509Certificate2Collection fornecido no guia para atualizar o container sem alterar o certificado Soluti A1.',
        'LEGACY_PFX_CIPHER',
        { httpStatus: 500 }
      );
    }

    if (
      /mac verify failure|bad decrypt|invalid password|passphrase/i.test(msg)
    ) {
      throw new SerproError(
        'Senha do certificado digital Soluti A1 (SERPRO_CERT_PASSWORD) incorreta.',
        'INVALID_CERT_PASSWORD',
        { httpStatus: 400 }
      );
    }

    throw new SerproError(
      `Falha ao carregar certificado mTLS A1 no OpenSSL: ${msg.slice(0, 200)}`,
      'TLS_CONTEXT_ERROR',
      { httpStatus: 500 }
    );
  }
}

export function createSerproHttpsAgent(config: SerproEnvConfig): https.Agent {
  const secureContext = createSerproTlsContext(config);
  return new https.Agent({
    secureContext,
    keepAlive: true,
    maxSockets: 10,
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true,
  });
}

export const defaultMtlsHttpsTransport: SerproTransportFn = (req) => {
  assertServerOnlySerpro();
  return new Promise<SerproTransportResponse>((resolve, reject) => {
    const parsedUrl = new URL(req.url);
    const bodyBuffer =
      req.body !== undefined ? Buffer.from(req.body, 'utf8') : undefined;

    const headers: Record<string, string> = {
      'User-Agent': 'WACRM-Fiscal-Serpro/1.0 (Node.js; mTLS)',
      ...req.headers,
    };
    if (bodyBuffer && !headers['Content-Length']) {
      headers['Content-Length'] = String(bodyBuffer.byteLength);
    }

    const request = https.request(
      {
        protocol: parsedUrl.protocol,
        hostname: parsedUrl.hostname,
        port: parsedUrl.port ? Number(parsedUrl.port) : 443,
        path: parsedUrl.pathname + parsedUrl.search,
        method: req.method,
        headers,
        agent: req.agent,
        timeout: req.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const bodyText = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 502,
            headers: res.headers,
            bodyText,
          });
        });
      }
    );

    request.on('timeout', () => {
      request.destroy(
        new SerproError(
          `Timeout de ${req.timeoutMs}ms aguardando resposta do SERPRO (${parsedUrl.pathname}).`,
          'NETWORK_TIMEOUT',
          { httpStatus: 504 }
        )
      );
    });

    request.on('error', (err) => {
      if (err instanceof SerproError) {
        reject(err);
        return;
      }
      reject(
        new SerproError(
          `Erro de conexão mTLS com o SERPRO (${parsedUrl.hostname}): ${err.message.slice(0, 200)}`,
          'TLS_CONTEXT_ERROR',
          { httpStatus: 502 }
        )
      );
    });

    if (bodyBuffer) {
      request.write(bodyBuffer);
    }
    request.end();
  });
};

function tryExtractJwtExpMs(jwt: string): number | null {
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = JSON.parse(
      Buffer.from(parts[1], 'base64url').toString('utf8')
    ) as { exp?: unknown };
    const expSec = Number(json.exp);
    if (Number.isFinite(expSec) && expSec > 1_000_000_000) {
      return expSec * 1000;
    }
  } catch {
    // ignora caso o token seja opaco
  }
  return null;
}

export interface SerproAuthServiceOptions {
  transport?: SerproTransportFn;
  agent?: https.Agent;
}

export class SerproAuthService {
  private readonly config: SerproEnvConfig;
  private readonly transport: SerproTransportFn;
  private agent: https.Agent | null;

  constructor(config: SerproEnvConfig, options?: SerproAuthServiceOptions) {
    assertServerOnlySerpro();
    this.config = config;
    this.transport = options?.transport ?? defaultMtlsHttpsTransport;
    this.agent = options?.agent ?? null;
  }

  getOrCreateAgent(): https.Agent | undefined {
    if (this.transport !== defaultMtlsHttpsTransport && !this.agent) {
      return undefined;
    }
    if (!this.agent) {
      this.agent = createSerproHttpsAgent(this.config);
    }
    return this.agent;
  }

  private buildCacheKey(): string {
    return createHash('sha256')
      .update(
        [
          this.config.contrato,
          this.config.consumerKey,
          this.config.roleType,
          this.config.certPfxBase64.slice(0, 64),
          this.config.certPemBase64?.slice(0, 64) ?? '',
        ].join('|')
      )
      .digest('hex');
  }

  async authenticate(options?: {
    forceRefresh?: boolean;
    nowMs?: number;
  }): Promise<SerproAuthTokenBundle> {
    const nowMs = options?.nowMs ?? Date.now();
    const cacheKey = this.buildCacheKey();

    if (!options?.forceRefresh) {
      const cached = serverTokenCache.get(cacheKey);
      if (
        cached &&
        cached.expiresAtMs - TOKEN_EXPIRY_SAFETY_MARGIN_MS > nowMs
      ) {
        return {
          accessToken: cached.accessToken,
          jwtToken: cached.jwtToken,
          tokenType: cached.tokenType,
          expiresInSeconds: Math.max(
            1,
            Math.floor((cached.expiresAtMs - nowMs) / 1000)
          ),
          expiresAtMs: cached.expiresAtMs,
          expiresAtIso: new Date(cached.expiresAtMs).toISOString(),
          fromCache: true,
        };
      }

      const inflight = inflightAuthRequests.get(cacheKey);
      if (inflight) {
        return inflight;
      }
    }

    const promise = this.performHandshake(cacheKey, nowMs);
    inflightAuthRequests.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      inflightAuthRequests.delete(cacheKey);
    }
  }

  private async performHandshake(
    cacheKey: string,
    nowMs: number
  ): Promise<SerproAuthTokenBundle> {
    const basicCredentials = Buffer.from(
      `${this.config.consumerKey}:${this.config.consumerSecret}`,
      'utf8'
    ).toString('base64');

    const res = await this.transport({
      url: this.config.authUrl,
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicCredentials}`,
        'Role-Type': this.config.roleType,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: 'grant_type=client_credentials',
      timeoutMs: this.config.requestTimeoutMs,
      agent: this.getOrCreateAgent(),
    });

    if (res.status < 200 || res.status >= 300) {
      let safeDetail = `HTTP ${res.status}`;
      try {
        const errJson = JSON.parse(res.bodyText) as Record<string, unknown>;
        const desc =
          errJson.error_description ??
          errJson.message ??
          errJson.mensagem ??
          errJson.error;
        if (typeof desc === 'string' && desc.trim()) {
          safeDetail = `${safeDetail} — ${desc.trim().slice(0, 220)}`;
        }
      } catch {
        if (res.bodyText.trim()) {
          safeDetail = `${safeDetail} — ${res.bodyText.trim().slice(0, 180)}`;
        }
      }
      throw new SerproError(
        `Falha na autenticação OAuth2 + mTLS do SERPRO Integra Contador (Contrato ${this.config.contrato}): ${safeDetail}`,
        'AUTH_FAILED',
        {
          httpStatus: res.status === 401 || res.status === 403 ? 401 : 502,
        }
      );
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(res.bodyText) as Record<string, unknown>;
    } catch {
      throw new SerproError(
        'Resposta inválida (não-JSON) recebida do endpoint /authenticate do SERPRO.',
        'AUTH_FAILED',
        { httpStatus: 502 }
      );
    }

    const accessToken = String(parsed.access_token ?? '').trim();
    const jwtToken = String(
      parsed.jwt_token ?? parsed.jwtToken ?? accessToken
    ).trim();
    const tokenType = String(parsed.token_type ?? 'Bearer').trim() || 'Bearer';

    if (!accessToken || !jwtToken) {
      throw new SerproError(
        'Endpoint /authenticate do SERPRO não retornou access_token / jwt_token.',
        'AUTH_FAILED',
        { httpStatus: 502 }
      );
    }

    const rawExpiresIn = Number(parsed.expires_in);
    const expiresInSeconds =
      Number.isFinite(rawExpiresIn) && rawExpiresIn >= 60
        ? Math.trunc(rawExpiresIn)
        : DEFAULT_TOKEN_TTL_SECONDS;

    const ttlExpiresAtMs = nowMs + expiresInSeconds * 1000;
    const jwtExpMs =
      tryExtractJwtExpMs(jwtToken) ?? tryExtractJwtExpMs(accessToken);
    const expiresAtMs =
      jwtExpMs && jwtExpMs > nowMs
        ? Math.min(ttlExpiresAtMs, jwtExpMs)
        : ttlExpiresAtMs;

    serverTokenCache.set(cacheKey, {
      accessToken,
      jwtToken,
      tokenType,
      expiresInSeconds,
      expiresAtMs,
    });

    return {
      accessToken,
      jwtToken,
      tokenType,
      expiresInSeconds,
      expiresAtMs,
      expiresAtIso: new Date(expiresAtMs).toISOString(),
      fromCache: false,
    };
  }
}
