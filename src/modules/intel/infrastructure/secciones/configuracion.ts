import { networkInterfaces } from "node:os";
import { foroMcpConfigurado, intelConfig, puenteConfigurado } from "../../core/config.js";
import { textoError } from "../../core/errores.js";
import { auditar } from "../auditoria.js";
import { dbOne } from "../db.js";
import { ga4Configurado, gscConfigurado } from "../google.js";
import { ALCANCES, alcanceInfo, alcancesDeCuenta, alcancesEfectivos, parseAlcances, type CuentaCreadora } from "../mcp/alcances.js";
import { tokenCrear, tokenRevocar, tokensListar } from "../mcp/tokens.js";
import { puente } from "../puente.js";
import { comandoClaudeCode, DONDE_SE_CONFIGURA, idObligatorio, prompt, promptFallo, URL_MCP, validarNombreToken, confirmado } from "./flujos.js";
import { rechazo, type IntelSeccion, type ResultadoAccion, type SeccionCtx } from "./tipos.js";

/**
 * Sección "Configuración" (antes intel/vistas/configuracion.php): estado de las conexiones del módulo
 * y tokens del servidor MCP. Los secretos NUNCA salen de la API: solo si están cargados (booleanos),
 * el id de la propiedad de GA4, el sitio de Search Console y la URL del MCP del foro (como el PHP).
 *
 * GET  s/configuracion                 → { integraciones, salud, modulo, tokens, urlMcp }
 * POST s/configuracion/crear_token     { nombre, escritura, alcances? } → { token: { id, nombre, prefijo, token, comando, alcances } }
 *                                      (alcances: "intel", claves de permisos del panel con datos y "pii"; sin la lista, solo intel)
 *                                      (el token en claro se devuelve UNA sola vez; en la base queda solo su hash)
 * POST s/configuracion/revocar_token   { id }
 * "Probar conexión" = POST /gestion/intel/puente/probar; "Actualizar" = POST /gestion/intel/cache/vaciar.
 */

/** Rol y permisos de la cuenta del panel, para saber qué alcances puede dar. */
const cuentaDe = async (id: number | null): Promise<CuentaCreadora | null> => {
  if (!id) return null;
  const f = await dbOne(`SELECT rol::text AS rol, permisos, "accesoUcday" AS acceso FROM "AdminUsers" WHERE id = :id AND status = true`, { id });
  return f ? { rol: f.rol, permisos: f.permisos, accesoUcday: f.acceso === true || f.acceso === "t" } : null;
};

export const dep = { tokenCrear, tokenRevocar, tokensListar, auditar, cuentaDe };

/** Columnas de un token que puede ver el panel (nunca el hash). */
export const tokenPublico = (t: Record<string, any>) => ({
  id: Number(t.id),
  nombre: String(t.nombre ?? ""),
  prefijo: String(t.prefijo ?? ""),
  permite_escritura: t.permite_escritura === true || t.permite_escritura === 1 || t.permite_escritura === "1" || t.permite_escritura === "t",
  /** Alcances guardados (los tokens viejos: solo intel). */
  alcances: parseAlcances(t.alcances ?? "intel"),
  /** Los que valen hoy según el rol actual de la cuenta creadora. */
  alcances_vigentes:
    t.admin_rol === undefined
      ? parseAlcances(t.alcances ?? "intel")
      : [...alcancesEfectivos(t.alcances ?? "intel", { rol: t.admin_rol, permisos: t.admin_permisos, accesoUcday: t.admin_acceso_ucday === true })],
  creado_en: t.creado_en ?? null,
  creado_por: String(t.creado_por ?? ""),
  ultimo_uso: t.ultimo_uso ?? null,
  revocado_en: t.revocado_en ?? null,
  /** Sirve hoy: no revocado y la cuenta del panel que lo creó sigue activa con un rol válido. */
  vigente: t.vigente === undefined ? !t.revocado_en : !!t.vigente,
});

const crearToken = async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
  const nombre = validarNombreToken(ctx.body.nombre);
  const escritura = confirmado(ctx.body.escritura);
  let alcances: string[] | undefined;
  if (ctx.body.alcances !== undefined) {
    const v = ctx.body.alcances;
    if (!Array.isArray(v) || v.length > ALCANCES.length || v.some((x) => typeof x !== "string" || x.length > 30)) throw rechazo("Alcances inválidos.");
    alcances = v as string[];
  }
  const t = await dep.tokenCrear({ nombre, permiteEscritura: escritura, ...(alcances ? { alcances } : {}) }, ctx.actor);
  if (!t || typeof t.token !== "string" || !t.token) throw rechazo("No se pudo crear el token.");
  const dados = parseAlcances((t as { alcances?: unknown }).alcances ?? "intel");
  // Auditoría: solo nombre, permisos y alcances (nunca el token).
  await dep.auditar(ctx.actor, "crear_token_mcp", `${nombre}${escritura ? " (lectura y escritura)" : " (solo lectura)"} [${dados.join(",")}]`);
  return {
    tipo: "ok",
    mensaje: `Token "${nombre}" creado. Copialo ahora: no se vuelve a mostrar.`,
    token: { id: Number(t.id), nombre, prefijo: String(t.prefijo ?? ""), token: t.token, comando: comandoClaudeCode(t.token), alcances: dados },
  };
};

const revocarToken = async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
  const id = idObligatorio(ctx.body.id, "Falta el token.");
  const ok = await dep.tokenRevocar(id, ctx.actor);
  await dep.auditar(ctx.actor, "revocar_token_mcp", `id ${id}`);
  if (!ok) throw rechazo("El token no existe o ya estaba revocado.");
  return { tipo: "ok", mensaje: "Token revocado." };
};

/** Primera IPv4 externa de las interfaces del servidor (la que tiene que permitir el puente). */
const ipServidor = (): string => {
  for (const lista of Object.values(networkInterfaces())) {
    for (const i of lista ?? []) if (i.family === "IPv4" && !i.internal) return i.address;
  }
  return "—";
};

type Integracion = { nombre: string; estado: "ok" | "error" | "pend"; detalle: string; fase: number; prompt: string | null };

const PEDIDO_CONFIGURAR =
  "1. Qué tengo que crear o pedir (cuentas, claves, permisos) y dónde.\n2. Qué variables agregar en el .env de la API (sin pegar secretos en el chat).\n3. Cómo probar que quedó conectada.";

/** Fila de la tabla de conexiones, con el pedido a Claude si no está activa. */
export const integracion = (nombre: string, estado: Integracion["estado"], detalle: string, fase: number): Integracion => ({
  nombre,
  estado,
  detalle,
  fase,
  prompt:
    estado === "ok"
      ? null
      : estado === "error"
        ? promptFallo(`Conexión "${nombre}" del panel de Underc0de Intelligence`, detalle, [["Dónde se configura", DONDE_SE_CONFIGURA]])
        : prompt("mejora", `configurar la conexión "${nombre}" del panel`, [["Qué falta", detalle], ["Dónde se configura", DONDE_SE_CONFIGURA]], PEDIDO_CONFIGURAR),
});

const cargar = async (ctx: SeccionCtx) => {
  const tokens = (await dep.tokensListar()).map(tokenPublico).sort((a, b) => Number(!!a.revocado_en) - Number(!!b.revocado_en) || b.id - a.id);
  const conf = puenteConfigurado();
  const salud = conf ? await puente("salud") : null;
  const saludOk = !!salud?.ok;

  let cache: { filas: number; vigentes: number } | null = null;
  try {
    const c = await dbOne(
      `SELECT COUNT(*) AS filas, COALESCE(SUM(CASE WHEN expira_en > now() THEN 1 ELSE 0 END), 0) AS vigentes FROM intel_cache`,
    );
    cache = { filas: Number(c?.filas ?? 0), vigentes: Number(c?.vigentes ?? 0) };
  } catch {
    cache = null;
  }

  const ga4 = ga4Configurado();
  const gsc = gscConfigurado();
  const mcpForo = foroMcpConfigurado();
  const integraciones: Integracion[] = [
    integracion(
      "Puente del foro (SMF)",
      conf ? (saludOk ? "ok" : "error") : "pend",
      conf ? (saludOk ? "Conectado" : textoError(String(salud?.error ?? "conexion"))) : "Falta cargar INTEL_PUENTE_URL e INTEL_PUENTE_SECRETO en el .env de la API",
      1,
    ),
    integracion("Google Analytics 4", ga4 ? "ok" : "pend", ga4 ? `Propiedad ${intelConfig.ga4Propiedad()}` : "Falta la cuenta de servicio y/o INTEL_GA4_PROPIEDAD", 2),
    integracion("Google Search Console", gsc ? "ok" : "pend", gsc ? intelConfig.gscSitio() : "Falta la cuenta de servicio y/o INTEL_GSC_SITIO", 2),
    integracion("Servidor MCP (Claude Code)", tokens.some((t) => t.vigente) ? "ok" : "pend", `Endpoint ${URL_MCP}`, 3),
    integracion(
      "Publicación en el foro",
      mcpForo ? "ok" : "pend",
      mcpForo ? `Vía ${intelConfig.foroMcpUrl()}` : "Falta INTEL_FORO_MCP_KEY (API key del MCP del foro)",
      5,
    ),
  ];

  return {
    integraciones,
    puenteConfigurado: conf,
    salud:
      salud && salud.ok
        ? {
            tablas: salud.datos?.tablas ?? {},
            version: salud.datos?.meta?.version ?? "",
            php: salud.datos?.php ?? "?",
            cache: salud.cache,
            obtenido: salud.obtenido,
          }
        : null,
    modulo: {
      habilitado: intelConfig.habilitado(),
      tablasOk: cache !== null,
      cache,
      cacheMin: intelConfig.cacheMin(),
      zonaHoraria: intelConfig.zonaHoraria(),
      secretoPuente: conf,
      ipServidor: ipServidor(),
    },
    tokens,
    urlMcp: URL_MCP,
    alcancesDisponibles: await (async () => {
      const c = await dep.cuentaDe(ctx.actor.id).catch(() => null);
      const permitidos = c ? alcancesDeCuenta(c) : new Set<string>();
      return ALCANCES.map((a) => ({ ...alcanceInfo(a), permitido: permitidos.has(a) }));
    })(),
  };
};

export const seccion: IntelSeccion = {
  cargar,
  acciones: { crear_token: crearToken, revocar_token: revocarToken },
};
