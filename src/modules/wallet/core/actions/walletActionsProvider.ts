import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { UserNotActiveException } from "../../../users/core/exceptions/UserNotActiveException.js";
import { UserNotExistException } from "../../../users/core/exceptions/UserNotExistException.js";
import { buildApplePassJson } from "../domain/applePassJson.js";
import {
  buildGenericClass,
  buildGenericObject,
  GoogleServiceAccount,
  signSaveToWalletUrl,
} from "../domain/googleWalletPass.js";
import {
  MemberPassData,
  memberPassFingerprint,
  toMemberPassData,
} from "../domain/memberPass.js";
import {
  AppleWalletConfig,
  ConfigResult,
  GoogleWalletConfig,
} from "../domain/walletConfig.js";
import { IWalletRepository, WalletPassRow } from "../repository/IWalletRepository.js";

/** Puertos externos (firma, APNs, API de Google): se reemplazan en los tests. */
export interface WalletPorts {
  readAppleConfig: () => ConfigResult<AppleWalletConfig>;
  readGoogleConfig: () => ConfigResult<GoogleWalletConfig>;
  getUserById: (userId: number) => Promise<any | null>;
  /** Staff activo (GestionStaff): el pase lleva el distintivo STAFF. Opcional en tests. */
  isStaff?: (userId: number) => Promise<boolean>;
  ensureShareCode: (userId: number) => Promise<string>;
  signApplePass: (passJson: Record<string, unknown>, config: AppleWalletConfig) => Buffer;
  pushPassUpdates: (
    pushTokens: string[],
    config: AppleWalletConfig
  ) => Promise<{ pushToken: string; invalidToken: boolean }[]>;
  loadGoogleServiceAccount: (config: GoogleWalletConfig) => GoogleServiceAccount;
  ensureGoogleClass: (
    account: GoogleServiceAccount,
    config: GoogleWalletConfig
  ) => Promise<boolean>;
  updateGoogleObject: (
    account: GoogleServiceAccount,
    object: ReturnType<typeof buildGenericObject>
  ) => Promise<"updated" | "not_found">;
  now?: () => Date;
}

export const DOWNLOAD_LINK_TTL_MS = 5 * 60 * 1000;
export const DOWNLOAD_PATH = "/api/v1/wallet/apple/download/";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

const sameSecret = (a: string, b: string): boolean => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

/** "ApplePass <token>" → token. */
export const parseApplePassAuthorization = (header: string | undefined): string | null => {
  const match = /^ApplePass\s+(\S+)$/.exec(header?.trim() ?? "");
  return match ? match[1] : null;
};

export interface ApplePassFile {
  buffer: Buffer;
  serialNumber: string;
  lastModified: Date;
}

export type RegisterResult = "created" | "exists" | "unauthorized";

export const WalletActions = (repo: IWalletRepository, ports: WalletPorts) => {
  const now = () => (ports.now ? ports.now() : new Date());

  const requireApple = (): AppleWalletConfig => {
    const result = ports.readAppleConfig();
    if (!result.ok) {
      console.warn(`[wallet] Apple Wallet sin configurar; faltan: ${result.missing.join(", ")}`);
      throw new CodedError(
        ERROR_CODES.WAL_APPLE_NOT_CONFIGURED,
        "La credencial en Apple Wallet todavía no está disponible.",
        503
      );
    }
    return result.config;
  };

  const requireGoogle = (): GoogleWalletConfig => {
    const result = ports.readGoogleConfig();
    if (!result.ok) {
      console.warn(`[wallet] Google Wallet sin configurar; faltan: ${result.missing.join(", ")}`);
      throw new CodedError(
        ERROR_CODES.WAL_GOOGLE_NOT_CONFIGURED,
        "La credencial en Google Wallet todavía no está disponible.",
        503
      );
    }
    return result.config;
  };

  const requireUpdates = (): AppleWalletConfig => {
    const result = ports.readAppleConfig();
    if (!result.ok || !result.config.updatesEnabled) {
      throw new CodedError(
        ERROR_CODES.WAL_UPDATES_DISABLED,
        "Las actualizaciones de la credencial en Wallet están desactivadas.",
        404
      );
    }
    return result.config;
  };

  const loadMemberData = async (
    userId: number,
    publicBaseUrl: string
  ): Promise<{ data: MemberPassData; fingerprint: string } | null> => {
    const user = await ports.getUserById(userId);
    if (!user) return null;
    if (user.status === false) throw new UserNotActiveException();
    const shareCode = await ports.ensureShareCode(userId);
    const isStaff = ports.isStaff ? await ports.isStaff(userId).catch(() => false) : false;
    const data = toMemberPassData(user, shareCode, publicBaseUrl, { isStaff });
    return { data, fingerprint: memberPassFingerprint(data) };
  };

  const requireMemberData = async (userId: number, publicBaseUrl: string) => {
    const loaded = await loadMemberData(userId, publicBaseUrl);
    if (!loaded) throw new UserNotExistException();
    return loaded;
  };

  /** Avisa a los dispositivos (APNs) y a Google que el pase cambió. */
  const propagateUpdate = async (pass: WalletPassRow, data: MemberPassData) => {
    const apple = ports.readAppleConfig();
    if (apple.ok && apple.config.updatesEnabled) {
      const tokens = await repo.listPushTokensForSerial(pass.serialNumber);
      if (tokens.length) {
        const results = await ports.pushPassUpdates(tokens, apple.config);
        for (const r of results.filter((x) => x.invalidToken)) {
          await repo.deleteRegistrationsByPushToken(r.pushToken);
        }
      }
    }
    const google = ports.readGoogleConfig();
    if (google.ok && pass.googleObjectIssued) {
      const account = ports.loadGoogleServiceAccount(google.config);
      await ports.updateGoogleObject(
        account,
        buildGenericObject(data, google.config, google.config.logoUrl)
      );
    }
  };

  /**
   * Deja el registro del pase alineado con los datos actuales. Si la huella
   * cambió, mueve el tag de actualización y (opcional) avisa a los dispositivos.
   */
  const syncPass = async (
    userId: number,
    data: MemberPassData,
    fingerprint: string,
    { propagate }: { propagate: boolean }
  ): Promise<WalletPassRow> => {
    const pass = await repo.ensurePass(userId, fingerprint);
    if (pass.fingerprint === fingerprint) return pass;
    const at = now();
    await repo.markPassUpdated(pass.serialNumber, fingerprint, at);
    const updated = { ...pass, fingerprint, passUpdatedAt: at };
    if (propagate) await propagateUpdate(updated, data);
    return updated;
  };

  const buildApplePassFile = async (
    userId: number,
    config: AppleWalletConfig
  ): Promise<ApplePassFile> => {
    const { data, fingerprint } = await requireMemberData(userId, config.publicBaseUrl);
    const pass = await syncPass(userId, data, fingerprint, { propagate: true });
    const passJson = buildApplePassJson(data, {
      passTypeIdentifier: config.passTypeIdentifier,
      teamIdentifier: config.teamIdentifier,
      organizationName: config.organizationName,
      serialNumber: pass.serialNumber,
      webServiceURL: config.webServiceURL,
      authenticationToken: pass.authenticationToken,
    });
    return {
      buffer: ports.signApplePass(passJson, config),
      serialNumber: pass.serialNumber,
      lastModified: pass.passUpdatedAt,
    };
  };

  const authorizedPass = async (
    passTypeIdentifier: string,
    serialNumber: string,
    authorization: string | undefined,
    config: AppleWalletConfig
  ): Promise<WalletPassRow | null> => {
    if (passTypeIdentifier !== config.passTypeIdentifier) return null;
    const token = parseApplePassAuthorization(authorization);
    if (!token) return null;
    const pass = await repo.findPassBySerial(serialNumber);
    if (!pass || !sameSecret(token, pass.authenticationToken)) return null;
    return pass;
  };

  return {
    /** Qué botones puede mostrar la app (nunca falla). */
    getStatus() {
      const apple = ports.readAppleConfig();
      const google = ports.readGoogleConfig();
      return {
        apple: { available: apple.ok, updates: apple.ok && apple.config.updatesEnabled },
        google: { available: google.ok },
      };
    },

    /** .pkpass firmado del usuario autenticado. */
    async getApplePass(userId: number): Promise<ApplePassFile> {
      return buildApplePassFile(userId, requireApple());
    },

    /**
     * Link de descarga de un solo uso (5 min) para abrir en Safari, que muestra
     * la hoja nativa "Agregar a Apple Wallet" sin módulos nativos en la app.
     */
    async createAppleDownloadLink(userId: number) {
      const config = requireApple();
      const { data, fingerprint } = await requireMemberData(userId, config.publicBaseUrl);
      await syncPass(userId, data, fingerprint, { propagate: true });
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(now().getTime() + DOWNLOAD_LINK_TTL_MS);
      await repo.setDownloadToken(userId, sha256(token), expiresAt);
      return { url: `${config.publicBaseUrl}${DOWNLOAD_PATH}${token}`, expiresAt };
    },

    async downloadApplePassByToken(token: string): Promise<ApplePassFile> {
      const config = requireApple();
      const userId = /^[\w-]{20,128}$/.test(token)
        ? await repo.consumeDownloadToken(sha256(token), now())
        : null;
      if (userId == null) {
        throw new CodedError(
          ERROR_CODES.WAL_DOWNLOAD_LINK_INVALID,
          "El link para agregar la credencial venció o ya se usó. Volvé a pedirlo desde la app.",
          404
        );
      }
      return buildApplePassFile(userId, config);
    },

    /** URL "Save to Google Wallet" con el JWT firmado por la service account. */
    async getGoogleSaveUrl(userId: number) {
      const config = requireGoogle();
      const account = ports.loadGoogleServiceAccount(config);
      const { data, fingerprint } = await requireMemberData(userId, config.publicBaseUrl);
      await syncPass(userId, data, fingerprint, { propagate: true });
      const classReady = await ports.ensureGoogleClass(account, config);
      let saveUrl: string;
      try {
        saveUrl = signSaveToWalletUrl({
          serviceAccount: account,
          object: buildGenericObject(data, config, config.logoUrl),
          genericClass: classReady ? null : buildGenericClass(config),
          origins: config.origins,
          now: now(),
        });
      } catch (error) {
        console.error("[wallet] Falló la firma del JWT de Google Wallet:", (error as Error)?.message);
        throw new CodedError(
          ERROR_CODES.WAL_SIGNING_FAILED,
          "No se pudo generar el pase de Google Wallet.",
          500
        );
      }
      await repo.setGoogleObjectIssued(userId);
      return { saveUrl };
    },

    /** Listener del hook: el usuario pudo haber cambiado nombre, nivel o QR. */
    async onUserMaybeChanged(userId: number): Promise<void> {
      const apple = ports.readAppleConfig();
      const google = ports.readGoogleConfig();
      if (!apple.ok && !google.ok) return;
      const pass = await repo.findPassByUserId(userId);
      if (!pass) return;
      const baseUrl = apple.ok ? apple.config.publicBaseUrl : google.ok ? google.config.publicBaseUrl : "";
      let loaded;
      try {
        loaded = await loadMemberData(userId, baseUrl);
      } catch {
        return; // usuario inactivo: el pase queda como estaba
      }
      if (!loaded) return;
      await syncPass(userId, loaded.data, loaded.fingerprint, { propagate: true });
    },

    // ---- Web service de PassKit (lo llama Wallet, no la app) ----

    async registerDevice(params: {
      deviceLibraryIdentifier: string;
      passTypeIdentifier: string;
      serialNumber: string;
      authorization: string | undefined;
      pushToken: unknown;
    }): Promise<RegisterResult | "bad_request"> {
      const config = requireUpdates();
      const pass = await authorizedPass(
        params.passTypeIdentifier,
        params.serialNumber,
        params.authorization,
        config
      );
      if (!pass) return "unauthorized";
      const pushToken = typeof params.pushToken === "string" ? params.pushToken.trim() : "";
      if (!pushToken || pushToken.length > 256 || params.deviceLibraryIdentifier.length > 128) {
        return "bad_request";
      }
      const created = await repo.upsertRegistration({
        deviceLibraryIdentifier: params.deviceLibraryIdentifier,
        pushToken,
        passTypeIdentifier: params.passTypeIdentifier,
        serialNumber: params.serialNumber,
      });
      return created ? "created" : "exists";
    },

    async unregisterDevice(params: {
      deviceLibraryIdentifier: string;
      passTypeIdentifier: string;
      serialNumber: string;
      authorization: string | undefined;
    }): Promise<boolean> {
      const config = requireUpdates();
      const pass = await authorizedPass(
        params.passTypeIdentifier,
        params.serialNumber,
        params.authorization,
        config
      );
      if (!pass) return false;
      await repo.deleteRegistration(
        params.deviceLibraryIdentifier,
        params.passTypeIdentifier,
        params.serialNumber
      );
      return true;
    },

    /** null = 204 (nada nuevo). El tag es passUpdatedAt en milisegundos. */
    async listUpdatedSerials(params: {
      deviceLibraryIdentifier: string;
      passTypeIdentifier: string;
      passesUpdatedSince?: string;
    }): Promise<{ serialNumbers: string[]; lastUpdated: string } | null> {
      const config = requireUpdates();
      if (params.passTypeIdentifier !== config.passTypeIdentifier) return null;
      const passes = await repo.listRegistrationsForDevice(
        params.deviceLibraryIdentifier,
        params.passTypeIdentifier
      );
      if (!passes.length) return null;

      // Por si algún cambio no pasó por el hook: recalcular antes de responder.
      const refreshed: WalletPassRow[] = [];
      for (const pass of passes) {
        const loaded = await loadMemberData(pass.userId, config.publicBaseUrl).catch(() => null);
        refreshed.push(
          loaded
            ? await syncPass(pass.userId, loaded.data, loaded.fingerprint, { propagate: false })
            : pass
        );
      }

      const since = Number(params.passesUpdatedSince);
      const changed = Number.isFinite(since) && params.passesUpdatedSince
        ? refreshed.filter((p) => p.passUpdatedAt.getTime() > since)
        : refreshed;
      if (!changed.length) return null;
      const lastUpdated = Math.max(...refreshed.map((p) => p.passUpdatedAt.getTime()));
      return {
        serialNumbers: changed.map((p) => p.serialNumber),
        lastUpdated: String(lastUpdated),
      };
    },

    /** "unauthorized" = 401, "not_modified" = 304. */
    async getLatestPass(params: {
      passTypeIdentifier: string;
      serialNumber: string;
      authorization: string | undefined;
      ifModifiedSince?: string;
    }): Promise<ApplePassFile | "unauthorized" | "not_modified"> {
      const config = requireUpdates();
      const pass = await authorizedPass(
        params.passTypeIdentifier,
        params.serialNumber,
        params.authorization,
        config
      );
      if (!pass) return "unauthorized";
      const file = await buildApplePassFile(pass.userId, config);
      const since = params.ifModifiedSince ? Date.parse(params.ifModifiedSince) : NaN;
      if (
        Number.isFinite(since) &&
        Math.floor(file.lastModified.getTime() / 1000) <= Math.floor(since / 1000)
      ) {
        return "not_modified";
      }
      return file;
    },
  };
};

export type IWalletActions = ReturnType<typeof WalletActions>;
