import { IntelError } from "../../core/errores.js";
import { auditar, type IntelActor } from "../auditoria.js";
import { comandoClaudeCode, URL_MCP, validarNombreToken } from "../secciones/flujos.js";
import { MAX_TOKENS_POR_CUENTA, tokenCrear, tokenRevocar, tokensListar } from "./tokens.js";

/**
 * Tokens MCP personales ("Mi perfil" del panel). Cualquier cuenta del panel crea, ve y revoca SOLO los
 * suyos; el token actúa con los permisos de esa cuenta (ver permisos.ts). La vista de todos los tokens
 * (Admin) está en Intelligence › Configuración.
 *
 *   GET    /gestion/intel/mis-tokens        → { tokens, urlMcp, maximo }
 *   POST   /gestion/intel/mis-tokens        { nombre, escritura, password } → { token: { id, nombre, prefijo, token, comando, escritura } }
 *                                           (el token en claro se devuelve UNA sola vez; en la base queda solo su hash)
 *   DELETE /gestion/intel/mis-tokens/:id    revoca uno propio
 */

export const dep = { tokenCrear, tokenRevocar, tokensListar, auditar };

/** Columnas de un token propio que puede ver el panel (nunca el hash). */
export const miToken = (t: Record<string, any>) => ({
  id: Number(t.id),
  nombre: String(t.nombre ?? ""),
  prefijo: String(t.prefijo ?? ""),
  permite_escritura: t.permite_escritura === true,
  creado_en: t.creado_en ?? null,
  ultimo_uso: t.ultimo_uso ?? null,
  revocado_en: t.revocado_en ?? null,
  vigente: t.vigente === undefined ? !t.revocado_en : !!t.vigente,
});

const cuentaDe = (actor: IntelActor): number => {
  const id = Number(actor.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new IntelError("No se pudo identificar tu cuenta.", 401);
  return id;
};

export const misTokensListar = async (actor: IntelActor) => ({
  tokens: (await dep.tokensListar(cuentaDe(actor))).map(miToken),
  urlMcp: URL_MCP,
  maximo: MAX_TOKENS_POR_CUENTA,
});

export const miTokenCrear = async (body: Record<string, unknown>, actor: IntelActor) => {
  cuentaDe(actor);
  const nombre = validarNombreToken(body.nombre);
  if (body.escritura !== undefined && typeof body.escritura !== "boolean") throw new IntelError("escritura debe ser true o false.");
  const escritura = body.escritura === true;
  if (typeof body.password !== "string" || !body.password) throw new IntelError("Escribí tu contraseña para crear el token.");
  let t: Awaited<ReturnType<typeof tokenCrear>>;
  try {
    t = await dep.tokenCrear({ nombre, permiteEscritura: escritura, password: body.password }, actor);
  } catch (e) {
    // Contraseña incorrecta: queda en la auditoría (un intento de adivinarla deja rastro).
    if (e instanceof IntelError && e.status === 403) await dep.auditar(actor, "crear_token_mcp", `rechazado: contraseña incorrecta (${nombre})`);
    throw e;
  }
  if (!t || typeof t.token !== "string" || !t.token) throw new IntelError("No se pudo crear el token.");
  // Auditoría: solo nombre y tipo (nunca el token).
  await dep.auditar(actor, "crear_token_mcp", `${nombre}${escritura ? " (lectura y escritura)" : " (solo lectura)"} id ${Number(t.id)}`);
  return {
    mensaje: `Token "${nombre}" creado. Copialo ahora: no se vuelve a mostrar.`,
    token: { id: Number(t.id), nombre, prefijo: String(t.prefijo ?? ""), token: t.token, comando: comandoClaudeCode(t.token), escritura },
  };
};

export const miTokenRevocar = async (idTexto: unknown, actor: IntelActor) => {
  const cuenta = cuentaDe(actor);
  const id = Number(idTexto);
  if (!Number.isSafeInteger(id) || id <= 0) throw new IntelError("Falta el token.");
  const ok = await dep.tokenRevocar(id, actor, cuenta);
  if (!ok) throw new IntelError("El token no existe, no es tuyo o ya estaba revocado.", 404);
  await dep.auditar(actor, "revocar_token_mcp", `id ${id} (propio)`);
  return { mensaje: "Token revocado." };
};
