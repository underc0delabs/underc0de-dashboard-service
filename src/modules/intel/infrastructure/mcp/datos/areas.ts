import { IntelError } from "../../../core/errores.js";
import { P, buscarEnFilas, esquema, num, paginar, qSeguro } from "./sanitizar.js";
import type { DatosDeps, HerramientaDatos } from "./tipos.js";

/**
 * Herramientas de Gestión, Eventos y Underc0de Day. Usan los mismos servicios que las rutas del
 * panel (mismos filtros); las listas son chicas, se pagina en memoria.
 */

const GESTION_ENTIDADES = [
  "staff",
  "areas",
  "empresas",
  "pasantes",
  "pasantias",
  "publicaciones",
  "institutos",
  "tipos_donacion",
  "proveedores",
  "speakers",
  "merchandising",
] as const;
type GestionEntidad = (typeof GESTION_ENTIDADES)[number];

/** Permiso del panel de cada entidad de Gestión (gestion-staff, gestion-tipos-donacion…). */
const permisoGestion = (e: string): string => `gestion-${e.replace(/_/g, "-")}`;
const PERMISOS_GESTION = GESTION_ENTIDADES.map(permisoGestion);

/** Campos de un evento que son datos internos de Gestión (permiso eventos-gestion). */
const EVENTO_INTERNO = ["staff", "speakers", "merchandising", "internalNotes", "notes"];
const eventoPara = (e: any, interno: boolean) => {
  if (!e || typeof e !== "object") return e;
  const { permisos: _p, ...resto } = e;
  if (interno) return resto;
  for (const k of EVENTO_INTERNO) delete (resto as any)[k];
  return resto;
};

const UCDAY_ENTIDADES = ["empresas", "ingresos", "egresos", "staff", "asistentes", "areas", "niveles_sponsoreo", "tipos_stand", "tareas"] as const;

const MES = "^\\d{4}-(0[1-9]|1[0-2])$";

const listarGestion = (d: DatosDeps, e: GestionEntidad, query: Record<string, unknown>): Promise<any[]> => {
  switch (e) {
    case "staff":
      return d.gestion.staff(query);
    case "areas":
      return d.gestion.areas(query);
    case "empresas":
      return d.gestion.empresas(query);
    case "pasantes":
      return d.gestion.pasantes(query);
    case "pasantias":
      return d.gestion.pasantias(query);
    case "publicaciones":
      return d.gestion.publicaciones(query);
    case "tipos_donacion":
      return d.gestion.catalogo("tiposDonacion", query);
    default:
      return d.gestion.catalogo(e, query);
  }
};

/** Edición pedida o la más reciente (la lista viene ordenada por año desc). */
const edicionDe = async (d: DatosDeps, id: unknown) => {
  const eds = await d.ucday.ediciones();
  if (!eds.length) throw new IntelError("No hay ediciones de Underc0de Day cargadas.");
  if (id === undefined || id === null) return eds[0];
  const ed = eds.find((e) => Number(e.id) === Number(id));
  if (!ed) throw new IntelError("No existe esa edición de Underc0de Day.");
  return ed;
};

export const herramientasAreas = (d: DatosDeps): Record<string, HerramientaDatos> => ({
  /* ---------------- Gestión ---------------- */
  gestion_dashboard: {
    permisos: ["gestion-dashboard"],
    descripcion:
      "Dashboard de Gestión (inicio del panel de Gestión): eventos del mes y próximos por tipo, eventos por mes (6 meses), staff por área y demás indicadores.",
    esquema: esquema({}),
    fn: async () => d.gestion.dashboard(),
  },

  gestion_listar: {
    permisos: PERMISOS_GESTION,
    descripcion:
      "Lista una entidad de Gestión con búsqueda y paginado. Entidades: staff (miembros, estado, áreas), areas (encargado), empresas (contacto, donación, acuerdo), pasantes (instituto, práctica), pasantias (pasante, empresa, fechas, estado), publicaciones (medios, estado, fecha), institutos, tipos_donacion, proveedores, speakers (temas, modalidad) y merchandising (stock, responsable). Teléfonos, emails y nacimiento enmascarados sin pii; archivos solo como true/false.",
    esquema: esquema(
      {
        entidad: { type: "string", enum: GESTION_ENTIDADES, description: "Qué listar." },
        q: P.q,
        id: { ...P.id, description: "Solo la fila con ese id." },
        limite: P.limite,
        offset: P.offset,
      },
      ["entidad"],
    ),
    fn: async (a, ctx) => {
      const permiso = permisoGestion(a.entidad);
      if (!ctx.alcances.has(permiso)) throw new IntelError(`Este token no tiene el alcance ${permiso}.`);
      const q = qSeguro(a.q, ctx.pii);
      // La búsqueda se hace acá y no en el servicio: sin pii no se busca en teléfonos ni emails.
      let filas = await listarGestion(d, a.entidad as GestionEntidad, {});
      if (a.id) filas = filas.filter((f) => Number(f?.id) === Number(a.id));
      if (q) filas = buscarEnFilas(filas, q, ctx.pii);
      return { entidad: a.entidad, ...paginar(filas, a) };
    },
  },

  /* ---------------- Eventos ---------------- */
  eventos_listar: {
    permisos: ["eventos", "eventos-gestion"],
    descripcion:
      "Todos los eventos (los de la app y los de Gestión): título, tipo, fechas, horario, lugar, modalidad, si se ve en la app, origen, staff, speakers y merchandising asignados. Filtros: texto, tipo, modalidad, visible en la app, próximos/pasados, origen y rango de fechas.",
    esquema: esquema({
      q: P.q,
      tipo: { type: "string", pattern: "^[A-Za-z_ -]{1,40}$", description: "Tipo de evento (eventType)." },
      modalidad: { type: "string", pattern: "^[A-Za-z_ -]{1,40}$", description: "Modalidad." },
      visible_en_app: { type: "boolean" },
      cuando: { type: "string", enum: ["proximos", "pasados"] },
      origen: { type: "string", enum: ["app", "gestion"] },
      desde: P.desde,
      hasta: P.hasta,
      limite: P.limite,
      offset: P.offset,
    }),
    fn: async (a, ctx) => {
      const query: Record<string, unknown> = {};
      const q = qSeguro(a.q, ctx.pii);
      if (q) query.q = q;
      if (a.tipo) query.eventType = a.tipo;
      if (a.modalidad) query.modality = a.modalidad;
      if (typeof a.visible_en_app === "boolean") query.visibleInApp = a.visible_en_app ? "1" : "0";
      if (a.cuando) query.when = a.cuando === "proximos" ? "upcoming" : "past";
      let filas = await d.eventos.listar(query);
      const interno = ctx.alcances.has("eventos-gestion");
      // Sin eventos-gestion: solo los eventos publicados en la app y sin sus datos internos.
      if (!interno) filas = filas.filter((e) => e?.visibleInApp === true);
      if (a.origen) filas = filas.filter((e) => e?.origen === a.origen);
      if (a.desde) filas = filas.filter((e) => String(e?.endDate ?? e?.startDate ?? "") >= a.desde);
      if (a.hasta) filas = filas.filter((e) => String(e?.startDate ?? "") !== "" && String(e.startDate) <= a.hasta);
      return paginar(
        filas.map((e) => eventoPara(e, interno)),
        a,
      );
    },
  },

  eventos_detalle: {
    permisos: ["eventos", "eventos-gestion"],
    descripcion:
      "Un evento con su detalle. Con el permiso eventos-gestion incluye notas, notas internas, staff, speakers y merchandising; con solo eventos, únicamente los publicados en la app.",
    esquema: esquema({ id: P.uuid }, ["id"]),
    fn: async (a, ctx) => {
      const e = await d.eventos.detalle(a.id);
      const interno = ctx.alcances.has("eventos-gestion");
      if (!e || (!interno && e.visibleInApp !== true)) throw new IntelError("No existe ese evento.");
      return { evento: eventoPara(e, interno) };
    },
  },

  eventos_calendario: {
    permisos: ["gestion-calendario"],
    descripcion: "Calendario de un mes (YYYY-MM, por defecto el actual): eventos, publicaciones programadas y cumpleaños del staff de Gestión (la fecha de nacimiento y la edad solo con pii).",
    esquema: esquema({ mes: { type: "string", pattern: MES, description: "Mes YYYY-MM." } }),
    fn: async (a) => d.eventos.calendario(a.mes),
  },

  /* ---------------- Underc0de Day ---------------- */
  ucday_ediciones: {
    permisos: ["ucday"],
    descripcion: "Ediciones de Underc0de Day (de la más nueva a la más vieja): nombre, año, fecha del evento, evento vinculado, si tiene datos parciales (históricas) y cotización del dólar usada.",
    esquema: esquema({}),
    fn: async () => {
      const eds = await d.ucday.ediciones();
      return { total: eds.length, ediciones: eds };
    },
  },

  ucday_listar: {
    permisos: ["ucday"],
    descripcion:
      "Lista una entidad de una edición de Underc0de Day (por defecto la más reciente): empresas (estado de confirmación, stand, área, sponsor, pago), ingresos (empresa, nivel, monto ARS/USD, estado de pago), egresos (presupuesto, previsto, estado), staff, asistentes, areas (espacios, encargado, equipo), niveles_sponsoreo, tipos_stand y tareas (tablero: columna, responsable, prioridad, fecha). Teléfonos, mails y contactos enmascarados sin pii.",
    esquema: esquema(
      {
        entidad: { type: "string", enum: UCDAY_ENTIDADES, description: "Qué listar." },
        edicion_id: { ...P.id, description: "Id de la edición (ver ucday_ediciones). Por defecto, la más reciente." },
        q: P.q,
        limite: P.limite,
        offset: P.offset,
      },
      ["entidad"],
    ),
    fn: async (a, ctx) => {
      const ed = await edicionDe(d, a.edicion_id);
      const q = qSeguro(a.q, ctx.pii);
      let filas: any[];
      if (a.entidad === "tareas") {
        filas = await d.ucday.tareas(Number(ed.id));
        if (q) {
          const t = q.toLowerCase();
          filas = filas.filter((f) => `${f?.titulo ?? ""} ${f?.descripcion ?? ""}`.toLowerCase().includes(t));
        }
      } else {
        // Búsqueda acá (no en el repositorio): sin pii no se busca en teléfonos, mails ni contactos.
        filas = await d.ucday.listar(a.entidad, Number(ed.id), null);
        if (q) filas = buscarEnFilas(filas, q, ctx.pii);
      }
      return { edicion: { id: ed.id, nombre: ed.nombre, anio: ed.anio }, entidad: a.entidad, ...paginar(filas, a) };
    },
  },

  ucday_dashboard: {
    permisos: ["ucday"],
    descripcion:
      "Dashboard de una edición de Underc0de Day (por defecto la más reciente): empresas, asistentes, staff, ingresos comprometidos/cobrados en ARS y USD, egresos, empresas por estado y confirmación, sponsors por nivel, evolución diaria, disponibilidad de áreas y equipos.",
    esquema: esquema({ edicion_id: { ...P.id, description: "Id de la edición. Por defecto, la más reciente." } }),
    fn: async (a) => {
      const ed = await edicionDe(d, a.edicion_id);
      return { edicion: { id: ed.id, nombre: ed.nombre, anio: ed.anio }, dashboard: await d.ucday.dashboard(Number(ed.id)) };
    },
  },

  ucday_comparativo: {
    permisos: ["ucday"],
    descripcion:
      "Comparativo de Underc0de Day entre años/ediciones: empresas, sponsors, ingresos y egresos (ARS y USD con la cotización de cada edición), staff y asistentes, con la variación entre ediciones. Las ediciones históricas pueden tener datos parciales.",
    esquema: esquema({}),
    fn: async () => d.ucday.comparativo(),
  },
});

/** Resumen general: una llamada con lo principal de cada área a la que el token tiene acceso. */
export const herramientaResumen = (d: DatosDeps, base: () => Promise<Record<string, unknown>>): HerramientaDatos => ({
  // Se lista con cualquier sección de datos; cada parte se arma solo si el token tiene su permiso.
  permisos: "datos",
  descripcion:
    "Panorama general en una sola llamada, con lo principal de cada área a la que el token tiene acceso (app, gestión, eventos, Underc0de Day, Intelligence). Ideal para empezar; después usá las herramientas de cada área para el detalle.",
  esquema: esquema({}),
  fn: async (_a, ctx) => {
    const secciones: Record<string, unknown> = { alcances: [...ctx.alcances] };
    const intento = async (nombre: string, f: () => Promise<unknown>) => {
      try {
        secciones[nombre] = await f();
      } catch (e) {
        secciones[nombre] = { error: e instanceof IntelError ? e.message : "No disponible." };
      }
    };
    const tareas: Promise<void>[] = [];
    if (ctx.alcances.has("intel")) tareas.push(intento("intel", base));
    if (ctx.alcances.has("dashboard")) {
      tareas.push(
        intento("app", async () => {
          const s = await d.app.dashboardStats();
          // Los conteos del feed, solo con el permiso feed.
          const [feed] = ctx.alcances.has("feed")
            ? await d.filas(
                `SELECT (SELECT COUNT(*) FROM "FeedPosts" WHERE "createdAt" > now() - interval '7 days') AS posts_7d,
                        (SELECT COUNT(*) FROM "FeedReports" WHERE status = 'open') AS denuncias_abiertas`,
              )
            : [null];
          return {
            usuarios: s?.users ? { total: s.users.total, activos: s.users.active, nuevosEsteMes: s.users.newThisMonth, nuevos30d: s.users.new30d } : null,
            pro: s?.pro ? { total: s.pro.total, conversion: s.pro.conversionRate } : null,
            pagan: s?.mpPaying ? { miembros: s.mpPaying.members, mrrTotal: s.mpPaying.mrrTotal, empresasAmigas: s.mpPaying.companies } : null,
            ingresos: s?.revenue ? { esteMes: s.revenue.thisMonth, mesAnterior: s.revenue.lastMonth, moneda: s.revenue.currency } : null,
            churnPromedio3m: s?.subscriptions?.churnAvg3m ?? null,
            ...(feed ? { feed: { posts7d: num(feed.posts_7d), denunciasAbiertas: num(feed.denuncias_abiertas) } } : {}),
            sorteos: s?.raffles ? { porEstado: s.raffles.byStatus, abiertos: (s.raffles.open ?? []).length } : null,
            comercios: s?.merchants ? { total: s.merchants.total, activos: s.merchants.active } : null,
          };
        }),
      );
    }
    const gestion: Array<[string, string, () => Promise<any[]>, string | null]> = [
      ["staff", "gestion-staff", () => d.gestion.staff({}), "estado"],
      ["empresas", "gestion-empresas", () => d.gestion.empresas({}), null],
      ["pasantias", "gestion-pasantias", () => d.gestion.pasantias({}), "estado"],
      ["publicaciones", "gestion-publicaciones", () => d.gestion.publicaciones({}), "estado"],
    ];
    const gestionPermitida = gestion.filter(([, k]) => ctx.alcances.has(k));
    if (gestionPermitida.length) {
      tareas.push(
        intento("gestion", async () => {
          const out: Record<string, unknown> = {};
          for (const [nombre, , f, campo] of gestionPermitida) {
            const filas = await f();
            if (!campo) {
              out[nombre] = filas.length;
              continue;
            }
            const m: Record<string, number> = {};
            for (const x of filas) m[String(x?.[campo] ?? "—")] = (m[String(x?.[campo] ?? "—")] ?? 0) + 1;
            out[nombre] = { total: filas.length, porEstado: m };
          }
          return out;
        }),
      );
    }
    if (ctx.alcances.has("eventos") || ctx.alcances.has("eventos-gestion")) {
      tareas.push(
        intento("eventos", async () => {
          let prox = await d.eventos.listar({ when: "upcoming" });
          if (!ctx.alcances.has("eventos-gestion")) prox = prox.filter((e) => e?.visibleInApp === true);
          return {
            proximos: prox.length,
            siguientes: prox.slice(0, 5).map((e) => ({ id: e.id, titulo: e.title, tipo: e.eventType, fecha: e.startDate, lugar: e.place, origen: e.origen })),
          };
        }),
      );
    }
    if (ctx.alcances.has("ucday")) {
      tareas.push(
        intento("ucday", async () => {
          const eds = await d.ucday.ediciones();
          if (!eds.length) return { ediciones: 0 };
          const ult = eds[0];
          const dash: any = await d.ucday.dashboard(Number(ult.id));
          return { ediciones: eds.length, ultima: { id: ult.id, nombre: ult.nombre, anio: ult.anio, resumen: dash?.resumen ?? null } };
        }),
      );
    }
    await Promise.all(tareas);
    return secciones;
  },
});
