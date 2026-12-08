import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PKPass } from "passkit-generator";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { AppleWalletConfig } from "../../core/domain/walletConfig.js";
import { PASS_LOCALIZATIONS } from "../../core/domain/applePassJson.js";

export interface AppleCertificates {
  wwdr: Buffer;
  signerCert: Buffer;
  signerKey: Buffer;
  signerKeyPassphrase?: string;
}

/** Carpeta con icon.png, logo.png (y @2x/@3x). Override con APPLE_WALLET_MODEL_DIR. */
export const defaultPassModelDir = (): string =>
  process.env.APPLE_WALLET_MODEL_DIR?.trim() ||
  path.resolve(process.cwd(), "assets", "wallet", "pass.model");

let cachedModel: { dir: string; files: Record<string, Buffer> } | null = null;

export const loadPassModelFiles = (dir: string = defaultPassModelDir()): Record<string, Buffer> => {
  if (cachedModel?.dir === dir) return cachedModel.files;
  const files: Record<string, Buffer> = {};
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".png")) files[name] = readFileSync(path.join(dir, name));
  }
  if (!files["icon.png"]) {
    throw new CodedError(
      ERROR_CODES.WAL_SIGNING_FAILED,
      "Falta icon.png en el modelo del pase.",
      500
    );
  }
  cachedModel = { dir, files };
  return files;
};

export const loadAppleCertificates = (config: AppleWalletConfig): AppleCertificates => {
  try {
    return {
      wwdr: readFileSync(config.wwdrPath),
      signerCert: readFileSync(config.certPath),
      signerKey: readFileSync(config.keyPath),
      ...(config.keyPassphrase ? { signerKeyPassphrase: config.keyPassphrase } : {}),
    };
  } catch (error) {
    console.error("[wallet] No se pudieron leer los certificados de Apple Wallet:", (error as Error)?.message);
    throw new CodedError(
      ERROR_CODES.WAL_SIGNING_FAILED,
      "No se pudo generar el pase de Apple Wallet.",
      500
    );
  }
};

/** Arma el .pkpass firmado (zip con manifest.json + signature PKCS#7). */
export const signApplePass = (
  passJson: Record<string, unknown>,
  modelFiles: Record<string, Buffer>,
  certificates: AppleCertificates
): Buffer => {
  try {
    const pass = new PKPass(
      { ...modelFiles, "pass.json": Buffer.from(JSON.stringify(passJson)) },
      certificates
    );
    for (const [lang, strings] of Object.entries(PASS_LOCALIZATIONS)) {
      pass.localize(lang, strings);
    }
    return pass.getAsBuffer();
  } catch (error) {
    if (error instanceof CodedError) throw error;
    console.error("[wallet] Falló la firma del pase de Apple Wallet:", (error as Error)?.message);
    throw new CodedError(
      ERROR_CODES.WAL_SIGNING_FAILED,
      "No se pudo generar el pase de Apple Wallet.",
      500
    );
  }
};
