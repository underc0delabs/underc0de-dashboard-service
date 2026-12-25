import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { ENTIDADES, columnasBusqueda, columnasDe, type Campo, type Entidad, type EntidadKey } from "../core/domain/entidades.js";
import { likePattern } from "../core/domain/valores.js";
import { COLUMNAS_COPIA, planCopia, raizDe } from "../core/domain/copias.js";
import type {
  DashboardDatos,
  Edicion,
  EdicionInput,
  FiltrosLista,
  IUcdayRepository,
  Opciones,
} from "../core/ucdayService.js";

/**
 * Consultas de Underc0de Day. Postgres 9.2: sin FILTER, LATERAL ni ON CONFLICT.
 * Todo por SQL explícito (con `omitNull: true` un Model.update ignoraría los campos que se vacían).
 * Tablas y columnas salen SOLO de core/domain/entidades.ts (lista blanca); los valores van siempre
 * como parámetros. Toda consulta de datos filtra por edicion_id.
 */
const select = <T = any>(sql: string, replacements: Record<string, unknown> = {}, transaction?: Transaction) =>
  sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction }) as Promise<T[]>;

const rowCount = (result: unknown): number => {
  const meta = (result as [unknown, unknown])?.[1];
  return Number(typeof meta === "number" ? meta : (meta as { rowCount?: number })?.rowCount) || 0;
};

const exec = async (sql: string, replacements: Record<string, unknown>, transaction?: Transaction) =>
  rowCount(await sequelize.query(sql, { replacements, transaction }));

const q = (ident: string) => `"${ident.replace(/"/g, "")}"`;

const relTable = (f: Campo) => ENTIDADES[f.rel as EntidadKey].table;
const relLabel = (f: Campo) => ENTIDADES[f.rel as EntidadKey].labelCol;

/** Lista de columnas del SELECT (fechas como texto AAAA-MM-DD, etiquetas de las FK). */
const selectCols = (e: Entidad) => {
  const cols = ["t.id"];
  for (const f of columnasDe(e)) {
    if (f.type === "date") cols.push(`to_char(t.${q(f.name)}, 'YYYY-MM-DD') AS ${q(f.name)}`);
    else cols.push(`t.${q(f.name)}`);
    if (f.type === "fk") {
      cols.push(`(SELECT r.${q(relLabel(f))} FROM ${q(relTable(f))} r WHERE r.id = t.${q(f.name)}) AS ${q(`${f.name}_label`)}`);
    }
  }
  if (e.key === "empresas") cols.push("t.logo_archivo", "t.logo_nombre", "t.tipo_stand_id");
  cols.push("t.created_at", "t.updated_at");
  return cols.join(", ");
};

/** numeric/int de pg llegan como texto: a número. */
const toRow = (e: Entidad, r: any) => {
  const out: any = { ...r, id: Number(r.id) };
  for (const f of columnasDe(e)) {
    const v = r[f.name];
    if (f.type === "money" || f.type === "money_usd" || f.type === "int") out[f.name] = v === null || v === undefined ? 0 : Number(v);
    else if (f.type === "fk") out[f.name] = v === null || v === undefined ? null : Number(v);
    else if (f.type === "bool") out[f.name] = v === true;
  }
  if (e.key === "empresas") out.tipo_stand_id = r.tipo_stand_id === null || r.tipo_stand_id === undefined ? null : Number(r.tipo_stand_id);
  return out;
};

/** Agrega el equipo (multiselect) a las áreas listadas. */
const conEquipo = async (e: Entidad, rows: any[], transaction?: Transaction) => {
  if (e.key !== "areas" || !rows.length) return rows;
  const ids = rows.map((r) => r.id);
  const links = await select(
    `SELECT a.area_id, s.id AS staff_id, s.nombre FROM ucday_area_staff a JOIN ucday_staff s ON s.id = a.staff_id
      WHERE a.area_id IN (:ids) ORDER BY s.nombre ASC, s.id ASC`,
    { ids },
    transaction,
  );
  for (const r of rows) {
    const mine = links.filter((l) => Number(l.area_id) === r.id);
    r.equipo = mine.map((l) => Number(l.staff_id));
    r.equipo_labels = mine.map((l) => String(l.nombre));
  }
  return rows;
};

/** WHERE de un listado (búsqueda + filtros), siempre con la edición. */
const whereLista = (e: Entidad, ed: number, f: FiltrosLista) => {
  const cond = ["t.edicion_id = :ed"];
  const rep: Record<string, unknown> = { ed };
  if (f.q) {
    const cols = columnasBusqueda(e);
    if (cols.length) {
      cond.push(`(${cols.map((c) => `t.${q(c)}::text ILIKE :like`).join(" OR ")})`);
      rep.like = likePattern(f.q);
    }
  }
  let i = 0;
  for (const [name, value] of Object.entries(f.filtros)) {
    const campo = e.fields.find((x) => x.name === name && x.filter);
    if (!campo) continue;
    const p = `f${i++}`;
    if (campo.type === "text" || campo.type === "textarea") {
      cond.push(`t.${q(name)} ILIKE :${p}`);
      rep[p] = likePattern(String(value));
    } else {
      cond.push(`t.${q(name)} = :${p}`);
      rep[p] = value;
    }
  }
  return { where: `WHERE ${cond.join(" AND ")}`, rep };
};

const orderLista = (e: Entidad, f: FiltrosLista) => {
  let [col, dir] = e.orderBy as [string, string];
  if (f.sort) {
    col = f.sort;
    dir = f.dir === "desc" ? "DESC" : "ASC";
  }
  if (col === "id") return `t.id ${dir}`;
  const campo = e.fields.find((x) => x.name === col);
  if (!campo || campo.type === "multiselect_fk") return `t.id DESC`;
  if (campo.type === "image") return `t.logo_nombre ${dir} NULLS LAST, t.id ${dir}`;
  if (campo.type === "fk") {
    return `(SELECT r.${q(relLabel(campo))} FROM ${q(relTable(campo))} r WHERE r.id = t.${q(col)}) ${dir} NULLS LAST, t.id ${dir}`;
  }
  return `t.${q(col)} ${dir}, t.id ${dir}`;
};

const EDICION_SELECT = `SELECT id, nombre, anio, to_char(fecha_evento, 'YYYY-MM-DD') AS fecha_evento, event_id,
    (SELECT "title" FROM "Events" ev WHERE ev.id = e.event_id AND ev."deletedAt" IS NULL) AS evento_titulo,
    legacy_id, datos_parciales, nota, cotizacion_dolar, created_at, updated_at
  FROM ucday_ediciones e`;

const toEdicion = (r: any): Edicion => ({
  id: Number(r.id),
  nombre: r.nombre,
  anio: Number(r.anio),
  fecha_evento: r.fecha_evento ?? null,
  event_id: r.event_id ?? null,
  evento_titulo: r.evento_titulo ?? null,
  importada: r.legacy_id !== null && r.legacy_id !== undefined,
  datos_parciales: r.datos_parciales === true,
  nota: r.nota ?? null,
  cotizacion_dolar: r.cotizacion_dolar === null || r.cotizacion_dolar === undefined ? null : Number(r.cotizacion_dolar),
  created_at: r.created_at,
  updated_at: r.updated_at,
});

/** Tablas con datos de una edición (para no borrar una edición con datos). */
// Con tareas o documentos de la base de conocimiento (E2) tampoco se borra: las imágenes de las
// tareas viven en disco y se perderían sin rastro.
const TABLAS_DATOS = ["ucday_empresas", "ucday_ingresos", "ucday_egresos", "ucday_staff", "ucday_asistentes", "ucday_tareas", "ucday_kb_archivos"];

export const UcdayRepository = (): IUcdayRepository => ({
  /* ---------- Ediciones ---------- */
  async listEdiciones() {
    return (await select(`${EDICION_SELECT} ORDER BY anio DESC, id DESC`)).map(toEdicion);
  },
  async getEdicion(id) {
    const rows = await select(`${EDICION_SELECT} WHERE e.id = :id`, { id });
    return rows.length ? toEdicion(rows[0]) : null;
  },
  async eventoExiste(eventId) {
    return (await select(`SELECT 1 AS x FROM "Events" WHERE id = :id AND "deletedAt" IS NULL`, { id: eventId })).length > 0;
  },
  async createEdicion(d: EdicionInput, copiarDe) {
    return sequelize.transaction(async (t) => {
      const [rows] = (await sequelize.query(
        `INSERT INTO ucday_ediciones (nombre, anio, fecha_evento, event_id, cotizacion_dolar, created_at, updated_at)
         VALUES (:nombre, :anio, :fecha_evento, :event_id, :cotizacion_dolar, now(), now()) RETURNING id`,
        { replacements: { ...d, cotizacion_dolar: d.cotizacion_dolar ?? null }, transaction: t },
      )) as unknown as [any[]];
      const id = Number(rows[0].id);
      if (copiarDe) {
        // Catálogos: niveles de sponsoreo, tipos de stand y áreas (sin encargado ni equipo: el
        // staff es de cada edición). Las columnas de tareas las copia el módulo de tareas.
        await exec(
          `INSERT INTO ucday_niveles_sponsoreo (edicion_id, nombre, precio, descripcion, created_at, updated_at)
           SELECT :id, nombre, precio, descripcion, now(), now() FROM ucday_niveles_sponsoreo WHERE edicion_id = :src ORDER BY id`,
          { id, src: copiarDe },
          t,
        );
        await exec(
          `INSERT INTO ucday_tipos_stand (edicion_id, nombre, descripcion, created_at, updated_at)
           SELECT :id, nombre, descripcion, now(), now() FROM ucday_tipos_stand WHERE edicion_id = :src ORDER BY id`,
          { id, src: copiarDe },
          t,
        );
        await exec(
          `INSERT INTO ucday_areas (edicion_id, nombre, cantidad_espacios, notas, created_at, updated_at)
           SELECT :id, nombre, cantidad_espacios, notas, now(), now() FROM ucday_areas WHERE edicion_id = :src ORDER BY id`,
          { id, src: copiarDe },
          t,
        );
        for (const hook of copiaCatalogosHooks) await hook(copiarDe, id, t);
      }
      return id;
    });
  },
  async updateEdicion(id, d) {
    return (
      (await exec(
        `UPDATE ucday_ediciones SET nombre = :nombre, anio = :anio, fecha_evento = :fecha_evento, event_id = :event_id,
           ${d.cotizacion_dolar !== undefined ? "cotizacion_dolar = :cotizacion_dolar," : ""} updated_at = now() WHERE id = :id`,
        { ...d, cotizacion_dolar: d.cotizacion_dolar ?? null, id },
      )) > 0
    );
  },
  async contarDatosEdicion(id) {
    let n = 0;
    for (const t of TABLAS_DATOS) {
      const r = await select(`SELECT COUNT(*) AS c FROM ${t} WHERE edicion_id = :id`, { id });
      n += Number(r[0].c) || 0;
    }
    return n;
  },
  async deleteEdicion(id) {
    return (await exec(`DELETE FROM ucday_ediciones WHERE id = :id`, { id })) > 0;
  },

  /* ---------- Configuración global ---------- */
  async getConfig(claves) {
    const rows = await select(`SELECT clave, valor FROM ucday_config WHERE clave IN (:claves)`, { claves });
    const out: Record<string, string | null> = {};
    for (const r of rows) out[r.clave] = r.valor;
    return out;
  },
  async setConfig(valores) {
    await sequelize.transaction(async (t) => {
      for (const [clave, valor] of Object.entries(valores)) {
        const n = await exec(`UPDATE ucday_config SET valor = :valor, updated_at = now() WHERE clave = :clave`, { clave, valor }, t);
        if (!n) await exec(`INSERT INTO ucday_config (clave, valor, updated_at) VALUES (:clave, :valor, now())`, { clave, valor }, t);
      }
    });
  },

  /* ---------- CRUD genérico ---------- */
  async list(e, ed, f) {
    const { where, rep } = whereLista(e, ed, f);
    const total = Number((await select(`SELECT COUNT(*) AS c FROM ${q(e.table)} t ${where}`, rep))[0].c) || 0;
    const rows = await select(
      `SELECT ${selectCols(e)} FROM ${q(e.table)} t ${where} ORDER BY ${orderLista(e, f)}
       ${f.perPage ? "LIMIT :limit OFFSET :offset" : ""}`,
      { ...rep, limit: f.perPage, offset: f.perPage ? (f.page - 1) * f.perPage : 0 },
    );
    return { rows: await conEquipo(e, rows.map((r) => toRow(e, r))), total };
  },
  async get(e, ed, id) {
    const rows = await select(`SELECT ${selectCols(e)} FROM ${q(e.table)} t WHERE t.id = :id AND t.edicion_id = :ed`, { id, ed });
    if (!rows.length) return null;
    return (await conEquipo(e, [toRow(e, rows[0])]))[0];
  },
  async create(e, ed, d, logo) {
    return sequelize.transaction(async (t) => {
      const cols = Object.keys(d.columnas);
      const rep: Record<string, unknown> = { ed };
      cols.forEach((c, i) => (rep[`c${i}`] = d.columnas[c]));
      const extra = e.key === "empresas" ? ", logo_archivo, logo_nombre" : "";
      const extraV = e.key === "empresas" ? ", :logoArchivo, :logoNombre" : "";
      rep.logoArchivo = logo?.archivo ?? null;
      rep.logoNombre = logo?.nombre ?? null;
      const [rows] = (await sequelize.query(
        `INSERT INTO ${q(e.table)} (edicion_id, ${cols.map(q).join(", ")}${extra}, created_at, updated_at)
         VALUES (:ed, ${cols.map((_, i) => `:c${i}`).join(", ")}${extraV}, now(), now()) RETURNING id`,
        { replacements: rep, transaction: t },
      )) as unknown as [any[]];
      const id = Number(rows[0].id);
      await syncMulti(e, id, d.multi, t);
      return id;
    });
  },
  async update(e, ed, id, d, logo) {
    return sequelize.transaction(async (t) => {
      const prev = await select(
        `SELECT id${e.key === "empresas" ? ", logo_archivo" : ""} FROM ${q(e.table)} WHERE id = :id AND edicion_id = :ed FOR UPDATE`,
        { id, ed },
        t,
      );
      if (!prev.length) return null;
      const cols = Object.keys(d.columnas);
      const rep: Record<string, unknown> = { id, ed };
      cols.forEach((c, i) => (rep[`c${i}`] = d.columnas[c]));
      let extra = "";
      if (e.key === "empresas" && logo !== undefined) {
        extra = ", logo_archivo = :logoArchivo, logo_nombre = :logoNombre";
        rep.logoArchivo = logo?.archivo ?? null;
        rep.logoNombre = logo?.nombre ?? null;
      }
      await exec(
        `UPDATE ${q(e.table)} SET ${cols.map((c, i) => `${q(c)} = :c${i}`).join(", ")}${extra}, updated_at = now()
         WHERE id = :id AND edicion_id = :ed`,
        rep,
        t,
      );
      await syncMulti(e, id, d.multi, t);
      return { logoAnterior: (prev[0].logo_archivo as string | null) ?? null };
    });
  },
  async remove(e, ed, id) {
    const [rows] = (await sequelize.query(
      `DELETE FROM ${q(e.table)} WHERE id = :id AND edicion_id = :ed RETURNING id${e.key === "empresas" ? ", logo_archivo" : ""}`,
      { replacements: { id, ed } },
    )) as unknown as [any[]];
    if (!rows?.length) return null;
    return { logo: (rows[0].logo_archivo as string | null) ?? null };
  },
  async idsEnEdicion(rel, ed, ids) {
    if (!ids.length) return [];
    const rows = await select(`SELECT id FROM ${q(ENTIDADES[rel].table)} WHERE edicion_id = :ed AND id IN (:ids)`, { ed, ids });
    return rows.map((r) => Number(r.id));
  },
  async idsPorNombre(rel, ed) {
    const e = ENTIDADES[rel];
    return (await select(`SELECT id, ${q(e.labelCol)} AS label FROM ${q(e.table)} WHERE edicion_id = :ed`, { ed })).map((r) => ({
      id: Number(r.id),
      label: String(r.label ?? ""),
    }));
  },
  async sugerencias(e, ed, campo) {
    const rows = await select(
      `SELECT DISTINCT t.${q(campo)} AS v FROM ${q(e.table)} t
        WHERE t.edicion_id = :ed AND t.${q(campo)} IS NOT NULL AND t.${q(campo)} <> '' ORDER BY v ASC LIMIT 200`,
      { ed },
    );
    return rows.map((r) => String(r.v));
  },
  async logoDe(id) {
    const rows = await select(`SELECT logo_archivo, logo_nombre FROM ucday_empresas WHERE id = :id`, { id });
    return rows.length ? { archivo: rows[0].logo_archivo ?? null, nombre: rows[0].logo_nombre ?? null } : null;
  },

  async opciones(ed, excluirEmpresaId) {
    const orden = (rows: any[]) => rows.map((r) => ({ ...r, id: Number(r.id) }));
    const empresas = orden(
      await select(`SELECT id, nombre AS text, es_empresa_amiga AS amiga FROM ucday_empresas WHERE edicion_id = :ed ORDER BY nombre ASC, id ASC`, { ed }),
    );
    const niveles = orden(
      await select(`SELECT id, nombre AS text, precio FROM ucday_niveles_sponsoreo WHERE edicion_id = :ed ORDER BY nombre ASC, id ASC`, { ed }),
    ).map((r: any) => ({ ...r, precio: Number(r.precio) }));
    const staff = orden(await select(`SELECT id, nombre AS text FROM ucday_staff WHERE edicion_id = :ed ORDER BY nombre ASC, id ASC`, { ed }));
    const tiposStand = orden(await select(`SELECT id, nombre AS text FROM ucday_tipos_stand WHERE edicion_id = :ed ORDER BY nombre ASC, id ASC`, { ed }));
    const areas = await disponibilidad(ed, excluirEmpresaId);
    const out: Opciones = {
      empresas: empresas.map((r: any) => ({ id: r.id, text: r.text, amiga: r.amiga === true })),
      niveles_sponsoreo: niveles,
      staff,
      tipos_stand: tiposStand,
      areas,
    };
    return out;
  },

  async dashboard(ed) {
    return dashboardDatos(ed);
  },

  /* ---------- E3: copiar entre ediciones ---------- */
  async filasParaCopiar(ent, desde, hacia, ids) {
    const cols = COLUMNAS_COPIA[ent].map((c) => `t.${q(c)}`).join(", ");
    const extra = ent === "empresas" ? ", t.logo_archivo, t.logo_nombre" : "";
    const tabla = q(ENTIDADES[ent].table);
    if (ids && !ids.length) return { fuente: [], destino: [] };
    const fuente = await select(
      `SELECT t.id, t.origen_id, ${cols}${extra} FROM ${tabla} t
        WHERE t.edicion_id = :desde ${ids ? "AND t.id IN (:ids)" : ""} ORDER BY t.nombre ASC, t.id ASC`,
      { desde, ids: ids ?? [0] },
    );
    const destino = await select(`SELECT id, origen_id, nombre FROM ${tabla} WHERE edicion_id = :hacia`, { hacia });
    const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    return {
      fuente: fuente.map((r) => ({ ...r, id: Number(r.id), origen_id: n(r.origen_id), nombre: String(r.nombre ?? "") })),
      destino: destino.map((r) => ({ id: Number(r.id), origen_id: n(r.origen_id), nombre: String(r.nombre ?? "") })),
    };
  },
  async insertarCopias(ent, hacia, items) {
    const cols = COLUMNAS_COPIA[ent];
    const tabla = q(ENTIDADES[ent].table);
    return sequelize.transaction(async (t) => {
      // Una copia a la vez por edición destino: el control de duplicados se repite acá adentro.
      await select(`SELECT pg_advisory_xact_lock(7311, :hacia) AS x`, { hacia }, t);
      const destino = (await select(`SELECT id, origen_id, nombre FROM ${tabla} WHERE edicion_id = :hacia`, { hacia }, t)).map((r) => ({
        id: Number(r.id),
        origen_id: r.origen_id === null ? null : Number(r.origen_id),
        nombre: String(r.nombre ?? ""),
      }));
      const plan = planCopia(items.map((i) => i.fila), destino);
      const ok = new Set(plan.copiar.map((f) => f.id));
      const insertadas: number[] = [];
      for (const it of items) {
        if (!ok.has(it.fila.id)) continue;
        const rep: Record<string, unknown> = { hacia, origen: raizDe(it.fila) };
        cols.forEach((c, i) => {
          const v = it.fila[c];
          rep[`c${i}`] = typeof v === "boolean" ? v : v === undefined ? null : v;
        });
        // Empresas: todo lo de la edición arranca de cero (confirmación por defecto "Esperando
        // respuesta"; sin área, stand, pago, ingresos ni publicado en redes).
        const logo = ent === "empresas" ? ", logo_archivo, logo_nombre" : "";
        const logoV = ent === "empresas" ? ", :logoArchivo, :logoNombre" : "";
        rep.logoArchivo = it.logo?.archivo ?? null;
        rep.logoNombre = it.logo?.nombre ?? null;
        await exec(
          `INSERT INTO ${tabla} (edicion_id, origen_id, ${cols.map(q).join(", ")}${logo}, created_at, updated_at)
           VALUES (:hacia, :origen, ${cols.map((_, i) => `:c${i}`).join(", ")}${logoV}, now(), now())`,
          rep,
          t,
        );
        insertadas.push(it.fila.id);
      }
      return { insertadas, omitidas: plan.omitidas.map((f) => f.id) };
    });
  },

  /* ---------- E3: comparativo de todas las ediciones ---------- */
  async datosComparativo() {
    const N = (v: unknown) => Number(v) || 0;
    const ediciones = (await select(`${EDICION_SELECT} ORDER BY anio ASC, id ASC`)).map(toEdicion).map((e) => ({
      id: e.id,
      nombre: e.nombre,
      anio: e.anio,
      fecha_evento: e.fecha_evento,
      event_id: e.event_id,
      evento_titulo: e.evento_titulo,
      datos_parciales: e.datos_parciales === true,
      nota: e.nota ?? null,
      cotizacion_dolar: e.cotizacion_dolar ?? null,
    }));
    const empresas = await select(
      `SELECT id, edicion_id, origen_id, nombre, estado_confirmacion, area_id, rol_sitio, nivel_sitio FROM ucday_empresas ORDER BY id`,
    );
    const ingresos = await select(
      `SELECT i.edicion_id, i.empresa_id, n.nombre AS nivel, COALESCE(SUM(i.monto), 0) AS ars, COALESCE(SUM(i.monto_usd), 0) AS usd,
          COALESCE(SUM(CASE WHEN i.estado_pago = 'Pago' THEN i.monto ELSE 0 END), 0) AS ars_pago,
          COALESCE(SUM(CASE WHEN i.estado_pago = 'Pago' THEN i.monto_usd ELSE 0 END), 0) AS usd_pago
         FROM ucday_ingresos i LEFT JOIN ucday_niveles_sponsoreo n ON n.id = i.nivel_id
        GROUP BY i.edicion_id, i.empresa_id, n.nombre`,
    );
    const egresos = await select(
      `SELECT edicion_id, COALESCE(SUM(presupuesto), 0) AS presupuesto, COALESCE(SUM(gasto_previsto), 0) AS previsto FROM ucday_egresos GROUP BY edicion_id`,
    );
    const staff = await select(
      `SELECT edicion_id, COUNT(*) AS total, SUM(CASE WHEN es_voluntario THEN 1 ELSE 0 END) AS voluntarios FROM ucday_staff GROUP BY edicion_id`,
    );
    const asistentes = await select(`SELECT edicion_id, COUNT(*) AS total FROM ucday_asistentes GROUP BY edicion_id`);
    const areas = await select(`SELECT edicion_id, COUNT(*) AS areas, COALESCE(SUM(cantidad_espacios), 0) AS capacidad FROM ucday_areas GROUP BY edicion_id`);
    return {
      ediciones,
      empresas: empresas.map((r) => ({
        id: Number(r.id),
        edicion_id: Number(r.edicion_id),
        origen_id: r.origen_id === null ? null : Number(r.origen_id),
        nombre: String(r.nombre ?? ""),
        estado_confirmacion: String(r.estado_confirmacion ?? ""),
        area_id: r.area_id === null ? null : Number(r.area_id),
        rol_sitio: r.rol_sitio ?? null,
        nivel_sitio: r.nivel_sitio ?? null,
      })),
      ingresos: ingresos.map((r) => ({
        edicion_id: Number(r.edicion_id),
        empresa_id: Number(r.empresa_id),
        nivel: r.nivel ?? null,
        ars: N(r.ars),
        usd: N(r.usd),
        ars_pago: N(r.ars_pago),
        usd_pago: N(r.usd_pago),
      })),
      egresos: egresos.map((r) => ({ edicion_id: Number(r.edicion_id), presupuesto: N(r.presupuesto), previsto: N(r.previsto) })),
      staff: staff.map((r) => ({ edicion_id: Number(r.edicion_id), total: N(r.total), voluntarios: N(r.voluntarios) })),
      asistentes: asistentes.map((r) => ({ edicion_id: Number(r.edicion_id), total: N(r.total) })),
      areas: areas.map((r) => ({ edicion_id: Number(r.edicion_id), areas: N(r.areas), capacidad: N(r.capacidad) })),
    };
  },
});

/** E2 (tareas) registra acá cómo copiar sus columnas al crear una edición copiando catálogos. */
export const copiaCatalogosHooks: Array<(desde: number, hacia: number, t: Transaction) => Promise<void>> = [];

const syncMulti = async (e: Entidad, id: number, multi: Record<string, number[]>, t: Transaction) => {
  if (e.key !== "areas" || !multi.equipo) return;
  await exec(`DELETE FROM ucday_area_staff WHERE area_id = :id`, { id }, t);
  for (const staffId of multi.equipo) {
    await exec(`INSERT INTO ucday_area_staff (area_id, staff_id) VALUES (:id, :staffId)`, { id, staffId }, t);
  }
};

/**
 * area_disponibilidad(): cap = cantidad_espacios; ocupan lugar las empresas con área y
 * confirmación 'Aceptado' (sin contar `excluir`, la que se está editando); disp puede ser negativo.
 */
const disponibilidad = async (ed: number, excluir?: number | null) => {
  const rows = await select(
    `SELECT a.id, a.nombre AS text, COALESCE(a.cantidad_espacios, 0) AS cap,
        (SELECT COUNT(*) FROM ucday_empresas e WHERE e.area_id = a.id AND e.estado_confirmacion = 'Aceptado'
           AND e.edicion_id = :ed ${excluir ? "AND e.id <> :excluir" : ""}) AS ocupados
       FROM ucday_areas a WHERE a.edicion_id = :ed ORDER BY a.nombre ASC, a.id ASC`,
    { ed, excluir: excluir ?? 0 },
  );
  return rows.map((r) => {
    const cap = Number(r.cap) || 0;
    const ocupados = Number(r.ocupados) || 0;
    return { id: Number(r.id), text: String(r.text), cap, ocupados, disp: cap - ocupados };
  });
};

const num = async (sql: string, ed: number) => Number((await select(sql, { ed }))[0]?.v ?? 0) || 0;

const dashboardDatos = async (ed: number): Promise<DashboardDatos> => {
  const W = "WHERE edicion_id = :ed";
  const totalEmpresas = await num(`SELECT COUNT(*) AS v FROM ucday_empresas ${W}`, ed);
  const totalAsistentes = await num(`SELECT COUNT(*) AS v FROM ucday_asistentes ${W}`, ed);
  const staff = (
    await select(
      `SELECT COUNT(*) AS total,
          SUM(CASE WHEN necesita_seguro THEN 1 ELSE 0 END) AS seguro,
          SUM(CASE WHEN es_voluntario THEN 1 ELSE 0 END) AS voluntario,
          SUM(CASE WHEN tiene_remera THEN 1 ELSE 0 END) AS remera
        FROM ucday_staff ${W}`,
      { ed },
    )
  )[0];
  const ing = (
    await select(
      `SELECT COUNT(*) AS n, COALESCE(SUM(monto), 0) AS total,
          COALESCE(SUM(CASE WHEN estado_pago = 'Pago' THEN monto ELSE 0 END), 0) AS pagado,
          COALESCE(SUM(monto_usd), 0) AS usd_total,
          COALESCE(SUM(CASE WHEN estado_pago = 'Pago' THEN monto_usd ELSE 0 END), 0) AS usd_pagado
        FROM ucday_ingresos ${W}`,
      { ed },
    )
  )[0];
  const egr = (
    await select(`SELECT COALESCE(SUM(presupuesto), 0) AS presupuesto, COALESCE(SUM(gasto_previsto), 0) AS previsto FROM ucday_egresos ${W}`, {
      ed,
    })
  )[0];
  const porEstado = await select(`SELECT estado_pago AS k, COALESCE(SUM(monto), 0) AS v FROM ucday_ingresos ${W} GROUP BY estado_pago ORDER BY estado_pago`, {
    ed,
  });
  const porConfirmacion = await select(
    `SELECT estado_confirmacion AS k, COUNT(*) AS total, SUM(CASE WHEN area_id IS NOT NULL THEN 1 ELSE 0 END) AS con_stand
       FROM ucday_empresas ${W} GROUP BY estado_confirmacion ORDER BY estado_confirmacion`,
    { ed },
  );
  const porNivel = await select(
    `SELECT COALESCE(n.nombre, 'Sin nivel') AS k, COALESCE(SUM(i.monto), 0) AS v
       FROM ucday_ingresos i LEFT JOIN ucday_niveles_sponsoreo n ON n.id = i.nivel_id
      WHERE i.edicion_id = :ed GROUP BY COALESCE(n.nombre, 'Sin nivel') ORDER BY v DESC`,
    { ed },
  );
  const evolucion = await select(
    `SELECT to_char(e.fecha_inscripcion, 'YYYY-MM-DD') AS d, COALESCE(SUM(i.monto), 0) AS comprometido,
        COALESCE(SUM(CASE WHEN i.estado_pago = 'Pago' THEN i.monto ELSE 0 END), 0) AS cobrado
       FROM ucday_ingresos i JOIN ucday_empresas e ON e.id = i.empresa_id
      WHERE i.edicion_id = :ed AND e.fecha_inscripcion IS NOT NULL
      GROUP BY e.fecha_inscripcion ORDER BY e.fecha_inscripcion ASC`,
    { ed },
  );
  const areas = await select(
    `SELECT a.nombre, s.nombre AS encargado, (SELECT COUNT(*) FROM ucday_area_staff x WHERE x.area_id = a.id) AS equipo
       FROM ucday_areas a LEFT JOIN ucday_staff s ON s.id = a.encargado_id
      WHERE a.edicion_id = :ed ORDER BY a.nombre ASC, a.id ASC`,
    { ed },
  );
  return {
    totalEmpresas,
    totalAsistentes,
    staff: {
      total: Number(staff?.total) || 0,
      seguro: Number(staff?.seguro) || 0,
      voluntario: Number(staff?.voluntario) || 0,
      remera: Number(staff?.remera) || 0,
    },
    ingresos: {
      registros: Number(ing.n) || 0,
      total: Number(ing.total) || 0,
      pagado: Number(ing.pagado) || 0,
      usdTotal: Number(ing.usd_total) || 0,
      usdPagado: Number(ing.usd_pagado) || 0,
    },
    egresos: { presupuesto: Number(egr.presupuesto) || 0, previsto: Number(egr.previsto) || 0 },
    porEstado: porEstado.map((r) => ({ k: r.k === null ? "" : String(r.k), v: Number(r.v) || 0 })),
    porConfirmacion: porConfirmacion.map((r) => ({ k: r.k === null ? "" : String(r.k), total: Number(r.total) || 0, conStand: Number(r.con_stand) || 0 })),
    porNivel: porNivel.map((r) => ({ k: String(r.k), v: Number(r.v) || 0 })),
    evolucion: evolucion.map((r) => ({ d: String(r.d), comprometido: Number(r.comprometido) || 0, cobrado: Number(r.cobrado) || 0 })),
    disponibilidad: await disponibilidad(ed),
    areas: areas.map((r) => ({ nombre: String(r.nombre), encargado: r.encargado ?? null, equipo: Number(r.equipo) || 0 })),
  };
};

/** Eventos (los de la app/gestión) para vincular una edición. Búsqueda opcional por título; hasta 50. */
export const listarEventosParaVincular = async (rawQ: unknown) => {
  const q = typeof rawQ === "string" ? rawQ.trim().slice(0, 100) : "";
  const rows = await select(
    `SELECT id, title, to_char("startDate", 'YYYY-MM-DD') AS fecha
       FROM "Events"
      WHERE "deletedAt" IS NULL ${q ? `AND title ILIKE :q` : ""}
      ORDER BY "startDate" DESC NULLS LAST, title ASC
      LIMIT 50`,
    q ? { q: likePattern(q) } : {},
  );
  return rows.map((r: any) => ({ id: r.id, titulo: r.title ?? "(sin título)", fecha: r.fecha ?? null }));
};
