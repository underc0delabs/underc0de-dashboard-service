import { Request, Response } from "express";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import type { IReferralActions } from "../../core/actions/referralActions.js";

const getAppUserId = (req: Request): number | null => {
  const auth = (req as { auth?: { id?: string; isDashboardUser?: boolean } }).auth;
  if (!auth?.id || auth.isDashboardUser) {
    return null;
  }
  const id = Number(auth.id);
  return Number.isFinite(id) ? id : null;
};

export const ReferralControllers = (actions: IReferralActions) => ({
  getMine(req: Request, res: Response) {
    const userId = getAppUserId(req);
    if (userId == null) {
      ErrorResponse(res, new Error("Usuario de la app requerido"), 403);
      return;
    }
    actions
      .getMine(userId)
      .then(result => SuccessResponse(res, 200, "Referidos obtenidos", result))
      .catch(error =>
        ErrorResponse(res, error instanceof Error ? error : new Error(String(error))),
      );
  },
});
