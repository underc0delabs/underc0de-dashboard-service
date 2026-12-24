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
 * Se compara contra la URL original (sin query) y distingue mayúsculas: una variante rara de la
 * ruta (que Express igual enrutaría) queda afuera, que es el lado seguro.
 */
const ALLOWED_FOR_GESTION_ROLES: readonly RegExp[] = [
  /^\/api\/v1\/gestion(\/|$)/,
  /^\/api\/v1\/admin-users\/?$/,
  /^\/api\/v1\/admin-users\/\d+\/?$/,
];

export const requestPathOf = (req: Request): string => {
  const raw = (req as any).originalUrl ?? `${(req as any).baseUrl ?? ""}${(req as any).path ?? ""}`;
  return String(raw ?? "").split("?")[0];
};

export const isPathAllowedForGestionRole = (path: string): boolean =>
  ALLOWED_FOR_GESTION_ROLES.some((re) => re.test(path));
