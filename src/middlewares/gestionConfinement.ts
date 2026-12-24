import type { Request } from "express";

/**
 * Los roles Gestion y GestionAdmin solo pueden usar la gestión interna y su cuenta del panel.
 * Es una lista de permitidos (todo lo demás es 403), así una ruta nueva de la app nunca queda
 * abierta para ellos por olvidarse de un guard. Lo aplica el jwtValidator a los tokens del panel.
 *
 * - /api/v1/gestion y todo lo que cuelga.
 * - /api/v1/admin-users y /api/v1/admin-users/:id (listar, crear, ver, editar y borrar; cada
 *   acción revisa además qué cuentas puede tocar ese rol). NO /admin-users/users-metrics.
 *
 * El rol UcDay (Underc0de Day) tiene su propia lista: /api/v1/ucday y su cuenta
 * (/api/v1/admin-users/:id; la acción solo le deja ver y editar la suya). Una cuenta de gestión
 * con acceso a Underc0de Day (accesoUcday) suma /api/v1/ucday a su lista.
 *
 * Se compara contra la URL original (sin query) y distingue mayúsculas: una variante rara de la
 * ruta (que Express igual enrutaría) queda afuera, que es el lado seguro.
 */
const ALLOWED_FOR_GESTION_ROLES: readonly RegExp[] = [
  /^\/api\/v1\/gestion(\/|$)/,
  /^\/api\/v1\/admin-users\/?$/,
  /^\/api\/v1\/admin-users\/\d+\/?$/,
];

const UCDAY_PATH = /^\/api\/v1\/ucday(\/|$)/;

const ALLOWED_FOR_UCDAY_ROLE: readonly RegExp[] = [UCDAY_PATH, /^\/api\/v1\/admin-users\/\d+\/?$/];

export const requestPathOf = (req: Request): string => {
  const raw = (req as any).originalUrl ?? `${(req as any).baseUrl ?? ""}${(req as any).path ?? ""}`;
  return String(raw ?? "").split("?")[0];
};

export const isPathAllowedForGestionRole = (path: string): boolean =>
  ALLOWED_FOR_GESTION_ROLES.some((re) => re.test(path));

export const isPathAllowedForUcdayRole = (path: string): boolean => ALLOWED_FOR_UCDAY_ROLE.some((re) => re.test(path));

export const isUcdayPath = (path: string): boolean => UCDAY_PATH.test(path);
