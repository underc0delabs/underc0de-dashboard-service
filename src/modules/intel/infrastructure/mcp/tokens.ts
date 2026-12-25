import { randomBytes } from "node:crypto";
import { effectivePermissions, INTEL_PAGES } from "../../../adminUsers/core/domain/permissions.js";
import { IntelError } from "../../core/errores.js";
import { sha256 } from "../../core/validar.js";
import type { IntelActor } from "../auditoria.js";
import { dbExec, dbInsertId, dbOne, dbRows } from "../db.js";

/**
 * Tokens del servidor MCP de Intelligence (intel_mcp_tokens). Antes en intel/vistas/configuracion.php.
 *
 * - Formato: "u0i_" + 48 hex (24 bytes aleatorios). En la base solo queda el SHA-256 (hex) y los
 *   primeros 12 caracteres (prefijo) para reconocerlo en el panel. El token en claro se devuelve
 *   UNA sola vez, al crearlo.
 * - Mejora pedida por el dueño: cada token queda atado a la cuenta del panel que lo creó
 *   (creado_por_admin_id). Deja de valer si esa cuenta ya no existe, está inactiva (status=false)
 *   o ya no es Admin ni tiene todas las páginas de Intelligence (el MCP las cubre todas; se mira
 *   en cada uso, así sacarle un permiso a la cuenta corta sus tokens al instante). Los tokens importados del sistema viejo no tienen
 *   cuenta (NULL) y siguen valiendo hasta que se revoquen.
 * - La auditoría (crear_token_mcp / revocar_token_mcp, mismos nombres que el PHP) la registra la
 *   sección Configuración, que es la que conoce el pedido del admin: acá no se audita para no
 *   duplicar las filas.
 */

export const TOKEN_RE = /^u0i_[A-Za-z0-9_-]{20,100}$/;
export const NOMBRE_TOKEN_RE = /^[a-z0-9][a-z0-9._-]{2,39}$/i;
/** ¿Puede respaldar tokens MCP? Admin, o quien tiene todas las páginas de Intelligence. */
export const cuentaCubreIntel = (c: { rol?: unknown; permisos?: unknown; accesoUcday?: unknown }): boolean => {
  if (String(c.rol ?? "") === "Admin") return true;
  const mine = new Set(effectivePermissions(c));
  return INTEL_PAGES.every((k) => mine.has(k));
};

export type TokenFila = {
  id: number;
  nombre: string;
  prefijo: string;
  permite_escritura: boolean;
  creado_por: string;
  creado_por_admin_id: number | null;
  creado_en: Date | string;
  ultimo_uso: Date | string | null;
  revocado_en: Date | string | null;
  /** Datos de la cuenta creadora (LEFT JOIN "AdminUsers"): null si no existe. */
  admin_id?: number | null;
  admin_status?: boolean | null;
  admin_rol?: string | null;
  admin_permisos?: string | null;
  admin_acceso_ucday?: boolean | null;
};

/** Booleano de Postgres/MySQL (true, 1, "1", "t", "true"). */
export const esVerdadero = (v: unknown): boolean => v === true || v === 1 || v === "1" || v === "t" || v === "true";

/** Token nuevo: 'u0i_' + 48 hex. */
export const generarToken = (): string => `u0i_${randomBytes(24).toString("hex")}`;

export const hashToken = (token: string): string => sha256(token);

/**
 * ¿La cuenta que creó el token lo sigue respaldando? (parte pura)
 *  - sin cuenta asociada: no (el importador revoca los tokens viejos cuyo creador no tiene cuenta en el panel);
 *  - la cuenta no existe, está inactiva o no es Admin ni tiene todas las páginas de Intelligence: no.
 */
export const creadorVigente = (
  t: Pick<TokenFila, "creado_por_admin_id" | "admin_id" | "admin_status" | "admin_rol" | "admin_permisos">,
): boolean => {
  if (t.creado_por_admin_id === null || t.creado_por_admin_id === undefined) return false;
  if (t.admin_id === null || t.admin_id === undefined) return false;
  if (t.admin_status === false || (t.admin_status as unknown) === "f" || (t.admin_status as unknown) === 0) return false;
  return cuentaCubreIntel({ rol: t.admin_rol, permisos: t.admin_permisos });
};

/** Token utilizable: no revocado y con su creador vigente. */
export const tokenVigente = (t: TokenFila | null): boolean => !!t && !t.revocado_en && creadorVigente(t);

const COLUMNAS = `t.id, t.nombre, t.prefijo, t.permite_escritura, t.creado_por, t.creado_por_admin_id, t.creado_en, t.ultimo_uso, t.revocado_en,
  a.id AS admin_id, a.status AS admin_status, a.rol::text AS admin_rol, a.permisos AS admin_permisos`;

const normalizar = (f: any): TokenFila => ({
  ...f,
  id: Number(f.id),
  permite_escritura: esVerdadero(f.permite_escritura),
  creado_por_admin_id: f.creado_por_admin_id === null || f.creado_por_admin_id === undefined ? null : Number(f.creado_por_admin_id),
  admin_id: f.admin_id === null || f.admin_id === undefined ? null : Number(f.admin_id),
});

/** Token activo (no revocado) por su hash, con los datos de la cuenta creadora. Nunca devuelve el hash. */
export const tokenPorHash = async (hash: string): Promise<TokenFila | null> => {
  const f = await dbOne(
    `SELECT ${COLUMNAS} FROM intel_mcp_tokens t LEFT JOIN "AdminUsers" a ON a.id = t.creado_por_admin_id
      WHERE t.hash = :hash AND t.revocado_en IS NULL`,
    { hash },
  );
  return f ? normalizar(f) : null;
};

export const tokenMarcarUso = (id: number): Promise<number> => dbExec(`UPDATE intel_mcp_tokens SET ultimo_uso = now() WHERE id = :id`, { id });

/**
 * Todos los tokens (activos primero, después por id descendente), sin el hash. `vigente` dice si
 * el token sirve hoy (no revocado y con su cuenta creadora activa y con rol válido).
 */
export const tokensListar = async (): Promise<Array<TokenFila & { vigente: boolean }>> => {
  const filas = await dbRows(
    `SELECT ${COLUMNAS} FROM intel_mcp_tokens t LEFT JOIN "AdminUsers" a ON a.id = t.creado_por_admin_id
      ORDER BY (t.revocado_en IS NULL) DESC, t.id DESC`,
  );
  return filas.map((f) => {
    const t = normalizar(f);
    return { ...t, vigente: tokenVigente(t) };
  });
};

/** Crea un token. Devuelve el token en claro (única vez que se ve). */
export const tokenCrear = async (
  d: { nombre: string; permiteEscritura: boolean },
  actor: IntelActor,
): Promise<{ id: number; token: string; prefijo: string }> => {
  const nombre = typeof d.nombre === "string" ? d.nombre.trim() : "";
  if (!NOMBRE_TOKEN_RE.test(nombre)) {
    throw new IntelError("El nombre del token debe tener entre 3 y 40 caracteres (letras, números, punto, guión).");
  }
  if (!Number.isSafeInteger(Number(actor.id)) || Number(actor.id) <= 0) {
    throw new IntelError("No se pudo identificar la cuenta que crea el token.");
  }
  const token = generarToken();
  const prefijo = token.slice(0, 12);
  const id = await dbInsertId(
    `INSERT INTO intel_mcp_tokens (nombre, hash, prefijo, permite_escritura, creado_por, creado_por_admin_id)
     VALUES (:nombre, :hash, :prefijo, :escritura, :creado_por, :admin_id)`,
    {
      nombre,
      hash: hashToken(token),
      prefijo,
      escritura: d.permiteEscritura === true,
      creado_por: String(actor.usuario ?? "").slice(0, 50),
      admin_id: actor.id,
    },
  );
  return { id, token, prefijo };
};

/** Revoca un token activo. true si se revocó, false si no existía o ya estaba revocado. */
export const tokenRevocar = async (id: number, _actor: IntelActor): Promise<boolean> =>
  (await dbExec(`UPDATE intel_mcp_tokens SET revocado_en = now() WHERE id = :id AND revocado_en IS NULL`, { id })) === 1;
