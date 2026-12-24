import crypto from "crypto";
import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { likePattern } from "../core/domain/gestionInput.js";
import type { EventoFilters } from "../core/domain/eventosInput.js";
import type {
  CalendarioRaw,
  DashboardRaw,
  EventoRow,
  EventoSave,
  IGestionEventosRepository,
  Opcion,
} from "../core/eventosService.js";
import { GestionForeignKeyError } from "../core/gestionService.js";

/**
 * Eventos fusionados (tabla Events de la app + asignaciones de gestión), calendario y tablero.
 * Postgres 9.2: sin FILTER, LATERAL, ON CONFLICT ni json_agg con ORDER; todo por SQL explícito
 * (con `omitNull: true` un Model.update ignoraría los campos que se vacían).
 * Los eventos borrados (deletedAt) no aparecen en ningún lado.
 */

const select = <T = any>(sql: string, replacements: Record<string, unknown> = {}, transaction?: Transaction) =>
  sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction }) as Promise<T[]>;

const rowCount = (result: unknown): number => {
  const meta = (result as [unknown, unknown])?.[1];
  return Number(typeof meta === "number" ? meta : (meta as { rowCount?: number })?.rowCount) || 0;
};

const exec = async (sql: string, replacements: Record<string, unknown>, transaction?: Transaction) =>
  rowCount(await sequelize.query(sql, { replacements, transaction }));

const n = (v: unknown) => Number(v) || 0;

const EVENT_COLS = `e.id, e.title, e."eventType", e.description,
    to_char(e."startDate", 'YYYY-MM-DD') AS "startDate", to_char(e."endDate", 'YYYY-MM-DD') AS "endDate",
    e."startTime", e."endTime", e.place, e.modality, e.notes, e."internalNotes", e."imageUrl",
    e."visibleInApp", e.origen, e."createdAt", e."updatedAt"`;

const toEvento = (r: any): EventoRow => ({
  id: String(r.id),
  title: r.title ?? null,
  eventType: r.eventType ?? null,
  description: r.description ?? null,
  startDate: r.startDate ?? null,
  endDate: r.endDate ?? null,
  startTime: r.startTime ?? null,
  endTime: r.endTime ?? null,
  place: r.place ?? null,
  modality: r.modality ?? null,
  notes: r.notes ?? null,
  internalNotes: r.internalNotes ?? null,
  imageUrl: r.imageUrl ?? null,
  visibleInApp: r.visibleInApp === true,
  origen: r.origen === "gestion" ? "gestion" : "app",
  staff: [],
  merchandising: [],
  speakers: [],
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

/** Completa staff, merchandising y speakers de los eventos dados (3 consultas). */
const conAsignaciones = async (rows: EventoRow[], transaction?: Transaction): Promise<EventoRow[]> => {
  if (!rows.length) return rows;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ids = [...byId.keys()];
  const [staff, merch, speakers] = await Promise.all([
    select(
      `SELECT es."eventId", s.id, s."nombreApellido" FROM "GestionEventoStaff" es
       JOIN "GestionStaff" s ON s.id = es."staffId" WHERE es."eventId" IN (:ids) ORDER BY s."nombreApellido" ASC, s.id ASC`,
      { ids },
      transaction,
    ),
    select(
      `SELECT em."eventId", m.id, m.producto FROM "GestionEventoMerchandising" em
       JOIN "GestionMerchandising" m ON m.id = em."merchandisingId" WHERE em."eventId" IN (:ids) ORDER BY m.producto ASC, m.id ASC`,
      { ids },
      transaction,
    ),
    select(
      `SELECT ep."eventId", sp.id, sp."nombreApellido" FROM "GestionEventoSpeakers" ep
       JOIN "GestionSpeakers" sp ON sp.id = ep."speakerId" WHERE ep."eventId" IN (:ids) ORDER BY sp."nombreApellido" ASC, sp.id ASC`,
      { ids },
      transaction,
    ),
  ]);
  for (const r of staff) byId.get(String(r.eventId))?.staff.push({ id: Number(r.id), nombreApellido: r.nombreApellido });
  for (const r of merch) byId.get(String(r.eventId))?.merchandising.push({ id: Number(r.id), producto: r.producto });
  for (const r of speakers) byId.get(String(r.eventId))?.speakers.push({ id: Number(r.id), nombreApellido: r.nombreApellido });
  return rows;
};

const LINKS = [
  { tabla: "GestionEventoStaff", col: "staffId", key: "staffIds" },
  { tabla: "GestionEventoMerchandising", col: "merchandisingId", key: "merchandisingIds" },
  { tabla: "GestionEventoSpeakers", col: "speakerId", key: "speakerIds" },
] as const;

const PUBLIC_COLS = ["title", "eventType", "description", "startDate", "endDate", "startTime", "endTime", "place", "modality"] as const;

export const GestionEventosRepository = (): IGestionEventosRepository => ({
  async listEventos(f: EventoFilters, hoy: string) {
    const cond = [`e."deletedAt" IS NULL`];
    const rep: Record<string, unknown> = { hoy };
    if (f.q) {
      cond.push(`(e.title ILIKE :q OR e.place ILIKE :q)`);
      rep.q = likePattern(f.q);
    }
    if (f.eventType) {
      cond.push(`e."eventType" = :eventType`);
      rep.eventType = f.eventType;
    }
    if (f.modality) {
      cond.push(`e.modality = :modality`);
      rep.modality = f.modality;
    }
    if (f.visibleInApp !== null) {
      cond.push(`e."visibleInApp" = :visible`);
      rep.visible = f.visibleInApp;
    }
    if (f.when === "upcoming") cond.push(`COALESCE(e."endDate", e."startDate") >= :hoy`);
    if (f.when === "past") cond.push(`COALESCE(e."endDate", e."startDate") < :hoy`);
    const rows = await select(
      `SELECT ${EVENT_COLS} FROM "Events" e WHERE ${cond.join(" AND ")}
       ORDER BY e."startDate" DESC NULLS LAST, e."startTime" DESC NULLS LAST, e."createdAt" DESC`,
      rep,
    );
    return conAsignaciones(rows.map(toEvento));
  },

  async getEvento(id: string) {
    const rows = await select(`SELECT ${EVENT_COLS} FROM "Events" e WHERE e.id = :id AND e."deletedAt" IS NULL`, { id });
    if (!rows.length) return null;
    return (await conAsignaciones([toEvento(rows[0])]))[0];
  },

  async saveEvento(id: string | null, data: EventoSave) {
    try {
      return await sequelize.transaction(async (transaction) => {
        const now = new Date();
        const sets: string[] = [`"internalNotes" = :internalNotes`];
        const rep: Record<string, unknown> = { internalNotes: data.interno.internalNotes, now };
        if (data.publico) {
          for (const c of PUBLIC_COLS) {
            sets.push(`"${c}" = :${c}`);
            rep[c] = data.publico[c];
          }
        }
        if (data.notes !== undefined) {
          sets.push(`notes = :notes`);
          rep.notes = data.notes;
        }
        if (data.visibleInApp !== undefined) {
          sets.push(`"visibleInApp" = :visibleInApp`);
          rep.visibleInApp = data.visibleInApp;
        }
        if (data.imageUrl !== undefined) {
          sets.push(`"imageUrl" = :imageUrl`);
          rep.imageUrl = data.imageUrl;
        }

        let eventId: string;
        if (id === null) {
          const cols = sets.map((s) => s.split(" = ")[0]);
          const vals = sets.map((s) => s.split(" = ")[1]);
          const [rows] = (await sequelize.query(
            `INSERT INTO "Events" (id, ${cols.join(", ")}, origen, "createdAt", "updatedAt")
             VALUES (:newId, ${vals.join(", ")}, :origen, :now, :now) RETURNING id`,
            {
              replacements: { ...rep, newId: crypto.randomUUID(), origen: data.origen ?? "gestion" },
              transaction,
            },
          )) as unknown as [any[]];
          eventId = String(rows[0].id);
        } else {
          const locked = await select(
            `SELECT id FROM "Events" WHERE id = :id AND "deletedAt" IS NULL FOR UPDATE`,
            { id },
            transaction,
          );
          if (!locked.length) return null;
          await exec(`UPDATE "Events" SET ${sets.join(", ")}, "updatedAt" = :now WHERE id = :id`, { ...rep, id }, transaction);
          eventId = id;
        }

        // Asignaciones: se reescriben completas en cada guardado (como eventos.php).
        for (const l of LINKS) {
          await exec(`DELETE FROM "${l.tabla}" WHERE "eventId" = :eventId`, { eventId }, transaction);
          for (const otherId of data.interno[l.key]) {
            await exec(
              `INSERT INTO "${l.tabla}" ("eventId", "${l.col}", "createdAt") VALUES (:eventId, :otherId, :now)`,
              { eventId, otherId, now },
              transaction,
            );
          }
        }
        return eventId;
      });
    } catch (e) {
      if ((e as any)?.name === "SequelizeForeignKeyConstraintError") throw new GestionForeignKeyError();
      throw e;
    }
  },

  async deleteEvento(id: string) {
    const now = new Date();
    return (
      (await exec(`UPDATE "Events" SET "deletedAt" = :now, "updatedAt" = :now WHERE id = :id AND "deletedAt" IS NULL`, {
        id,
        now,
      })) > 0
    );
  },

  async existentes(tabla, ids) {
    if (!ids.length) return [];
    const t = { staff: "GestionStaff", merchandising: "GestionMerchandising", speakers: "GestionSpeakers" }[tabla];
    return (await select(`SELECT id FROM "${t}" WHERE id IN (:ids)`, { ids })).map((r: any) => Number(r.id));
  },

  async opciones() {
    const op = async (sql: string): Promise<Opcion[]> =>
      (await select(sql)).map((r: any) => ({ id: Number(r.id), text: String(r.text) }));
    const [staff, merchandising, speakers] = await Promise.all([
      op(`SELECT id, "nombreApellido" AS text FROM "GestionStaff" ORDER BY "nombreApellido" ASC, id ASC`),
      op(`SELECT id, producto AS text FROM "GestionMerchandising" ORDER BY producto ASC, id ASC`),
      op(`SELECT id, "nombreApellido" AS text FROM "GestionSpeakers" ORDER BY "nombreApellido" ASC, id ASC`),
    ]);
    return { staff, merchandising, speakers };
  },

  async calendario(desde: string, hasta: string): Promise<CalendarioRaw> {
    const [eventos, staff, publicaciones] = await Promise.all([
      select(
        `SELECT ${EVENT_COLS} FROM "Events" e
         WHERE e."deletedAt" IS NULL AND COALESCE(e."startDate", e."endDate") IS NOT NULL
           AND COALESCE(e."startDate", e."endDate") <= :hasta AND COALESCE(e."endDate", e."startDate") >= :desde
         ORDER BY e."startTime" IS NULL, e."startTime" ASC, e.title ASC`,
        { desde, hasta },
      ),
      select(
        `SELECT "nombreApellido", to_char("fechaNacimiento", 'YYYY-MM-DD') AS "fechaNacimiento"
         FROM "GestionStaff" WHERE "fechaNacimiento" IS NOT NULL AND EXTRACT(MONTH FROM "fechaNacimiento") = :mes
         ORDER BY EXTRACT(DAY FROM "fechaNacimiento") ASC, "nombreApellido" ASC`,
        { mes: Number(desde.slice(5, 7)) },
      ),
      select(
        `SELECT id, titulo, descripcion, medios, estado, to_char("fechaPublicacion", 'YYYY-MM-DD') AS "fechaPublicacion"
         FROM "GestionPublicaciones" WHERE "fechaPublicacion" BETWEEN :desde AND :hasta ORDER BY titulo ASC, id ASC`,
        { desde, hasta },
      ),
    ]);
    return {
      eventos: eventos.map(toEvento),
      staff,
      publicaciones: publicaciones.map((p: any) => ({
        ...p,
        id: Number(p.id),
        medios: String(p.medios ?? "").split(",").filter(Boolean),
      })),
    };
  },

  async dashboard(hoy: string, finMes: string, desdeVentana: string, hastaVentana: string): Promise<DashboardRaw> {
    const one = async (sql: string, rep: Record<string, unknown> = {}) => (await select(sql, rep))[0] ?? {};
    const r = { hoy, finMes, desdeVentana, hastaVentana };
    const [
      staffActivo,
      speakers,
      empresas,
      ingreso,
      pasantes,
      pasantias,
      eventosProximos,
      porTipo,
      porMes,
      areas,
      sinArea,
      nacimientos,
      pubs,
      proximos,
      enCurso,
    ] = await Promise.all([
      one(`SELECT COUNT(*) AS n FROM "GestionStaff" WHERE estado = 'activo'`),
      one(`SELECT COUNT(*) AS n FROM "GestionSpeakers"`),
      one(`SELECT COUNT(*) AS total,
                  COALESCE(SUM(CASE WHEN contactada THEN 1 ELSE 0 END), 0) AS contactadas,
                  COALESCE(SUM(CASE WHEN "realizaDonacion" THEN 1 ELSE 0 END), 0) AS donantes
           FROM "GestionEmpresas"`),
      // Ingreso total: empresas que donan con un tipo de donación con importe (dashboard.php).
      one(`SELECT COALESCE(SUM(td.importe), 0) AS total FROM "GestionEmpresas" e
           JOIN "GestionTiposDonacion" td ON td.id = e."tipoDonacionId"
           WHERE e."realizaDonacion" = true AND td.importe > 0`),
      one(`SELECT COUNT(*) AS total,
                  COALESCE(SUM(CASE WHEN "insercionLaboral" THEN 1 ELSE 0 END), 0) AS trabajo,
                  COALESCE(SUM(CASE WHEN "tipoPractica" = 'profesional' THEN 1 ELSE 0 END), 0) AS profesional,
                  COALESCE(SUM(CASE WHEN "tipoPractica" = 'solidaria' THEN 1 ELSE 0 END), 0) AS solidaria
           FROM "GestionPasantes"`),
      one(
        `SELECT COALESCE(SUM(CASE WHEN "fechaInicio" > :hoy THEN 1 ELSE 0 END), 0) AS programadas,
                COALESCE(SUM(CASE WHEN "fechaInicio" <= :hoy AND ("fechaFin" IS NULL OR "fechaFin" >= :hoy) THEN 1 ELSE 0 END), 0) AS "enCurso",
                COALESCE(SUM(CASE WHEN "fechaFin" IS NOT NULL AND "fechaFin" < :hoy THEN 1 ELSE 0 END), 0) AS finalizadas
         FROM "GestionPasantias"`,
        r,
      ),
      one(`SELECT COUNT(*) AS n FROM "Events" WHERE "deletedAt" IS NULL AND COALESCE("endDate", "startDate") >= :hoy`, r),
      select(`SELECT "eventType", COUNT(*) AS total FROM "Events" WHERE "deletedAt" IS NULL GROUP BY "eventType"`),
      select(
        `SELECT to_char("startDate", 'YYYY-MM') AS mes, "eventType", COUNT(*) AS total FROM "Events"
         WHERE "deletedAt" IS NULL AND "startDate" >= :desdeVentana AND "startDate" < :hastaVentana
         GROUP BY to_char("startDate", 'YYYY-MM'), "eventType"`,
        r,
      ),
      select(
        `SELECT a.nombre, COUNT(s.id) AS total FROM "GestionAreas" a
         LEFT JOIN "GestionStaffAreas" sa ON sa."areaId" = a.id
         LEFT JOIN "GestionStaff" s ON s.id = sa."staffId" AND s.estado = 'activo'
         GROUP BY a.id, a.nombre ORDER BY COUNT(s.id) DESC, a.nombre ASC LIMIT 5`,
      ),
      one(`SELECT COUNT(*) AS n FROM "GestionStaff" s WHERE s.estado = 'activo'
           AND NOT EXISTS (SELECT 1 FROM "GestionStaffAreas" sa WHERE sa."staffId" = s.id)`),
      select(
        `SELECT "nombreApellido", to_char("fechaNacimiento", 'YYYY-MM-DD') AS "fechaNacimiento"
         FROM "GestionStaff" WHERE "fechaNacimiento" IS NOT NULL`,
      ),
      select(
        `SELECT id, titulo, medios, estado, to_char("fechaPublicacion", 'YYYY-MM-DD') AS "fechaPublicacion"
         FROM "GestionPublicaciones"
         WHERE "fechaPublicacion" >= :hoy AND "fechaPublicacion" <= :finMes AND estado IN ('pendiente', 'programada')
         ORDER BY "fechaPublicacion" ASC, titulo ASC LIMIT 6`,
        r,
      ),
      select(
        `SELECT id, title, "eventType", to_char("startDate", 'YYYY-MM-DD') AS "startDate",
                to_char("endDate", 'YYYY-MM-DD') AS "endDate", "startTime", "visibleInApp"
         FROM "Events" WHERE "deletedAt" IS NULL AND COALESCE("endDate", "startDate") >= :hoy
         ORDER BY COALESCE("startDate", "endDate") ASC, "startTime" IS NULL, "startTime" ASC LIMIT 6`,
        r,
      ),
      select(
        `SELECT pa.id, p."nombreApellido" AS pasante, e.nombre AS empresa,
                to_char(pa."fechaInicio", 'YYYY-MM-DD') AS "fechaInicio", pa."tieneSeguro"
         FROM "GestionPasantias" pa
         JOIN "GestionPasantes" p ON p.id = pa."pasanteId"
         JOIN "GestionEmpresas" e ON e.id = pa."empresaId"
         WHERE pa."fechaInicio" <= :hoy AND (pa."fechaFin" IS NULL OR pa."fechaFin" >= :hoy)
         ORDER BY pa."fechaInicio" DESC LIMIT 6`,
        r,
      ),
    ]);

    return {
      staffActivo: n(staffActivo.n),
      speakers: n(speakers.n),
      empresas: { total: n(empresas.total), contactadas: n(empresas.contactadas), donantes: n(empresas.donantes) },
      ingresoDonaciones: Number(ingreso.total) || 0,
      pasantes: {
        total: n(pasantes.total),
        trabajo: n(pasantes.trabajo),
        profesional: n(pasantes.profesional),
        solidaria: n(pasantes.solidaria),
      },
      pasantias: { programadas: n(pasantias.programadas), enCurso: n(pasantias.enCurso), finalizadas: n(pasantias.finalizadas) },
      eventosProximos: n(eventosProximos.n),
      eventosPorTipo: porTipo.map((x: any) => ({ eventType: x.eventType ?? null, total: n(x.total) })),
      eventosPorMes: porMes.map((x: any) => ({ mes: String(x.mes), eventType: x.eventType ?? null, total: n(x.total) })),
      staffPorArea: areas.map((x: any) => ({ nombre: String(x.nombre), total: n(x.total) })),
      sinArea: n(sinArea.n),
      nacimientos,
      publicacionesDelMes: pubs.map((p: any) => ({
        ...p,
        id: Number(p.id),
        medios: String(p.medios ?? "").split(",").filter(Boolean),
      })),
      proximosEventos: proximos.map((x: any) => ({ ...x, id: String(x.id), visibleInApp: x.visibleInApp === true })),
      pasantiasEnCurso: enCurso.map((x: any) => ({ ...x, id: Number(x.id), tieneSeguro: x.tieneSeguro === true })),
    };
  },
});
