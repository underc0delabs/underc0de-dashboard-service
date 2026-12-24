import type { Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { dbExec, dbOne, dbRows, dbTransaction, dbValue } from "./db.js";

/**
 * Importación de Underc0de Intelligence desde el sistema viejo (MySQL undercom_bd, tablas intel_*)
 * a las tablas intel_* de Postgres. Re-ejecutable: cada fila guarda su id viejo en legacy_id; se
 * corre ahora y otra vez en el corte. El sistema viejo manda hasta el corte: las filas importadas
 * se actualizan con sus datos (solo si algo cambió) y las nuevas se agregan. No borra nada.
 *
 * - Se conserva el id original cuando está libre (así los "#12" de textos, auditoría y resultados
 *   de agentes siguen apuntando a lo mismo); si no, toma uno nuevo y las referencias se remapean
 *   (ejecucion_id, oportunidad_id, borrador_id, recomendacion_id). Al final se ajustan las secuencias.
 * - Fechas: MySQL guarda hora local de Buenos Aires (-03:00, sin horario de verano).
 * - auditoria.usuario_id (usuarios de gestión) → AdminUsers.id por "gestionLegacyId".
 * - mcp_tokens.creado_por (usuario de gestión) → creado_por_admin_id por AdminUsers.username (el importador de
 *   gestión copia el usuario tal cual). Si no hay cuenta, el token entra revocado (no se lo podría dar de baja).
 * - intel_cache no se importa (es descartable).
 * - Conflicto de clave única con una fila creada en el panel (misma huella / período / hash):
 *   recomendaciones, oportunidades y tokens se omiten (se informan); informes se fusionan en esa fila.
 */
export type IntelExport = Partial<Record<(typeof ORDEN)[number], Array<Record<string, any>>>>;

type Tipo = "text" | "int" | "num" | "bool" | "ts" | "date";
type Col = [string, Tipo];

const ORDEN = [
  "intel_ejecuciones",
  "intel_recomendaciones",
  "intel_oportunidades",
  "intel_borradores",
  "intel_borrador_historial",
  "intel_informes",
  "intel_mcp_tokens",
  "intel_cambios",
  "intel_agente_trabajos",
  "intel_auditoria",
] as const;

const COLS: Record<(typeof ORDEN)[number], Col[]> = {
  intel_ejecuciones: [["agente", "text"], ["tarea", "text"], ["estado", "text"], ["resumen", "text"], ["error", "text"], ["inicio", "ts"], ["fin", "ts"]],
  intel_recomendaciones: [
    ["agente", "text"], ["ejecucion_id", "int"], ["titulo", "text"], ["problema", "text"], ["evidencia", "text"], ["impacto", "text"],
    ["esfuerzo", "text"], ["confianza", "text"], ["accion", "text"], ["responsable", "text"], ["prioridad", "int"], ["metrica_exito", "text"],
    ["validacion", "text"], ["estado", "text"], ["motivo_rechazo", "text"], ["metrica_inicial", "text"], ["fecha_implementacion", "date"],
    ["objetivo", "text"], ["ventana_medicion", "text"], ["resultado", "text"], ["variacion", "text"], ["confianza_resultado", "text"],
    ["factores_externos", "text"], ["huella", "text"], ["creado_en", "ts"], ["actualizado_en", "ts"],
  ],
  intel_oportunidades: [
    ["titulo", "text"], ["categoria", "text"], ["palabra_clave", "text"], ["secundarias", "text"], ["intencion", "text"], ["evidencia", "text"],
    ["competencia", "text"], ["relacionado", "text"], ["justificacion", "text"], ["prioridad", "int"], ["estado", "text"], ["agente", "text"],
    ["fecha_investigacion", "date"], ["huella", "text"], ["creado_en", "ts"],
  ],
  intel_borradores: [
    ["oportunidad_id", "int"], ["titulo", "text"], ["contenido", "text"], ["board_id", "int"], ["fuentes", "text"], ["revision", "text"],
    ["estado", "text"], ["version", "int"], ["creado_por", "text"], ["aprobado_por", "text"], ["aprobado_en", "ts"], ["version_aprobada", "int"],
    ["clave_publicacion", "text"], ["topic_id", "int"], ["url_publicada", "text"], ["publicado_en", "ts"], ["error", "text"],
    ["creado_en", "ts"], ["actualizado_en", "ts"],
  ],
  intel_borrador_historial: [
    ["borrador_id", "int"], ["usuario", "text"], ["accion", "text"], ["estado_desde", "text"], ["estado_hasta", "text"], ["version", "int"],
    ["detalle", "text"], ["creado_en", "ts"],
  ],
  intel_informes: [
    ["tipo", "text"], ["desde", "date"], ["hasta", "date"], ["datos", "text"], ["analisis", "text"], ["alertas", "text"], ["generado_en", "ts"],
    ["generado_por", "text"],
  ],
  intel_mcp_tokens: [
    ["nombre", "text"], ["hash", "text"], ["prefijo", "text"], ["permite_escritura", "bool"], ["creado_por", "text"], ["creado_por_admin_id", "int"],
    ["creado_en", "ts"], ["ultimo_uso", "ts"], ["revocado_en", "ts"],
  ],
  intel_cambios: [
    ["recomendacion_id", "int"], ["estado", "text"], ["resumen", "text"], ["acciones", "text"], ["guia_manual", "text"], ["metrica_inicial", "text"],
    ["ventana_medicion", "text"], ["huella_propuesta", "text"], ["propuesto_por", "text"], ["creado_en", "ts"], ["aprobado_por", "text"],
    ["aprobado_en", "ts"], ["aplicado_en", "ts"], ["revertido_en", "ts"], ["motivo_rechazo", "text"], ["error", "text"],
  ],
  intel_agente_trabajos: [
    ["tarea", "text"], ["argumento", "text"], ["estado", "text"], ["origen", "text"], ["solicitado_por", "text"], ["modelo", "text"],
    ["creado_en", "ts"], ["inicio", "ts"], ["fin", "ts"], ["progreso", "text"], ["llamadas_api", "int"], ["tokens_entrada", "int"],
    ["tokens_salida", "int"], ["tokens_cache", "int"], ["costo_usd", "num"], ["resultado", "text"], ["registro", "text"], ["error", "text"],
  ],
  intel_auditoria: [["usuario_id", "int"], ["usuario", "text"], ["accion", "text"], ["detalle", "text"], ["ip", "text"], ["creado_en", "ts"]],
};

/** Clave única además del id: si choca con una fila del panel, se omite (o se fusiona en informes). */
const UNICA: Partial<Record<(typeof ORDEN)[number], string[]>> = {
  intel_recomendaciones: ["huella"],
  intel_oportunidades: ["huella"],
  intel_borradores: ["clave_publicacion"],
  intel_mcp_tokens: ["hash"],
  intel_informes: ["tipo", "desde", "hasta"],
};

/* ---------- Normalización (pura, testeada) ---------- */

/** 'YYYY-MM-DD HH:MM:SS' de MySQL (hora de Buenos Aires) → Date. */
export const fechaHoraMysql = (v: unknown): Date | null => {
  if (v === null || v === undefined || v === "" || String(v).startsWith("0000-00-00")) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(String(v));
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}-03:00`);
  return Number.isNaN(d.getTime()) ? null : d;
};

export const normalizar = (v: unknown, tipo: Tipo): unknown => {
  if (v === null || v === undefined) return null;
  switch (tipo) {
    case "int": {
      const n = Number(v);
      return Number.isSafeInteger(n) ? n : null;
    }
    case "num": {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    }
    case "bool":
      return v === true || v === 1 || v === "1" || v === "t" || v === "true";
    case "ts":
      return v instanceof Date ? v : fechaHoraMysql(v);
    case "date": {
      // node-pg entrega DATE como medianoche local.
      if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
      const s = String(v).slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(s) && !s.startsWith("0000") ? s : null;
    }
    default:
      return String(v);
  }
};

/** Comparable para decidir si hay que actualizar. */
export const comparable = (v: unknown, tipo: Tipo): string => {
  const n = normalizar(v, tipo);
  if (n === null) return "∅";
  if (n instanceof Date) return String(n.getTime());
  if (tipo === "num") return Number(n).toFixed(4);
  return String(n);
};

/* ---------- Aplicación ---------- */

export type IntelImportSummary = {
  applied: boolean;
  tablas: Record<string, { origen: number; creadas: number; actualizadas: number; sinCambios: number; omitidas: number }>;
  detalles: string[];
};

class Rollback extends Error {}

const REFS: Partial<Record<(typeof ORDEN)[number], Record<string, (typeof ORDEN)[number]>>> = {
  intel_recomendaciones: { ejecucion_id: "intel_ejecuciones" },
  intel_borradores: { oportunidad_id: "intel_oportunidades" },
  intel_borrador_historial: { borrador_id: "intel_borradores" },
  intel_cambios: { recomendacion_id: "intel_recomendaciones" },
};

export const runIntelImport = async (data: IntelExport, opts: { apply: boolean }): Promise<IntelImportSummary> => {
  const s: IntelImportSummary = { applied: false, tablas: {}, detalles: [] };
  try {
    await dbTransaction(async (t) => {
      const mapas: Record<string, Map<number, number>> = {};
      const admins = await dbRows<{ id: number; username: string | null; gestionLegacyId: number | null; status: boolean }>(
        `SELECT id, username, "gestionLegacyId", status FROM "AdminUsers"`,
        {},
        t,
      );
      const adminPorLegacy = new Map(admins.filter((a) => a.gestionLegacyId !== null).map((a) => [Number(a.gestionLegacyId), Number(a.id)]));
      const adminPorUsuario = new Map(admins.filter((a) => a.username).map((a) => [String(a.username).toLowerCase(), Number(a.id)]));

      for (const tabla of ORDEN) {
        const filas = data[tabla] ?? [];
        const st = { origen: filas.length, creadas: 0, actualizadas: 0, sinCambios: 0, omitidas: 0 };
        s.tablas[tabla] = st;
        const mapa = new Map<number, number>();
        mapas[tabla] = mapa;
        for (const r of await dbRows(`SELECT id, legacy_id FROM ${tabla} WHERE legacy_id IS NOT NULL`, {}, t)) {
          mapa.set(Number(r.legacy_id), Number(r.id));
        }
        const cols = COLS[tabla];
        for (const origen of filas) {
          const legacyId = Number(origen.id);
          if (!Number.isSafeInteger(legacyId) || legacyId <= 0) {
            st.omitidas++;
            continue;
          }
          const fila: Record<string, unknown> = {};
          for (const [c, tipo] of cols) fila[c] = normalizar(origen[c], tipo);
          // Referencias y usuarios
          for (const [c, destino] of Object.entries(REFS[tabla] ?? {})) {
            if (fila[c] === null) continue;
            const nuevo = mapas[destino as string]?.get(Number(fila[c]));
            if (nuevo === undefined) {
              if (tabla === "intel_borrador_historial" || tabla === "intel_cambios") {
                st.omitidas++;
                s.detalles.push(`${tabla} #${legacyId}: falta ${c}=${fila[c]} en el destino; omitida`);
                fila.__omitir = true;
              } else {
                fila[c] = null;
              }
            } else fila[c] = nuevo;
          }
          if (fila.__omitir) continue;
          if (tabla === "intel_auditoria") fila.usuario_id = fila.usuario_id === null ? null : (adminPorLegacy.get(Number(fila.usuario_id)) ?? null);
          if (tabla === "intel_mcp_tokens") {
            fila.creado_por_admin_id = adminPorUsuario.get(String(origen.creado_por ?? "").toLowerCase()) ?? null;
            // Sin dueño en el panel no se podría revocar al desactivar a nadie: entra revocado.
            if (fila.creado_por_admin_id === null && fila.revocado_en === null) {
              fila.revocado_en = new Date();
              s.detalles.push(`intel_mcp_tokens #${legacyId}: "${String(origen.creado_por ?? "")}" no tiene cuenta en el panel; el token queda revocado`);
            }
          }

          const nombres = cols.map(([c]) => c);
          const actualId = mapa.get(legacyId);
          if (actualId !== undefined) {
            const actual = await dbOne(`SELECT ${nombres.join(", ")} FROM ${tabla} WHERE id = :id`, { id: actualId }, t);
            // Un token revocado en el panel no se reactiva con datos viejos.
            if (tabla === "intel_mcp_tokens" && actual?.revocado_en) fila.revocado_en = actual.revocado_en;
            const cambiadas = cols.filter(([c, tipo]) => comparable(actual?.[c], tipo) !== comparable(fila[c], tipo)).map(([c]) => c);
            if (!cambiadas.length) {
              st.sinCambios++;
              continue;
            }
            const rep: Record<string, unknown> = { id: actualId };
            cambiadas.forEach((c) => (rep[c] = fila[c]));
            await dbExec(`UPDATE ${tabla} SET ${cambiadas.map((c) => `${c} = :${c}`).join(", ")} WHERE id = :id`, rep, t);
            st.actualizadas++;
            continue;
          }
          // Choque de clave única con una fila del panel.
          const unica = UNICA[tabla];
          if (unica && unica.every((c) => fila[c] !== null)) {
            const choque = await dbOne<{ id: number }>(
              `SELECT id FROM ${tabla} WHERE ${unica.map((c) => `${c} = :${c}`).join(" AND ")} AND legacy_id IS NULL`,
              Object.fromEntries(unica.map((c) => [c, fila[c]])),
              t,
            );
            if (choque) {
              if (tabla === "intel_informes") {
                const rep: Record<string, unknown> = { id: choque.id, legacy_id: legacyId };
                nombres.forEach((c) => (rep[c] = fila[c]));
                await dbExec(`UPDATE ${tabla} SET ${nombres.map((c) => `${c} = :${c}`).join(", ")}, legacy_id = :legacy_id WHERE id = :id`, rep, t);
                mapa.set(legacyId, Number(choque.id));
                st.actualizadas++;
                s.detalles.push(`${tabla} #${legacyId}: fusionado con el informe del panel #${choque.id}`);
              } else {
                st.omitidas++;
                s.detalles.push(`${tabla} #${legacyId}: ya existe una fila del panel con la misma ${unica.join("+")} (#${choque.id}); omitida`);
              }
              continue;
            }
          }
          const idLibre = !(await dbValue(`SELECT 1 FROM ${tabla} WHERE id = :id`, { id: legacyId }, t));
          const rep: Record<string, unknown> = { legacy_id: legacyId };
          nombres.forEach((c) => (rep[c] = fila[c]));
          const colsInsert = [...(idLibre ? ["id"] : []), ...nombres, "legacy_id"];
          if (idLibre) rep.id = legacyId;
          const [rows] = (await sequelize.query(
            `INSERT INTO ${tabla} (${colsInsert.join(", ")}) VALUES (${colsInsert.map((c) => `:${c}`).join(", ")}) RETURNING id`,
            { replacements: rep, transaction: t },
          )) as unknown as [Array<{ id: number }>];
          mapa.set(legacyId, Number(rows[0].id));
          st.creadas++;
        }
        await ajustarSecuencia(tabla, t);
      }
      if (!opts.apply) throw new Rollback();
    });
    s.applied = true;
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return s;
};

/** Deja la secuencia del id por encima del máximo (se insertaron ids explícitos). */
const ajustarSecuencia = async (tabla: string, t: Transaction) => {
  await dbRows(`SELECT setval(pg_get_serial_sequence(:tabla, 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM ${tabla}), 1))`, { tabla }, t);
};
