import { X509Certificate } from 'crypto';
import { decodeProtectedHeader, importX509, jwtVerify } from 'jose';

// Apple Root CA - G3, descargado de https://www.apple.com/certificateauthority/AppleRootCA-G3.cer
export const APPLE_ROOT_CA_G3_PEM = `-----BEGIN CERTIFICATE-----
MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwS
QXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9u
IEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcN
MTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBS
b290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9y
aXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49
AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtf
TjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517
IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySr
MA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gA
MGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4
at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM
6BgD56KyKA==
-----END CERTIFICATE-----`;

/** Huella publicada por Apple; se valida al cargar para detectar un PEM corrupto. */
export const APPLE_ROOT_CA_G3_SHA256 =
  '63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79';

export interface AppleTransactionPayload {
  transactionId?: string;
  originalTransactionId?: string;
  productId?: string;
  bundleId?: string;
  expiresDate?: number;
  revocationDate?: number;
  environment?: string;
  purchaseDate?: number;
  signedDate?: number;
}

/** JWSRenewalInfoDecodedPayload (solo los campos que usamos). */
export interface AppleRenewalInfoPayload {
  originalTransactionId?: string;
  productId?: string;
  autoRenewProductId?: string;
  autoRenewStatus?: number;
  environment?: string;
  gracePeriodExpiresDate?: number;
  isInBillingRetryPeriod?: boolean;
  signedDate?: number;
}

/** responseBodyV2DecodedPayload de App Store Server Notifications V2. */
export interface AppleNotificationPayload {
  notificationType?: string;
  subtype?: string;
  notificationUUID?: string;
  version?: string;
  signedDate?: number;
  data?: {
    appAppleId?: number;
    bundleId?: string;
    bundleVersion?: string;
    environment?: string;
    signedTransactionInfo?: string;
    signedRenewalInfo?: string;
    status?: number;
  };
  summary?: unknown;
}

/**
 * Motivo corto y estable de un rechazo, para logs (nunca se devuelve al cliente).
 */
export type AppleIapRejectReason =
  | 'invalid_chain'
  | 'expired_cert'
  | 'bundle_mismatch'
  | 'product_mismatch'
  | 'other_account'
  | 'incomplete'
  | 'bad_jws'
  | 'environment_mismatch';

export class AppleIapError extends Error {
  readonly reason: AppleIapRejectReason;
  /** Environment de la transacción, si se llegó a leer de un payload verificado. */
  environment?: string | null;
  constructor(reason: AppleIapRejectReason, message: string, environment?: string | null) {
    super(message);
    this.name = 'AppleIapError';
    this.reason = reason;
    this.environment = environment ?? null;
  }
}

/** Un JWS de StoreKit pesa unos pocos KB; el signedPayload de una notificación, decenas. */
export const MAX_APPLE_JWS_LENGTH = 64 * 1024;

const toPem = (derBase64: string): string =>
  `-----BEGIN CERTIFICATE-----\n${derBase64.match(/.{1,64}/g)?.join('\n') ?? derBase64}\n-----END CERTIFICATE-----`;

// Extensiones que Apple pone en los certificados de StoreKit (DER del OID).
// 1.2.840.113635.100.6.11.1: hoja que firma las transacciones.
const APPLE_LEAF_OID = Buffer.from('060a2a864886f76364060b01', 'hex');
// 1.2.840.113635.100.6.2.1: intermedio "Apple Worldwide Developer Relations".
const APPLE_INTERMEDIATE_OID = Buffer.from('060a2a864886f76364060201', 'hex');

const invalidChain = (): Error =>
  new AppleIapError('invalid_chain', 'Cadena de certificados Apple inválida');

const isValidAt = (cert: X509Certificate, now: Date): boolean =>
  new Date(cert.validFrom) <= now && now <= new Date(cert.validTo);

const isSignedBy = (cert: X509Certificate, issuer: X509Certificate): boolean =>
  cert.checkIssued(issuer) && cert.verify(issuer.publicKey);

/**
 * Valida la cadena x5c de un JWS de StoreKit contra el root de Apple fijado:
 * firmas criptográficas de cada eslabón (no solo nombres), vigencia y las
 * extensiones de Apple en la hoja y el intermedio. Devuelve el certificado hoja.
 */
export const verifyCertificateChain = (
  x5c: string[],
  rootPem: string = APPLE_ROOT_CA_G3_PEM,
  now: Date = new Date(),
): X509Certificate => {
  const root = new X509Certificate(rootPem);
  let certs: X509Certificate[];
  try {
    certs = x5c.map((der) => {
      if (typeof der !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(der)) {
        throw invalidChain();
      }
      return new X509Certificate(toPem(der));
    });
  } catch {
    throw invalidChain();
  }

  // Apple incluye el root al final de x5c: se ignora y se usa el fijado.
  const last = certs[certs.length - 1];
  if (last && last.fingerprint256 === root.fingerprint256) {
    certs.pop();
  }
  if (certs.length !== 2) {
    throw invalidChain();
  }

  const [leaf, intermediate] = certs;
  if (!isSignedBy(intermediate, root) || !isSignedBy(leaf, intermediate)) {
    throw invalidChain();
  }
  if (![root, intermediate, leaf].every((cert) => isValidAt(cert, now))) {
    throw new AppleIapError('expired_cert', 'Certificado Apple vencido');
  }
  if (!intermediate.ca || !intermediate.raw.includes(APPLE_INTERMEDIATE_OID)) {
    throw invalidChain();
  }
  if (!leaf.raw.includes(APPLE_LEAF_OID)) {
    throw invalidChain();
  }
  return leaf;
};

export interface VerifyAppleJwsOptions {
  /** Root de confianza; solo los tests lo cambian. */
  rootPem?: string;
  now?: Date;
}

/**
 * Verifica cualquier JWS firmado por Apple (transacción, renovación o notificación):
 * cadena x5c contra el root fijado y firma ES256 con la hoja. Ante cualquier
 * problema lanza AppleIapError con un motivo corto (invalid_chain, expired_cert, bad_jws).
 */
export const verifyAppleJws = async <T = Record<string, unknown>>(
  jws: string,
  options: VerifyAppleJwsOptions = {},
): Promise<T> => {
  const trimmed = typeof jws === 'string' ? jws.trim() : '';
  if (!trimmed || trimmed.length > MAX_APPLE_JWS_LENGTH || trimmed.split('.').length !== 3) {
    throw new AppleIapError('bad_jws', 'Transacción Apple inválida');
  }

  let x5c: unknown;
  try {
    const header = decodeProtectedHeader(trimmed);
    if (header.alg !== 'ES256') {
      throw new Error('alg');
    }
    x5c = header.x5c;
  } catch {
    throw new AppleIapError('bad_jws', 'Transacción Apple inválida');
  }
  if (!Array.isArray(x5c) || x5c.length === 0 || x5c.length > 4) {
    throw new AppleIapError('bad_jws', 'Transacción Apple sin certificado');
  }

  const leaf = verifyCertificateChain(x5c as string[], options.rootPem, options.now);
  try {
    const publicKey = await importX509(leaf.toString(), 'ES256');
    const { payload } = await jwtVerify(trimmed, publicKey, {
      algorithms: ['ES256'],
      currentDate: options.now,
    });
    return payload as T;
  } catch {
    throw new AppleIapError('bad_jws', 'Firma de la transacción Apple inválida');
  }
};

export const verifyAppleSignedTransaction = (
  signedTransactionInfo: string,
  options?: VerifyAppleJwsOptions,
): Promise<AppleTransactionPayload> =>
  verifyAppleJws<AppleTransactionPayload>(signedTransactionInfo, options);

/** Normaliza el environment de Apple ("Production" / "Sandbox"); otro valor → null. */
export const normalizeAppleEnvironment = (value: unknown): 'Production' | 'Sandbox' | null => {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === 'production') return 'Production';
  if (v === 'sandbox') return 'Sandbox';
  return null;
};

export const getExpectedAppleBundleId = (): string =>
  process.env.APPLE_BUNDLE_ID?.trim() || 'com.underc0de.org';

export const getExpectedAppleProductId = (): string =>
  process.env.APPLE_PRO_PRODUCT_ID?.trim() || 'com.underc0d3e.pro.monthly';
