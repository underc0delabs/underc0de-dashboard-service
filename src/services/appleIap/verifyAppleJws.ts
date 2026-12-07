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
}

const toPem = (derBase64: string): string =>
  `-----BEGIN CERTIFICATE-----\n${derBase64.match(/.{1,64}/g)?.join('\n') ?? derBase64}\n-----END CERTIFICATE-----`;

// Extensiones que Apple pone en los certificados de StoreKit (DER del OID).
// 1.2.840.113635.100.6.11.1: hoja que firma las transacciones.
const APPLE_LEAF_OID = Buffer.from('060a2a864886f76364060b01', 'hex');
// 1.2.840.113635.100.6.2.1: intermedio "Apple Worldwide Developer Relations".
const APPLE_INTERMEDIATE_OID = Buffer.from('060a2a864886f76364060201', 'hex');

const invalidChain = (): Error => new Error('Cadena de certificados Apple inválida');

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
  const certs = x5c.map((der) => new X509Certificate(toPem(der)));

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
    throw new Error('Certificado Apple vencido');
  }
  if (!intermediate.ca || !intermediate.raw.includes(APPLE_INTERMEDIATE_OID)) {
    throw invalidChain();
  }
  if (!leaf.raw.includes(APPLE_LEAF_OID)) {
    throw invalidChain();
  }
  return leaf;
};

export const verifyAppleSignedTransaction = async (
  signedTransactionInfo: string,
): Promise<AppleTransactionPayload> => {
  const trimmed = signedTransactionInfo?.trim();
  if (!trimmed) {
    throw new Error('Transacción Apple inválida');
  }

  const header = decodeProtectedHeader(trimmed);
  const x5c = header.x5c;
  if (!Array.isArray(x5c) || x5c.length === 0) {
    throw new Error('Transacción Apple sin certificado');
  }

  const leaf = verifyCertificateChain(x5c);
  const publicKey = await importX509(leaf.toString(), 'ES256');
  const { payload } = await jwtVerify(trimmed, publicKey, {
    algorithms: ['ES256'],
  });

  return payload as AppleTransactionPayload;
};

export const getExpectedAppleBundleId = (): string =>
  process.env.APPLE_BUNDLE_ID?.trim() || 'com.underc0de.org';

export const getExpectedAppleProductId = (): string =>
  process.env.APPLE_PRO_PRODUCT_ID?.trim() || 'com.underc0d3e.pro.monthly';
