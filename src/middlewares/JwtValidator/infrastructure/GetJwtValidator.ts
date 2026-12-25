import { ERROR_CODES } from "../../../helpers/errorCodes.js";
import { normalizeExternalAvatar } from "../../../helpers/externalAvatar.js";
import axios from "axios";
import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";

import configs from "../../../configs.js";
import { IAdminUserRepository } from "../../../modules/adminUsers/core/repository/IAdminUserRepository.js";
import { IUserRepository } from "../../../modules/users/core/repository/IMongoUserRepository.js";
import { IJwtValidator } from "../../JwtValidator/core/IJwtValidator.js";
import type { IForumAccountResolver } from "../../../modules/forumLink/core/forumAccountResolver.js";
import { toAuthRole } from "../../../modules/adminUsers/core/domain/adminRoles.js";
import { effectivePermissions } from "../../../modules/adminUsers/core/domain/permissions.js";
import { fingerprintMatches, passwordFingerprint } from "../../../modules/adminUsers/core/domain/passwordFingerprint.js";
import { panelMayAccess, requestPathOf } from "../../panelRoutePermissions.js";

/**
 * Resolver por defecto (vínculo por id_member en "ForumAccountLinks"). Se arma al
 * primer uso con imports dinámicos: importar el validador no abre conexiones.
 */
const defaultForumAccountResolver = (userRepository: IUserRepository): IForumAccountResolver => {
  let built: Promise<IForumAccountResolver> | null = null;
  const get = () =>
    (built ??= (async () => {
      const [{ ForumAccountResolver }, { ForumLinkRepository }, { findForumMemberById, otherForumMemberMatches }] = await Promise.all([
        import("../../../modules/forumLink/core/forumAccountResolver.js"),
        import("../../../modules/forumLink/infrastructure/forumLinkRepository.js"),
        import("../../../helpers/forumSmfDb.js"),
      ]);
      return ForumAccountResolver({
        users: userRepository as any,
        links: ForumLinkRepository(),
        findMember: async (id) => {
          const m = await findForumMemberById(id);
          return m
            ? {
                idMember: m.idMember,
                memberName: m.memberName,
                email: m.email,
                registeredAt: Number(m.registeredAt ?? 0),
                isActivated: m.isActivated,
              }
            : null;
        },
        otherMemberMatches: otherForumMemberMatches,
      });
    })());
  return { resolve: async (identity, claimed) => (await get()).resolve(identity, claimed) };
};

export type AuthPayload = {
  id: string;
  isAdmin: boolean;
  isDashboardUser?: boolean;
  /**
   * Solo usuarios del panel: rol guardado en minúscula ("admin" | "editor" | "gestionadmin" |
   * "gestion" | "ucday"). Para autorizar solo cuenta "admin" (todo); el resto va por `permisos`.
   */
  role?: string;
  /** Solo usuarios del panel que no son Admin: permisos (páginas) leídos de la base en este request. */
  permisos?: string[];
  /** Si el token es del foro: su email y nombre de usuario. */
  forumEmail?: string;
  forumMemberName?: string;
};

const getAdminRecordField = (adminUser: any, key: string): unknown => {
  if (!adminUser || typeof adminUser !== "object") return undefined;
  if (typeof adminUser.get === "function") return adminUser.get(key);
  if (typeof adminUser.toJSON === "function") return adminUser.toJSON()[key];
  return adminUser[key];
};

const isActiveAccount = (status: unknown): boolean => status !== false;

const getAdminRecordStatus = (adminUser: unknown): unknown => {
  if (!adminUser || typeof adminUser !== "object") {
    return undefined;
  }
  const record = adminUser as {
    status?: unknown;
    get?: (key: string) => unknown;
    toJSON?: () => { status?: unknown };
  };
  if (typeof record.get === "function") {
    return record.get("status");
  }
  if (typeof record.toJSON === "function") {
    return record.toJSON().status;
  }
  return record.status;
};

/**
 * `onAppUserAuthenticated` se llama (sin esperar) cuando el request queda autenticado como
 * usuario de la app (no del panel). Se usa para registrar la actividad diaria.
 */
const getJwtValidator = (
  adminUserRepository: IAdminUserRepository,
  userRepository: IUserRepository,
  onAppUserAuthenticated?: (userId: string) => unknown,
  forumAccountResolver: IForumAccountResolver = defaultForumAccountResolver(userRepository)
): IJwtValidator => {
  const notifyAppUser = (auth: { id?: unknown; isDashboardUser?: boolean } | undefined) => {
    if (!onAppUserAuthenticated || !auth || auth.isDashboardUser || auth.id == null) return;
    try {
      void Promise.resolve(onAppUserAuthenticated(String(auth.id))).catch(() => {});
    } catch {
      // Medir actividad nunca debe romper la autenticación.
    }
  };

  const jwtValidator = async (req: Request, res: Response, nextMiddleware: NextFunction) => {
    const bearerHeader = req.header("authorization");
    if (!bearerHeader) {
      return res.status(401).json({
        status: 401,
        success: false,
        msg: "No hay token en la petición",
        code: ERROR_CODES.AUTH_NO_TOKEN,
        type: "auth",
      });
    }
    const bearer = bearerHeader.split(" ");
    const token = bearer[1];

    if (!token) {
      return res.status(401).json({
        status: 401,
        success: false,
        msg: "Se necesita el prefijo Bearer",
        code: ERROR_CODES.AUTH_BAD_PREFIX,
        type: "auth",
      });
    }

    const secret = configs.secret_key;
    const forumSecret = (configs as any).forum_jwt_secret as string | undefined;
    const forumApiUrl = (configs as any).forum_api_url as string | undefined;
    if (!secret && !forumSecret && !forumApiUrl?.trim()) {
      return res.status(500).json({
        status: 500,
        success: false,
        msg: "Configuración de JWT no disponible",
        code: ERROR_CODES.AUTH_NOT_CONFIGURED,
        type: "auth",
      });
    }

    let lastError: Error | null = null;

    /**
     * X-App-Auth-Key + X-User-Id ya no autentican por sí solos: la clave viaja
     * dentro de la app, así que cualquiera podía extraerla y actuar como otro
     * usuario. X-User-Id solo se acepta si coincide con la identidad del Bearer.
     * Con un token del foro, la cuenta la decide el vínculo por id_member
     * (forumLink): X-User-Id solo sirve como preferencia la primera vez.
     */
    const appSecret = (configs as any).app_auth_secret as string | null;
    const appKeyHeader = req.header("x-app-auth-key")?.trim?.();
    const claimedUserId =
      appSecret && appKeyHeader === appSecret
        ? req.header("x-user-id")?.trim?.() || null
        : null;

    let forumIdentity: { email: string; memberName: string } | null = null;

    /** Cuenta de la app del miembro del foro del token (o null), vía vínculo por id_member. */
    const resolveForumAccount = (idMember: unknown) =>
      forumAccountResolver.resolve(
        { idMember, email: forumIdentity?.email ?? "", memberName: forumIdentity?.memberName ?? "" },
        claimedUserId,
      );

    const reject401 = (msg = "Token no válido") => {
      res.status(401).json({
        status: 401,
        success: false,
        msg,
        code: ERROR_CODES.AUTH_CLAIM_MISMATCH,
        type: "auth",
      });
      return true as const;
    };

    const accept = async (): Promise<true> => {
      if (forumIdentity && (req as any).auth) {
        (req as any).auth.forumEmail = forumIdentity.email;
        (req as any).auth.forumMemberName = forumIdentity.memberName;
      }
      const auth = (req as any).auth as (AuthPayload & { isNewUser?: boolean }) | undefined;
      if (claimedUserId && !auth?.isDashboardUser) {
        if (String(auth?.id ?? "") !== claimedUserId) {
          console.warn("[Auth] X-User-Id no coincide con el token", req.method, req.path);
          return reject401();
        }
      }
      notifyAppUser((req as any).auth);
      nextMiddleware();
      return true;
    };

    /**
     * Versiones publicadas de la app no podían renovar el JWT del dashboard
     * (leían mal la respuesta del refresh) y dependían de X-User-Id. Para no
     * cortarles la sesión: un JWT de la app firmado por nosotros, vencido hace
     * menos de APP_EXPIRED_TOKEN_GRACE_DAYS y del mismo usuario que X-User-Id.
     */
    const tryExpiredAppTokenWithClaim = async (): Promise<boolean> => {
      if (!claimedUserId || !secret) return false;
      if ((lastError as Error | null)?.name !== "TokenExpiredError") return false;
      try {
        const decoded = jwt.verify(token, secret, { ignoreExpiration: true }) as {
          id?: string | number;
          typ?: string;
          exp?: number;
        };
        if (decoded.typ && decoded.typ !== "app") return false;
        if (String(decoded.id ?? "") !== claimedUserId || !decoded.exp) return false;
        const graceDays = Number(process.env.APP_EXPIRED_TOKEN_GRACE_DAYS) || 90;
        if (Date.now() - decoded.exp * 1000 > graceDays * 24 * 60 * 60 * 1000) return false;
        const user: any = await userRepository.getById(claimedUserId);
        if (!user || user.status === false) return false;
        (req as any).auth = { id: claimedUserId, isAdmin: false } as AuthPayload;
        notifyAppUser((req as any).auth);
        nextMiddleware();
        return true;
      } catch {
        return false;
      }
    };

    const tryDashboardToken = async (): Promise<boolean> => {
      if (!secret) return false;
      try {
        const decoded = jwt.verify(token, secret) as { id: string | number; typ?: string };
        const id = String(decoded.id);
        // Los ids de AdminUsers y Users se superponen (1, 2, 3...). Antes se buscaba primero
        // en AdminUsers, así que un usuario de la app con el mismo id que un admin obtenía
        // permisos de admin. Ahora solo los tokens emitidos por el login del panel
        // (typ: "admin") se resuelven contra AdminUsers; el resto, solo contra Users.
        if (decoded.typ === "admin") {
          const pwv = (decoded as { pwv?: unknown }).pwv;
          // Con huella de contraseña (tokens desde el 24/12/2026) se lee el hash para compararla;
          // los tokens anteriores (sin pwv) siguen valiendo hasta que vencen.
          const adminUser =
            pwv !== undefined && typeof adminUserRepository.getOne === "function"
              ? await adminUserRepository.getOne({ id }, true)
              : await adminUserRepository.getById(id);
          if (!adminUser || !isActiveAccount(getAdminRecordStatus(adminUser))) {
            return false;
          }
          if (pwv !== undefined) {
            const hash = getAdminRecordField(adminUser, "password");
            if (typeof hash !== "string" || !fingerprintMatches(passwordFingerprint(hash, secret), pwv)) {
              return false;
            }
          }
          const role = toAuthRole(getAdminRecordField(adminUser, "rol"));
          if (!role) return false;
          // Permisos leídos de la base en cada request: un cambio vale desde el próximo pedido,
          // sin esperar a que venza el token (los tokens viejos no traen permisos: no hace falta).
          const permisos =
            role === "admin"
              ? undefined
              : effectivePermissions({
                  rol: getAdminRecordField(adminUser, "rol"),
                  permisos: getAdminRecordField(adminUser, "permisos"),
                  accesoUcday: getAdminRecordField(adminUser, "accesoUcday"),
                });
          const auth = {
            id,
            // Toda cuenta del panel es "admin" para las rutas de la app; qué rutas alcanza lo
            // decide la tabla de permisos (abajo y en requirePanelAccess).
            isAdmin: true,
            isDashboardUser: true,
            role,
            ...(permisos ? { permisos } : {}),
          } as AuthPayload;
          if (!panelMayAccess(auth, req.method, requestPathOf(req))) {
            // Lista de permitidos: fuera de las secciones que tiene la cuenta (y de su perfil), nada.
            res.status(403).json({
              status: 403,
              success: false,
              msg: "Tu cuenta no tiene permiso para esta sección",
              code: ERROR_CODES.AUTH_ROLE_FORBIDDEN,
              type: "auth",
            });
            return true;
          }
          (req as any).auth = auth;
          return accept();
        }
        if (decoded.typ && decoded.typ !== "app") return false;
        const appUser = await userRepository.getById(id);
        if (appUser && (appUser as any).status !== false) {
          (req as any).auth = {
            id,
            isAdmin: false,
            isDashboardUser: false,
          } as AuthPayload;
          return accept();
        }
      } catch (err: any) {
        if (err?.name === "TokenExpiredError" || !lastError) lastError = err;
      }
      return false;
    };

    const tryForumToken = async (): Promise<boolean> => {
      if (!forumSecret?.trim()) return false;
      try {
        const decoded = jwt.verify(token, forumSecret) as {
          data?: { email?: string; member_name?: string; id_member?: string | number };
          email?: string;
        };
        const email = (decoded.data?.email ?? decoded.email)?.trim?.();
        if (!email) return false;
        forumIdentity = {
          email,
          memberName: String(decoded.data?.member_name ?? "").trim(),
        };
        const resolved = await resolveForumAccount(decoded.data?.id_member);
        // Sin cuenta vinculable: sigue tryForumTokenViaApi (alta nueva) o 401.
        if (!resolved.userId) return false;
        (req as any).auth = { id: resolved.userId, isAdmin: false } as AuthPayload;
        return accept();
      } catch (err: any) {
        if (err?.name === "TokenExpiredError" || !lastError) lastError = err;
        return false;
      }
    };

    const tryForumTokenViaApi = async (): Promise<boolean> => {
      const forumApiUrl = (configs as any).forum_api_url as string | undefined;
      if (!forumApiUrl?.trim()) return false;
      try {
        const res = await axios.get(`${forumApiUrl}?action=userData`, {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          timeout: 5000,
          validateStatus: () => true,
        });
        if (res.status < 200 || res.status >= 300) {
          return false;
        }
        const data = res.data;
        const payload = data?.data ?? data?.result ?? data;
        const email = (
          payload?.email_address ??
          payload?.email ??
          data?.email_address ??
          data?.email
        )?.trim?.();
        if (!email) {
          return false;
        }
        forumIdentity = {
          email,
          memberName: String(payload?.member_name ?? payload?.memberName ?? "").trim(),
        };
        const resolved = await resolveForumAccount(payload?.id_member);
        if (resolved.userId === null && resolved.emailTaken) {
          // Ya hay una cuenta de la app con ese email, pero este miembro no puede
          // abrirla (vinculada a otro miembro o creada antes que él).
          return false;
        }
        if (resolved.userId === null) {
          const memberName = (payload?.member_name ?? payload?.memberName ?? email.split("@")[0])?.trim?.() || "Usuario";
          const forumId = payload?.id_member ?? "";
          const username = memberName || `forum_${forumId || email.replace(/[^a-zA-Z0-9]/g, "_")}`;
          (req as any).auth = {
            isNewUser: true,
            email,
            memberName: username,
            forumId: String(forumId),
            // Para precargar la cuenta de la app en el alta (POST /users).
            forumAvatar: normalizeExternalAvatar(payload?.avatar),
          };
          return accept();
        }
        (req as any).auth = { id: resolved.userId, isAdmin: false } as AuthPayload;
        return accept();
      } catch (err: any) {
        return false;
      }
    };

    try {
      if (await tryDashboardToken()) return;
      if (await tryForumToken()) return;
      if (await tryForumTokenViaApi()) return;
      if (await tryExpiredAppTokenWithClaim()) return;

      if (claimedUserId) {
        console.warn("[Auth] 401 app-key sin token válido", req.method, req.path);
      }

      const err = lastError as Error | null;
      const isExpired = err?.name === "TokenExpiredError";
      return res.status(401).json({
        status: 401,
        success: false,
        msg: isExpired ? "Sesión expirada" : "Token no válido",
        code: isExpired ? ERROR_CODES.AUTH_EXPIRED : ERROR_CODES.AUTH_INVALID_TOKEN,
        type: "auth",
      });
    } catch (error: any) {
      return res.status(401).json({
        status: 401,
        success: false,
        msg: error?.name === "TokenExpiredError" ? "Sesión expirada" : "Token no válido",
        code:
          error?.name === "TokenExpiredError"
            ? ERROR_CODES.AUTH_EXPIRED
            : ERROR_CODES.AUTH_INVALID_TOKEN,
        type: "auth",
      });
    }
  };

  return jwtValidator;
};

export default getJwtValidator;