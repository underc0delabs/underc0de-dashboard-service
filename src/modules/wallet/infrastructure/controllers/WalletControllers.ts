import { Request, Response } from "express";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { IWalletActions, ApplePassFile } from "../../core/actions/walletActionsProvider.js";

/** Máximo de un INTEGER de Postgres: un id mayor haría fallar la consulta (500). */
const MAX_DB_INT = 2_147_483_647;

/**
 * Id de Users de quien llama, sin consultar la base con un id inválido (antes un
 * id NaN llegaba a Postgres y respondía 500):
 * - token del panel (ids de AdminUsers): 403 UC-WAL-006, la credencial es de miembros;
 * - sin cuenta de la app (token del foro sin cuenta vinculada) o id fuera de
 *   rango: 404 UC-USR-001.
 */
export const getActorId = (req: Request): number => {
  const auth = (req as { auth?: { id?: string | number; isDashboardUser?: boolean } }).auth;
  if (auth?.isDashboardUser) {
    throw new CodedError(
      ERROR_CODES.WAL_MEMBER_ONLY,
      "La credencial en Wallet es para cuentas de la app, no del panel.",
      403
    );
  }
  if (!auth || auth.id == null) {
    throw new CodedError(ERROR_CODES.USR_NOT_FOUND, "No encontramos tu cuenta de la app.", 404);
  }
  const raw = typeof auth.id === "string" ? auth.id.trim() : auth.id;
  const id = typeof raw === "string" && !/^\d+$/.test(raw) ? NaN : Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0 || id > MAX_DB_INT) {
    throw new CodedError(ERROR_CODES.USR_NOT_FOUND, "No encontramos tu cuenta de la app.", 404);
  }
  return id;
};

/** Corre la acción con el id de quien llama; si no hay usuario, responde el error. */
const withActor = <T>(req: Request, res: Response, run: (id: number) => Promise<T>) => {
  let id: number;
  try {
    id = getActorId(req);
  } catch (error) {
    handleError(res, error);
    return null;
  }
  return run(id);
};

const STATUS_BY_NAME: Record<string, number> = {
  UserNotExistException: 404,
  UserNotActiveException: 409,
};

const handleError = (res: Response, error: unknown) => {
  const err = error instanceof Error ? error : new Error(String(error));
  if (err instanceof CodedError) return ErrorResponse(res, err, err.status);
  return ErrorResponse(res, err, STATUS_BY_NAME[err.name]);
};

const sendPkpass = (res: Response, file: ApplePassFile) => {
  res
    .status(200)
    .set({
      "Content-Type": "application/vnd.apple.pkpass",
      "Content-Disposition": 'attachment; filename="underc0de.pkpass"',
      "Last-Modified": file.lastModified.toUTCString(),
      "Cache-Control": "no-store",
    })
    .send(file.buffer);
};

const param = (req: Request, name: string): string => String(req.params[name] ?? "");

/** Web service de PassKit: respuestas sin cuerpo, como espera Wallet. */
const passkitError = (res: Response, error: unknown) => {
  if (error instanceof CodedError && error.status === 404) {
    res.status(404).end();
    return;
  }
  console.error("[wallet] Error en el web service de PassKit:", (error as Error)?.message);
  res.status(500).end();
};

export const WalletControllers = (actions: IWalletActions) => ({
  status(_req: Request, res: Response) {
    SuccessResponse(res, 200, "Estado de Wallet", actions.getStatus());
  },

  applePass(req: Request, res: Response) {
    withActor(req, res, (id) => actions.getApplePass(id))
      ?.then((file) => sendPkpass(res, file))
      .catch((error) => handleError(res, error));
  },

  appleLink(req: Request, res: Response) {
    withActor(req, res, (id) => actions.createAppleDownloadLink(id))
      ?.then((link) => SuccessResponse(res, 200, "Link de descarga generado", link))
      .catch((error) => handleError(res, error));
  },

  appleDownload(req: Request, res: Response) {
    actions
      .downloadApplePassByToken(param(req, "token"))
      .then((file) => sendPkpass(res, file))
      .catch((error) => handleError(res, error));
  },

  googleSaveUrl(req: Request, res: Response) {
    withActor(req, res, (id) => actions.getGoogleSaveUrl(id))
      ?.then((result) => SuccessResponse(res, 200, "Link de Google Wallet generado", result))
      .catch((error) => handleError(res, error));
  },

  // ---- PassKit web service ----

  passkitRegister(req: Request, res: Response) {
    actions
      .registerDevice({
        deviceLibraryIdentifier: param(req, "deviceLibraryIdentifier"),
        passTypeIdentifier: param(req, "passTypeIdentifier"),
        serialNumber: param(req, "serialNumber"),
        authorization: req.header("authorization"),
        pushToken: req.body?.pushToken,
      })
      .then((result) => {
        const status = { created: 201, exists: 200, unauthorized: 401, bad_request: 400 }[result];
        res.status(status).end();
      })
      .catch((error) => passkitError(res, error));
  },

  passkitUnregister(req: Request, res: Response) {
    actions
      .unregisterDevice({
        deviceLibraryIdentifier: param(req, "deviceLibraryIdentifier"),
        passTypeIdentifier: param(req, "passTypeIdentifier"),
        serialNumber: param(req, "serialNumber"),
        authorization: req.header("authorization"),
      })
      .then((ok) => res.status(ok ? 200 : 401).end())
      .catch((error) => passkitError(res, error));
  },

  passkitList(req: Request, res: Response) {
    actions
      .listUpdatedSerials({
        deviceLibraryIdentifier: param(req, "deviceLibraryIdentifier"),
        passTypeIdentifier: param(req, "passTypeIdentifier"),
        passesUpdatedSince:
          typeof req.query.passesUpdatedSince === "string" ? req.query.passesUpdatedSince : undefined,
      })
      .then((result) => {
        if (!result) {
          res.status(204).end();
          return;
        }
        res.status(200).json(result);
      })
      .catch((error) => passkitError(res, error));
  },

  passkitGetPass(req: Request, res: Response) {
    actions
      .getLatestPass({
        passTypeIdentifier: param(req, "passTypeIdentifier"),
        serialNumber: param(req, "serialNumber"),
        authorization: req.header("authorization"),
        ifModifiedSince: req.header("if-modified-since"),
      })
      .then((result) => {
        if (result === "unauthorized") return void res.status(401).end();
        if (result === "not_modified") return void res.status(304).end();
        sendPkpass(res, result);
      })
      .catch((error) => passkitError(res, error));
  },

  passkitLog(req: Request, res: Response) {
    const logs = Array.isArray(req.body?.logs) ? req.body.logs.slice(0, 20) : [];
    for (const line of logs) console.warn("[wallet] PassKit log:", String(line).slice(0, 500));
    res.status(200).end();
  },
});
