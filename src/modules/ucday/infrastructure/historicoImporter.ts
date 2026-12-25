import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { buscarCoincidencia, parseHistorico, type Candidata } from "../core/domain/historico.js";
import { raizDe } from "../core/domain/copias.js";

/**
 * Crea / actualiza las ediciones históricas (sitio público) en UNA transacción. Sin `apply` hace
 * todo y lo deshace (simulación con conteos reales). Re-ejecutable:
 * - la edición se busca por historico_clave ("sitio-<año>"); si ya existe se actualiza solo la nota
 *   (nombre y fecha los puede corregir el dueño en el panel);
 * - si ya hay una edición REAL de ese año (sin historico_clave), no se toca y se avisa;
 * - cada empresa se busca en esa edición por coincidencia fuerte: si está, se actualizan rol/nivel
 *   del sitio (y la web/instagram si estaban vacías); si no, se crea "Aceptado" vinculada
 *   (origen_id) a la misma empresa de otra edición si hay coincidencia fuerte;
 * - nada se borra. Las ediciones marcadas solo_verificacion (2026) no se importan: se cruzan con
 *   la edición real para el reporte.
 */
export type HistoricoResumen = {
  applied: boolean;
  ediciones: Array<{
    anio: number;
    id: number | null;
    accion: "creada" | "actualizada" | "omitida" | "verificacion";
    empresas: { creadas: number; actualizadas: number; vinculadas: number; nuevas: number };
    vinculos: string[];
    dudosas: string[];
    omitidas: string[];
  }>;
  warnings: string[];
};

class Rollback extends Error {}

const sel = (sql: string, replacements: Record<string, unknown>, t: Transaction) =>
  sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction: t }) as Promise<any[]>;
const exec = (sql: string, replacements: Record<string, unknown>, t: Transaction) => sequelize.query(sql, { replacements, transaction: t });

export const runHistoricoImport = async (raw: unknown, opts: { apply: boolean }): Promise<HistoricoResumen> => {
  const eds = parseHistorico(raw);
  const s: HistoricoResumen = { applied: opts.apply, ediciones: [], warnings: [] };
  try {
    await sequelize.transaction(async (t) => {
      const cargarCandidatas = async (): Promise<Candidata[]> =>
        (await sel(`SELECT id, edicion_id, origen_id, nombre, web, instagram FROM ucday_empresas ORDER BY id`, {}, t)).map((r) => ({
          id: Number(r.id),
          edicion_id: Number(r.edicion_id),
          origen_id: r.origen_id === null ? null : Number(r.origen_id),
          nombre: String(r.nombre ?? ""),
          web: r.web ?? null,
          instagram: r.instagram ?? null,
        }));
      const now = new Date();

      for (const ed of eds) {
        const res: HistoricoResumen["ediciones"][number] = {
          anio: ed.anio,
          id: null,
          accion: "omitida",
          empresas: { creadas: 0, actualizadas: 0, vinculadas: 0, nuevas: 0 },
          vinculos: [],
          dudosas: [],
          omitidas: ed.omitidas,
        };
        s.ediciones.push(res);
        const clave = `sitio-${ed.anio}`;
        const todas = await cargarCandidatas();

        if (ed.soloVerificacion) {
          // Cruce con la edición real de ese año (no se escribe nada).
          res.accion = "verificacion";
          const reales = await sel(`SELECT id FROM ucday_ediciones WHERE anio = :anio AND historico_clave IS NULL ORDER BY id`, { anio: ed.anio }, t);
          const ids = new Set(reales.map((r) => Number(r.id)));
          res.id = reales.length ? Number(reales[0].id) : null;
          const delAnio = todas.filter((c) => ids.has(c.edicion_id));
          for (const e of ed.empresas) {
            const m = buscarCoincidencia(e, delAnio);
            if (m.match) res.empresas.vinculadas++;
            else {
              res.empresas.nuevas++;
              res.dudosas.push(`${e.nombre} (${e.rol}): figura en el sitio pero no en el panel${m.dudosas.length ? `; ¿es ${m.dudosas.map((d) => `«${d.nombre}»`).join(" o ")}?` : ""}`);
            }
          }
          continue;
        }

        let edId: number;
        const prev = await sel(`SELECT id FROM ucday_ediciones WHERE historico_clave = :clave`, { clave }, t);
        if (prev.length) {
          edId = Number(prev[0].id);
          await exec(`UPDATE ucday_ediciones SET nota = :nota, datos_parciales = true, updated_at = :now WHERE id = :id`, { nota: ed.nota, now, id: edId }, t);
          res.accion = "actualizada";
        } else {
          const real = await sel(`SELECT id, nombre FROM ucday_ediciones WHERE anio = :anio AND historico_clave IS NULL`, { anio: ed.anio }, t);
          if (real.length) {
            s.warnings.push(`${ed.anio}: ya existe la edición «${real[0].nombre}» cargada en el panel; no se importa el histórico de ese año.`);
            continue;
          }
          const [rows] = (await sequelize.query(
            `INSERT INTO ucday_ediciones (nombre, anio, fecha_evento, datos_parciales, nota, historico_clave, created_at, updated_at)
             VALUES (:nombre, :anio, :fecha, true, :nota, :clave, :now, :now) RETURNING id`,
            { replacements: { nombre: ed.nombre, anio: ed.anio, fecha: ed.fecha, nota: ed.nota, clave, now }, transaction: t },
          )) as unknown as [any[]];
          edId = Number(rows[0].id);
          res.accion = "creada";
        }
        res.id = edId;

        const propias = todas.filter((c) => c.edicion_id === edId);
        const otras = todas.filter((c) => c.edicion_id !== edId);
        for (const e of ed.empresas) {
          const ya = buscarCoincidencia(e, propias).match;
          if (ya) {
            await exec(
              `UPDATE ucday_empresas SET rol_sitio = :rol, nivel_sitio = :nivel, web = COALESCE(web, :web), instagram = COALESCE(instagram, :ig),
                 updated_at = :now WHERE id = :id AND edicion_id = :ed`,
              { rol: e.rol, nivel: e.nivel, web: e.web, ig: e.instagram, now, id: ya.id, ed: edId },
              t,
            );
            res.empresas.actualizadas++;
            continue;
          }
          const m = buscarCoincidencia(e, otras);
          const origen = m.match ? raizDe(m.match) : null;
          const [rows] = (await sequelize.query(
            `INSERT INTO ucday_empresas (edicion_id, nombre, web, instagram, estado_confirmacion, rol_sitio, nivel_sitio, origen_id, notas, created_at, updated_at)
             VALUES (:ed, :nombre, :web, :ig, 'Aceptado', :rol, :nivel, :origen, :notas, :now, :now) RETURNING id`,
            {
              replacements: {
                ed: edId,
                nombre: e.nombre,
                web: e.web,
                ig: e.instagram,
                rol: e.rol,
                nivel: e.nivel,
                origen,
                notas: `Cargada del sitio público underc0deday.com (${e.rol}${e.nivel ? `, ${e.nivel}` : ""}).`,
                now,
              },
              transaction: t,
            },
          )) as unknown as [any[]];
          res.empresas.creadas++;
          const nueva: Candidata = { id: Number(rows[0].id), edicion_id: edId, origen_id: origen, nombre: e.nombre, web: e.web, instagram: e.instagram };
          propias.push(nueva);
          if (m.match) {
            res.empresas.vinculadas++;
            if (nombreDistinto(m.match.nombre, e.nombre)) res.vinculos.push(`«${e.nombre}» = «${m.match.nombre}» (por ${m.por})`);
          } else {
            res.empresas.nuevas++;
            if (m.dudosas.length) res.dudosas.push(`«${e.nombre}» quedó separada; ¿es ${m.dudosas.map((d) => `«${d.nombre}»`).join(" o ")}?`);
          }
        }
      }
      if (!opts.apply) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return s;
};

const nombreDistinto = (a: string, b: string) => a.trim().toLowerCase() !== b.trim().toLowerCase();
