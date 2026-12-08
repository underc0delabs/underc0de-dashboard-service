import { Request, Response } from "express";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { CodedError } from "../../../../helpers/errorCodes.js";
import { IWalletActions, ApplePassFile } from "../../core/actions/walletActionsProvider.js";

const getActorId = (req: Request): number =>
  Number((req as { auth?: { id?: string } }).auth?.id);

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
    actions
      .getApplePass(getActorId(req))
      .then((file) => sendPkpass(res, file))
      .catch((error) => handleError(res, error));
  },

  appleLink(req: Request, res: Response) {
    actions
      .createAppleDownloadLink(getActorId(req))
      .then((link) => SuccessResponse(res, 200, "Link de descarga generado", link))
      .catch((error) => handleError(res, error));
  },

  appleDownload(req: Request, res: Response) {
    actions
      .downloadApplePassByToken(param(req, "token"))
      .then((file) => sendPkpass(res, file))
      .catch((error) => handleError(res, error));
  },

  googleSaveUrl(req: Request, res: Response) {
    actions
      .getGoogleSaveUrl(getActorId(req))
      .then((result) => SuccessResponse(res, 200, "Link de Google Wallet generado", result))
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
