import { readFileSync } from "node:fs";
import { JWT } from "google-auth-library";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import {
  buildGenericClass,
  buildGenericObject,
  GoogleServiceAccount,
  GoogleWalletIds,
  parseServiceAccount,
} from "../../core/domain/googleWalletPass.js";

const API = "https://walletobjects.googleapis.com/walletobjects/v1";
const SCOPE = "https://www.googleapis.com/auth/wallet_object.issuer";

const accountCache = new Map<string, GoogleServiceAccount>();

export const loadServiceAccount = (filePath: string): GoogleServiceAccount => {
  const cached = accountCache.get(filePath);
  if (cached) return cached;
  try {
    const account = parseServiceAccount(readFileSync(filePath, "utf8"));
    accountCache.set(filePath, account);
    return account;
  } catch (error) {
    console.error("[wallet] Service account de Google Wallet ilegible:", (error as Error)?.message);
    throw new CodedError(
      ERROR_CODES.WAL_SIGNING_FAILED,
      "No se pudo generar el pase de Google Wallet.",
      500
    );
  }
};

const clientFor = (account: GoogleServiceAccount) =>
  new JWT({ email: account.client_email, key: account.private_key, scopes: [SCOPE] });

const statusOf = (error: unknown): number =>
  Number((error as any)?.response?.status ?? (error as any)?.status ?? 0);

const ensuredClasses = new Set<string>();

/**
 * Crea la clase genérica si no existe (una vez por proceso). Devuelve false si
 * no se pudo: en ese caso la clase viaja dentro del JWT y Google la crea al guardar.
 */
export const ensureGenericClass = async (
  account: GoogleServiceAccount,
  ids: GoogleWalletIds
): Promise<boolean> => {
  const genericClass = buildGenericClass(ids);
  if (ensuredClasses.has(genericClass.id)) return true;
  const client = clientFor(account);
  try {
    await client.request({ url: `${API}/genericClass/${encodeURIComponent(genericClass.id)}` });
    // Ya existía: la actualizamos para que el diseño del frente quede al día.
    await client.request({
      url: `${API}/genericClass/${encodeURIComponent(genericClass.id)}`,
      method: "PUT",
      data: genericClass,
    });
  } catch (error) {
    if (statusOf(error) !== 404) {
      console.warn("[wallet] No se pudo verificar la clase de Google Wallet:", (error as Error)?.message);
      return false;
    }
    try {
      await client.request({ url: `${API}/genericClass`, method: "POST", data: genericClass });
    } catch (createError) {
      console.warn("[wallet] No se pudo crear la clase de Google Wallet:", (createError as Error)?.message);
      return false;
    }
  }
  ensuredClasses.add(genericClass.id);
  return true;
};

/** Actualiza el objeto ya guardado por el usuario (404 = todavía no lo guardó). */
export const updateGenericObject = async (
  account: GoogleServiceAccount,
  object: ReturnType<typeof buildGenericObject>
): Promise<"updated" | "not_found"> => {
  const client = clientFor(account);
  try {
    await client.request({
      url: `${API}/genericObject/${encodeURIComponent(object.id)}`,
      method: "PUT",
      data: object,
    });
    return "updated";
  } catch (error) {
    if (statusOf(error) === 404) return "not_found";
    throw error;
  }
};
