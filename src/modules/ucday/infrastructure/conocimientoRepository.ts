import { QueryTypes } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import type { IAsistenteRepository } from "../core/asistenteService.js";
import type { IConocimientoRepository } from "../core/conocimientoService.js";
import { FILAS_MAX } from "../core/domain/asistente.js";

/** Base de conocimiento y lecturas del asistente IA (solo SELECT, salvo el registro de consultas). */
const select = <T = any>(sql: string, replacements: Record<string, unknown> = {}) =>
  sequelize.query(sql, { replacements, type: QueryTypes.SELECT }) as Promise<T[]>;

const rowCount = (result: unknown): number => {
  const meta = (result as [unknown, unknown])?.[1];
  return Number(typeof meta === "number" ? meta : (meta as { rowCount?: number })?.rowCount) || 0;
};

const edicionExiste = async (edicionId: number) =>
  (await select(`SELECT 1 FROM ucday_ediciones WHERE id = :edicionId`, { edicionId })).length > 0;

const getTexto = async (edicionId: number) =>
  (await select<{ texto: string }>(`SELECT texto FROM ucday_kb_textos WHERE edicion_id = :edicionId`, { edicionId }))[0]?.texto ?? "";

const textosArchivos = async (edicionId: number) =>
  select<{ nombre: string; texto: string }>(
    `SELECT nombre, COALESCE(texto, '') AS texto FROM ucday_kb_archivos WHERE edicion_id = :edicionId ORDER BY created_at, id`,
    { edicionId },
  );

export const ConocimientoRepository = (): IConocimientoRepository => ({
  edicionExiste,
  getTexto,
  async setTexto(edicionId, texto) {
    await sequelize.transaction(async (t) => {
      const [, meta] = (await sequelize.query(`UPDATE ucday_kb_textos SET texto = :texto, updated_at = now() WHERE edicion_id = :edicionId`, {
        replacements: { edicionId, texto },
        transaction: t,
      })) as unknown as [unknown, unknown];
      if (rowCount([null, meta]) === 0) {
        await sequelize.query(
          `INSERT INTO ucday_kb_textos (edicion_id, texto, created_at, updated_at)
           SELECT :edicionId, :texto, now(), now() WHERE NOT EXISTS (SELECT 1 FROM ucday_kb_textos WHERE edicion_id = :edicionId)`,
          { replacements: { edicionId, texto }, transaction: t },
        );
      }
    });
  },
  async listArchivos(edicionId) {
    return (
      await select(
        `SELECT id, nombre, chars, created_at AS "createdAt" FROM ucday_kb_archivos WHERE edicion_id = :edicionId ORDER BY created_at DESC, id DESC`,
        { edicionId },
      )
    ).map((r: any) => ({ ...r, id: Number(r.id), chars: Number(r.chars) || 0 }));
  },
  textosArchivos,
  async addArchivo(edicionId, nombre, texto, chars) {
    const [rows] = (await sequelize.query(
      `INSERT INTO ucday_kb_archivos (edicion_id, nombre, texto, chars, created_at, updated_at)
       VALUES (:edicionId, :nombre, :texto, :chars, now(), now()) RETURNING id`,
      { replacements: { edicionId, nombre, texto, chars } },
    )) as unknown as [any[]];
    return Number(rows[0].id);
  },
  async deleteArchivo(edicionId, id) {
    return rowCount(await sequelize.query(`DELETE FROM ucday_kb_archivos WHERE id = :id AND edicion_id = :edicionId`, { replacements: { id, edicionId } })) > 0;
  },
});

const num = (v: unknown) => Number(v) || 0;
const ymd = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v).slice(0, 10));

export const AsistenteRepository = (): IAsistenteRepository => ({
  edicionExiste,
  kbTexto: getTexto,
  kbArchivos: textosArchivos,

  async datos(ed) {
    const p = { ed, lim: FILAS_MAX };
    const [edicion] = await select(`SELECT nombre, to_char(fecha_evento, 'YYYY-MM-DD') AS fecha FROM ucday_ediciones WHERE id = :ed`, p);
    const cot = await select<{ valor: string }>(`SELECT valor FROM ucday_config WHERE clave = 'cotizacion_dolar'`);
    // Las agregaciones usan todas las filas; el detalle se recorta a FILAS_MAX al armar el contexto.
    const empresas = await select(
      `SELECT e.nombre, e.responsable, e.telefono, a.nombre AS area, e.a_que_se_dedican AS rubro,
              e.quiere_ser_sponsor, e.mensaje_bienvenida, e.estado_confirmacion, e.es_empresa_amiga,
              to_char(e.fecha_inscripcion, 'YYYY-MM-DD') AS fecha_inscripcion, e.notas
         FROM ucday_empresas e LEFT JOIN ucday_areas a ON a.id = e.area_id
        WHERE e.edicion_id = :ed ORDER BY e.nombre, e.id`,
      p,
    );
    const ingresos = await select(
      `SELECT em.nombre AS empresa, n.nombre AS nivel, i.monto, i.monto_usd, i.estado_pago, i.envio_factura, i.eleccion_lugar, i.notas
         FROM ucday_ingresos i LEFT JOIN ucday_empresas em ON em.id = i.empresa_id
         LEFT JOIN ucday_niveles_sponsoreo n ON n.id = i.nivel_id
        WHERE i.edicion_id = :ed ORDER BY i.id DESC`,
      p,
    );
    const egresos = await select(
      `SELECT eg.detalle, eg.presupuesto, eg.gasto_previsto, eg.estado, eg.recibo_factura, s.nombre AS encargado, eg.notas
         FROM ucday_egresos eg LEFT JOIN ucday_staff s ON s.id = eg.encargado_id
        WHERE eg.edicion_id = :ed ORDER BY eg.id DESC`,
      p,
    );
    const niveles = await select(`SELECT nombre, precio, descripcion FROM ucday_niveles_sponsoreo WHERE edicion_id = :ed ORDER BY precio DESC, id`, p);
    const tiposStand = await select(`SELECT nombre, descripcion FROM ucday_tipos_stand WHERE edicion_id = :ed ORDER BY nombre, id`, p);
    const staff = await select(`SELECT nombre, contacto, notas FROM ucday_staff WHERE edicion_id = :ed ORDER BY nombre, id`, p);
    const areas = await select(
      `SELECT a.id, a.nombre, a.cantidad_espacios, s.nombre AS encargado, a.notas
         FROM ucday_areas a LEFT JOIN ucday_staff s ON s.id = a.encargado_id
        WHERE a.edicion_id = :ed ORDER BY a.nombre, a.id`,
      p,
    );
    const equipo = await select<{ area_id: number; nombre: string }>(
      `SELECT x.area_id, st.nombre FROM ucday_area_staff x JOIN ucday_staff st ON st.id = x.staff_id
         JOIN ucday_areas a ON a.id = x.area_id WHERE a.edicion_id = :ed ORDER BY st.nombre`,
      p,
    );
    const asistentes = await select(
      `SELECT nombre_apellido AS nombre, telefono, mail FROM ucday_asistentes WHERE edicion_id = :ed ORDER BY nombre_apellido, id LIMIT :lim`,
      p,
    );
    const [tot] = await select<{ n: number }>(`SELECT COUNT(*) AS n FROM ucday_asistentes WHERE edicion_id = :ed`, p);
    const tareas = await select(
      `SELECT t.titulo, c.nombre AS columna, t.prioridad, s.nombre AS responsable, to_char(t.fecha_estimada, 'YYYY-MM-DD') AS fecha
         FROM ucday_tareas t JOIN ucday_tareas_columnas c ON c.id = t.columna_id
         LEFT JOIN ucday_staff s ON s.id = t.responsable_id
        WHERE t.edicion_id = :ed ORDER BY c.orden, c.id, t.orden, t.id LIMIT :lim`,
      p,
    );

    return {
      edicion: { nombre: edicion?.nombre ?? "", fecha: edicion?.fecha ?? null },
      cotizacionDolar: num(cot[0]?.valor),
      empresas: empresas.map((e: any) => ({
        nombre: e.nombre,
        responsable: e.responsable,
        telefono: e.telefono,
        area: e.area,
        rubro: e.rubro,
        quiereSerSponsor: e.quiere_ser_sponsor === true,
        mensajeBienvenida: e.mensaje_bienvenida === true,
        estadoConfirmacion: e.estado_confirmacion,
        esEmpresaAmiga: e.es_empresa_amiga === true,
        fechaInscripcion: ymd(e.fecha_inscripcion),
        notas: e.notas,
      })),
      ingresos: ingresos.map((i: any) => ({
        empresa: i.empresa,
        nivel: i.nivel,
        monto: num(i.monto),
        montoUsd: num(i.monto_usd),
        estadoPago: i.estado_pago,
        envioFactura: i.envio_factura === true,
        eleccionLugar: i.eleccion_lugar,
        notas: i.notas,
      })),
      egresos: egresos.map((e: any) => ({
        detalle: e.detalle,
        presupuesto: num(e.presupuesto),
        gastoPrevisto: num(e.gasto_previsto),
        estado: e.estado,
        reciboFactura: e.recibo_factura === true,
        encargado: e.encargado,
        notas: e.notas,
      })),
      niveles: niveles.map((n: any) => ({ nombre: n.nombre, precio: num(n.precio), descripcion: n.descripcion })),
      tiposStand: tiposStand.map((t: any) => ({ nombre: t.nombre, descripcion: t.descripcion })),
      staff: staff.map((s: any) => ({ nombre: s.nombre, contacto: s.contacto, notas: s.notas })),
      areas: areas.map((a: any) => ({
        nombre: a.nombre,
        espacios: num(a.cantidad_espacios),
        encargado: a.encargado,
        equipo: equipo.filter((x) => Number(x.area_id) === Number(a.id)).map((x) => x.nombre),
        notas: a.notas,
      })),
      asistentes: asistentes.map((a: any) => ({ nombre: a.nombre, telefono: a.telefono, mail: a.mail })),
      totalAsistentes: num(tot?.n),
      tareas: tareas.map((t: any) => ({
        titulo: t.titulo,
        columna: t.columna,
        prioridad: t.prioridad,
        responsable: t.responsable,
        fechaEstimada: ymd(t.fecha),
      })),
    };
  },

  async gastoDelMes(desde) {
    return num((await select(`SELECT COALESCE(SUM(costo_usd), 0) AS s FROM ucday_asistente_consultas WHERE created_at >= :desde`, { desde }))[0]?.s);
  },

  async consultasDesde(adminId, desde) {
    return num(
      (
        await select(
          `SELECT COUNT(*) AS n FROM ucday_asistente_consultas WHERE created_at >= :desde AND ${adminId === null ? "admin_id IS NULL" : "admin_id = :adminId"}`,
          { desde, adminId },
        )
      )[0]?.n,
    );
  },

  async reservar(r) {
    return sequelize.transaction(async (t) => {
      // Un solo lock para todas las reservas del asistente (aunque haya varios procesos).
      await sequelize.query(`SELECT pg_advisory_xact_lock(7311001)`, { transaction: t });
      const [g] = (await sequelize.query(
        `SELECT COALESCE(SUM(costo_usd), 0) AS s FROM ucday_asistente_consultas WHERE created_at >= :desde`,
        { replacements: { desde: r.desde }, transaction: t, type: QueryTypes.SELECT },
      )) as any[];
      if (num(g?.s) + r.costoUsd > r.topeUsd) return null;
      const [rows] = (await sequelize.query(
        `INSERT INTO ucday_asistente_consultas (edicion_id, admin_id, modelo, tokens_entrada, tokens_salida, costo_usd, ok, created_at)
         VALUES (:edicionId, :adminId, :modelo, 0, 0, :costoUsd, false, now()) RETURNING id`,
        { replacements: { edicionId: r.edicionId, adminId: r.adminId, modelo: r.modelo, costoUsd: r.costoUsd }, transaction: t },
      )) as unknown as [any[]];
      return Number(rows[0].id);
    });
  },

  async cerrar(id, r) {
    await sequelize.query(
      `UPDATE ucday_asistente_consultas SET modelo = :modelo, tokens_entrada = :tokensEntrada, tokens_salida = :tokensSalida,
         costo_usd = :costoUsd, ok = :ok WHERE id = :id`,
      { replacements: { ...r, id } },
    );
  },
});
