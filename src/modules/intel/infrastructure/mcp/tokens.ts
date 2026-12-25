import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import bcryptjs from "bcryptjs";
import configs from "../../../../configs.js";
import { DUMMY_BCRYPT_HASH } from "../../../../helpers/credentialCheck.js";
import { IntelError } from "../../core/errores.js";
import { sha256 } from "../../core/validar.js";
import type { IntelActor } from "../auditoria.js";
import { dbExec, dbInsertId, dbOne, dbRows } from "../db.js";
import { normalizeAdminRole } from "../../../adminUsers/core/domain/adminRoles.js";
import { permisosDeCuenta, type PermisosMcp } from "./permisos.js";

/**
 * Tokens del servidor MCP (intel_mcp_tokens). Antes en intel/vistas/configuracion.php.
 *
 * - Formato: "u0i_" + 48 hex (24 bytes aleatorios). En la base solo queda el SHA-256 (hex) y los
 *   primeros 12 caracteres (prefijo) para reconocerlo en el panel. El token en claro se devuelve
 *   UNA sola vez, al crearlo.
 * - Tokens personales: cada cuenta del panel crea los suyos desde "Mi perfil" y el token actúa como
 *   esa cuenta (creado_por_admin_id): en cada llamada valen los permisos ACTUALES de la cuenta
 *   (permisos.ts; Admin = todo). Deja de valer si la cuenta ya no existe o está inactiva (status=false).
 *   Sin cuenta asociada (importados del sistema viejo) no vale.
 * - Atado a la contraseña: al crearlo se pide la contraseña actual y se guarda una huella (HMAC) del
 *   hash de la contraseña (columna pwv). Si la contraseña cambia (la cambia el dueño o un Admin),
 *   todos sus tokens dejan de valer, igual que las sesiones del panel. Los tokens de antes (pwv NULL)
 *   siguen valiendo hasta que se revoquen.
 * - La auditoría (crear_token_mcp / revocar_token_mcp, mismos nombres que el PHP) la registra quien
 *   atiende el pedido del panel: acá no se audita para no duplicar las filas.
 */

export const TOKEN_RE = /^u0i_[A-Za-z0-9_-]{20,100}$/;
export const NOMBRE_TOKEN_RE = /^[a-z0-9][a-z0-9._-]{2,39}$/i;
/** Tokens activos por cuenta (evita acumular tokens olvidados). */
export const MAX_TOKENS_POR_CUENTA = 10;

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
  /** Datos de la cuenta dueña (LEFT JOIN "AdminUsers"): null si no existe. */
  admin_id?: number | null;
  admin_status?: boolean | null;
  admin_rol?: string | null;
  admin_permisos?: string | null;
  admin_acceso_ucday?: boolean | null;
  /** Usuario o email de la cuenta dueña (para la lista de Admin). */
  admin_usuario?: string | null;
  /** Huella de la contraseña al crearlo (null en los de antes). */
  pwv?: string | null;
  /** ¿La contraseña de la cuenta sigue siendo la de cuando se creó? (solo tokenPorHash; el hash nunca sale). */
  pw_vigente?: boolean;
};

/** Huella de la contraseña guardada (HMAC con el secreto de la API; no revela el hash). null sin secreto. */
export const huellaPassword = (hash: unknown): string | null => {
  const secreto = configs.secret_key;
  if (!secreto || typeof hash !== "string" || !hash) return null;
  return createHmac("sha256", secreto).update(`mcp-token:${hash}`).digest("hex").slice(0, 32);
};

/** bcrypt asíncrono (no frena el event loop); sin hash usable compara igual contra uno fijo (mismo tiempo). */
const passwordCorrecta = async (password: unknown, hash: unknown): Promise<boolean> => {
  const plain = typeof password === "string" ? password : "";
  const usable = typeof hash === "string" && /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hash);
  let ok = false;
  try {
    ok = await bcryptjs.compare(plain, usable ? (hash as string) : DUMMY_BCRYPT_HASH);
  } catch {
    ok = false;
  }
  return usable && plain.length > 0 && ok === true;
};

const mismaHuella = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Booleano de Postgres/MySQL (true, 1, "1", "t", "true"). */
export const esVerdadero = (v: unknown): boolean => v === true || v === 1 || v === "1" || v === "t" || v === "true";

/** Token nuevo: 'u0i_' + 48 hex. */
export const generarToken = (): string => `u0i_${randomBytes(24).toString("hex")}`;

export const hashToken = (token: string): string => sha256(token);

/**
 * ¿La cuenta dueña del token sigue activa? (parte pura)
 *  - sin cuenta asociada: no (el importador revoca los tokens viejos cuyo creador no tiene cuenta en el panel);
 *  - la cuenta no existe o está inactiva: no.
 * Los permisos no se miran acá: cada herramienta pide los suyos (una cuenta sin permisos ve una lista vacía).
 */
export const creadorVigente = (
  t: Pick<TokenFila, "creado_por_admin_id" | "admin_id" | "admin_status" | "admin_rol" | "pw_vigente">,
): boolean => {
  if (t.creado_por_admin_id === null || t.creado_por_admin_id === undefined) return false;
  if (t.admin_id === null || t.admin_id === undefined) return false;
  // Igual que el panel: una cuenta con un rol que no se reconoce no entra.
  if (!normalizeAdminRole(t.admin_rol)) return false;
  // La contraseña cambió desde que se creó el token.
  if (t.pw_vigente === false) return false;
  return esVerdadero(t.admin_status);
};

/** Token utilizable: no revocado y con su cuenta activa. */
export const tokenVigente = (t: TokenFila | null): boolean => !!t && !t.revocado_en && creadorVigente(t);

/** Permisos con los que actúa el token: los de su cuenta, hoy. */
export const tokenPermisos = (t: Pick<TokenFila, "admin_rol" | "admin_permisos" | "admin_acceso_ucday">): PermisosMcp =>
  permisosDeCuenta({ rol: t.admin_rol, permisos: t.admin_permisos, accesoUcday: t.admin_acceso_ucday === true });

const COLUMNAS = `t.id, t.nombre, t.prefijo, t.permite_escritura, t.pwv, t.creado_por, t.creado_por_admin_id, t.creado_en, t.ultimo_uso, t.revocado_en,
  a.id AS admin_id, a.status AS admin_status, a.rol::text AS admin_rol, a.permisos AS admin_permisos, a."accesoUcday" AS admin_acceso_ucday,
  COALESCE(a.username, a.email) AS admin_usuario`;

const normalizar = ({ admin_password, ...f }: any): TokenFila => ({
  ...f,
  // Solo con el hash leído (tokenPorHash): se compara y se descarta acá, nunca sale de esta función.
  ...(admin_password !== undefined && f.pwv ? { pw_vigente: !!huellaPassword(admin_password) && mismaHuella(String(huellaPassword(admin_password)), String(f.pwv)) } : {}),
  id: Number(f.id),
  permite_escritura: esVerdadero(f.permite_escritura),
  creado_por_admin_id: f.creado_por_admin_id === null || f.creado_por_admin_id === undefined ? null : Number(f.creado_por_admin_id),
  admin_id: f.admin_id === null || f.admin_id === undefined ? null : Number(f.admin_id),
  admin_status: f.admin_status === null || f.admin_status === undefined ? f.admin_status : esVerdadero(f.admin_status),
  admin_acceso_ucday: f.admin_acceso_ucday === undefined ? undefined : esVerdadero(f.admin_acceso_ucday),
});

/** Token activo (no revocado) por su hash, con los datos de la cuenta creadora. Nunca devuelve el hash. */
export const tokenPorHash = async (hash: string): Promise<TokenFila | null> => {
  const f = await dbOne(
    `SELECT ${COLUMNAS}, a.password AS admin_password FROM intel_mcp_tokens t LEFT JOIN "AdminUsers" a ON a.id = t.creado_por_admin_id
      WHERE t.hash = :hash AND t.revocado_en IS NULL`,
    { hash },
  );
  return f ? normalizar(f) : null;
};

export const tokenMarcarUso = (id: number): Promise<number> => dbExec(`UPDATE intel_mcp_tokens SET ultimo_uso = now() WHERE id = :id`, { id });

/**
 * Tokens (activos primero, después por id descendente), sin el hash: todos (vista de Admin) o los de
 * una cuenta. `vigente` dice si el token sirve hoy (no revocado y con su cuenta activa).
 */
export const tokensListar = async (cuentaId?: number): Promise<Array<TokenFila & { vigente: boolean }>> => {
  const propia = cuentaId !== undefined;
  if (propia && (!Number.isSafeInteger(cuentaId) || cuentaId <= 0)) return [];
  // El hash de la contraseña se lee solo para saber si el token sigue valiendo (normalizar lo descarta).
  const filas = await dbRows(
    `SELECT ${COLUMNAS}, a.password AS admin_password FROM intel_mcp_tokens t LEFT JOIN "AdminUsers" a ON a.id = t.creado_por_admin_id
      ${propia ? "WHERE t.creado_por_admin_id = :cuenta" : ""}
      ORDER BY (t.revocado_en IS NULL) DESC, t.id DESC`,
    propia ? { cuenta: cuentaId } : {},
  );
  return filas.map((f) => {
    const t = normalizar(f);
    return { ...t, vigente: tokenVigente(t) };
  });
};

/** Crea un token personal para la cuenta del actor. Devuelve el token en claro (única vez que se ve). */
export const tokenCrear = async (
  d: { nombre: string; permiteEscritura: boolean; password: unknown },
  actor: IntelActor,
): Promise<{ id: number; token: string; prefijo: string }> => {
  const nombre = typeof d.nombre === "string" ? d.nombre.trim() : "";
  if (!NOMBRE_TOKEN_RE.test(nombre)) {
    throw new IntelError("El nombre del token debe tener entre 3 y 40 caracteres (letras, números, punto, guión).");
  }
  const cuentaId = Number(actor.id);
  if (!Number.isSafeInteger(cuentaId) || cuentaId <= 0) throw new IntelError("No se pudo identificar la cuenta que crea el token.");
  const cuenta = await dbOne(`SELECT status, password FROM "AdminUsers" WHERE id = :id`, { id: cuentaId });
  if (!cuenta || !esVerdadero(cuenta.status)) throw new IntelError("No se pudo identificar la cuenta que crea el token.");
  // Contraseña actual: una sesión robada del panel no alcanza para sacar un token que dura.
  if (!(await passwordCorrecta(d.password, cuenta.password))) {
    throw new IntelError("La contraseña no es correcta.", 403);
  }
  const pwv = huellaPassword(cuenta.password);
  if (!pwv) throw new IntelError("No se pudo crear el token (falta configuración del servidor).", 500);
  const activos = Number(
    (await dbOne(`SELECT COUNT(*) AS n FROM intel_mcp_tokens WHERE creado_por_admin_id = :id AND revocado_en IS NULL`, { id: cuentaId }))?.n ?? 0,
  );
  if (activos >= MAX_TOKENS_POR_CUENTA) throw new IntelError(`Ya tenés ${MAX_TOKENS_POR_CUENTA} tokens activos. Revocá alguno antes de crear otro.`);
  const token = generarToken();
  const prefijo = token.slice(0, 12);
  const id = await dbInsertId(
    `INSERT INTO intel_mcp_tokens (nombre, hash, prefijo, permite_escritura, pwv, creado_por, creado_por_admin_id)
     VALUES (:nombre, :hash, :prefijo, :escritura, :pwv, :creado_por, :admin_id)`,
    {
      nombre,
      hash: hashToken(token),
      prefijo,
      escritura: d.permiteEscritura === true,
      pwv,
      creado_por: String(actor.usuario ?? "").slice(0, 50),
      admin_id: cuentaId,
    },
  );
  return { id, token, prefijo };
};

/**
 * Revoca un token activo. Con `cuentaId`, solo si es de esa cuenta (Mi perfil); sin él, cualquiera
 * (vista de Admin). true si se revocó; false si no existía, no era suyo o ya estaba revocado.
 */
export const tokenRevocar = async (id: number, _actor: IntelActor, cuentaId?: number): Promise<boolean> => {
  if (cuentaId !== undefined) {
    if (!Number.isSafeInteger(cuentaId) || cuentaId <= 0) return false;
    return (
      (await dbExec(`UPDATE intel_mcp_tokens SET revocado_en = now() WHERE id = :id AND revocado_en IS NULL AND creado_por_admin_id = :cuenta`, {
        id,
        cuenta: cuentaId,
      })) === 1
    );
  }
  return (await dbExec(`UPDATE intel_mcp_tokens SET revocado_en = now() WHERE id = :id AND revocado_en IS NULL`, { id })) === 1;
};
