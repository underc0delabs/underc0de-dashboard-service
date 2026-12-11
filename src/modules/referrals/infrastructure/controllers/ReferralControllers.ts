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

  /**
   * "¿Te invitó alguien?": carga el código después del alta (p. ej. instaló
   * desde la tienda y el link no llegó a la app). Mismas reglas que en el alta:
   * solo cuentas de menos de 24 h, sin invitador previo y sin auto-referirse.
   */
  claim(req: Request, res: Response) {
    const userId = getAppUserId(req);
    if (userId == null) {
      ErrorResponse(res, new Error("Usuario de la app requerido"), 403);
      return;
    }
    const body = (req.body ?? {}) as { code?: unknown; channel?: unknown };
    actions
      .registerReferral(userId, body.code, body.channel)
      .then(result => {
        if (!result.ok) {
          console.info(`[referrals] claim ${userId} rechazado: ${result.reason}`);
          SuccessResponse(res, 200, "Código no aplicado", {
            ok: false,
            reason: result.reason,
          });
          return;
        }
        SuccessResponse(res, 200, "Código aplicado", {
          ok: true,
          rafflesRewarded: result.rafflesRewarded,
        });
      })
      .catch(error =>
        ErrorResponse(res, error instanceof Error ? error : new Error(String(error))),
      );
  },
});
