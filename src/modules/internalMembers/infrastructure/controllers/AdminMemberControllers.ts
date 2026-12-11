import { Request, Response } from "express";
import { UniqueConstraintError } from "sequelize";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { UserNotExistException } from "../../../users/core/exceptions/UserNotExistException.js";
import { MemberConflictException } from "../../core/exceptions/MemberConflictException.js";
import { MemberNotFoundException } from "../../core/exceptions/MemberNotFoundException.js";
import {
  ForumDuplicateException,
  IProvisionAppUserAndMemberAction,
} from "../../core/actions/ProvisionAppUserAndMemberAction.js";
import { IAdminForumAccountLinkActions } from "../../core/actions/AdminForumAccountLinkActions.js";
import { ForumLinkError } from "../../../forumLink/core/manualForumLink.js";
import { IGetMemberBundleByAppUserIdAction } from "../../core/actions/GetMemberBundleByAppUserIdAction.js";
import { IPatchForumLinkByAppUserIdAction } from "../../core/actions/PatchForumLinkByAppUserIdAction.js";
import { IPatchMercadoPagoByAppUserIdAction } from "../../core/actions/PatchMercadoPagoByAppUserIdAction.js";
import { ILinkSubscriptionForAppUserAction } from "../../core/actions/LinkSubscriptionForAppUserAction.js";

const adminIdFromReq = (req: Request): number => {
  const id = Number((req as any).auth?.id);
  if (!Number.isFinite(id)) {
    throw new Error("Admin no identificado");
  }
  return id;
};

export const AdminMemberControllers = (
  provision: IProvisionAppUserAndMemberAction,
  getBundle: IGetMemberBundleByAppUserIdAction,
  patchForum: IPatchForumLinkByAppUserIdAction,
  patchMp: IPatchMercadoPagoByAppUserIdAction,
  linkSub: ILinkSubscriptionForAppUserAction,
  forumLinks: IAdminForumAccountLinkActions
) => ({
  provision(req: Request, res: Response) {
    const adminUserId = adminIdFromReq(req);
    provision
      .execute(req.body, adminUserId)
      .then((result) => {
        SuccessResponse(res, 201, "Usuario y miembro interno creados", result);
      })
      .catch((error) => handleMemberError(res, error));
  },
  getByAppUser(req: Request, res: Response) {
    getBundle
      .execute(req.params.appUserId)
      .then((result) => {
        SuccessResponse(res, 200, "Detalle de miembro", result);
      })
      .catch((error) => handleMemberError(res, error));
  },
  patchForum(req: Request, res: Response) {
    const adminUserId = adminIdFromReq(req);
    patchForum
      .execute(req.params.appUserId, req.body, adminUserId)
      .then((result) => {
        SuccessResponse(res, 200, "Foro vinculado", result);
      })
      .catch((error) => handleMemberError(res, error));
  },
  patchMercadoPago(req: Request, res: Response) {
    const adminUserId = adminIdFromReq(req);
    patchMp
      .execute(req.params.appUserId, req.body, adminUserId)
      .then((result) => {
        SuccessResponse(res, 200, "Mercado Pago actualizado", result);
      })
      .catch((error) => handleMemberError(res, error));
  },
  linkSubscription(req: Request, res: Response) {
    const adminUserId = adminIdFromReq(req);
    linkSub
      .execute(req.params.appUserId, req.body, adminUserId)
      .then((result) => {
        SuccessResponse(res, 200, "Suscripción vinculada", result);
      })
      .catch((error) => handleMemberError(res, error));
  },
  getForumAccountLink(req: Request, res: Response) {
    forumLinks
      .status(req.params.appUserId)
      .then((result) => SuccessResponse(res, 200, "Vínculo con el foro", result))
      .catch((error) => handleMemberError(res, error));
  },
  previewForumMember(req: Request, res: Response) {
    forumLinks
      .previewMember(req.params.idMember)
      .then((result) => SuccessResponse(res, 200, "Miembro del foro", result))
      .catch((error) => handleMemberError(res, error));
  },
  linkForumAccount(req: Request, res: Response) {
    const adminUserId = adminIdFromReq(req);
    forumLinks
      .link(req.params.appUserId, req.body, adminUserId)
      .then((result) => SuccessResponse(res, 201, "Cuenta vinculada con el foro", result))
      .catch((error) => handleMemberError(res, error));
  },
  unlinkForumAccount(req: Request, res: Response) {
    const adminUserId = adminIdFromReq(req);
    forumLinks
      .unlink(req.params.appUserId, req.body, adminUserId)
      .then((result) => SuccessResponse(res, 200, "Cuenta desvinculada del foro", result))
      .catch((error) => handleMemberError(res, error));
  },
});

function handleMemberError(res: Response, error: any) {
  if (error instanceof ForumDuplicateException) {
    // Como ErrorResponse, pero con los miembros del foro que coinciden (email enmascarado).
    return res.status(409).json({
      status: 409,
      success: false,
      msg: error.message,
      code: error.code,
      result: { forumCheck: error.forumCheck, needsConfirmation: true },
      pagination: null,
    });
  }
  if (error instanceof ForumLinkError) {
    if (error.status >= 500) console.warn(`[ForumLink] panel: ${error.reason}`);
    return ErrorResponse(res, error, error.status);
  }
  if (error instanceof MemberConflictException) {
    return ErrorResponse(res, error, 409);
  }
  if (
    error instanceof UserNotExistException ||
    error instanceof MemberNotFoundException
  ) {
    return ErrorResponse(res, error, 404);
  }
  if (error instanceof UniqueConstraintError) {
    return ErrorResponse(
      res,
      new Error("Email, usuario u otro campo único ya existe"),
      409
    );
  }
  return ErrorResponse(
    res,
    error instanceof Error ? error : new Error(String(error)),
    400
  );
}
