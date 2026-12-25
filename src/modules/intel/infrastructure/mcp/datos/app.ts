import { IntelError } from "../../../core/errores.js";
import { P, diaSiguiente, esquema, like, limiteDe, num, offsetDe, qSeguro } from "./sanitizar.js";
import { SOLO_ADMIN } from "../permisos.js";
import type { DatosDeps, HerramientaDatos } from "./tipos.js";

/**
 * Herramientas de la app y la comunidad. Todas de solo lectura, con las columnas elegidas una por
 * una (nunca SELECT *). Los datos personales los enmascara sanitizar() si la cuenta dueña del token
 * no los ve en la página del panel correspondiente (piiCon).
 */

const TZ = "America/Argentina/Buenos_Aires";

/** Condiciones de fecha sobre una columna timestamp ("desde"/"hasta" inclusive, hora argentina). */
const rangoSql = (col: string, a: Record<string, any>, rep: Record<string, unknown>): string => {
  const partes: string[] = [];
  if (a.desde) {
    partes.push(`${col} >= CAST(:desde AS date)::timestamp AT TIME ZONE '${TZ}'`);
    rep.desde = a.desde;
  }
  if (a.hasta) {
    partes.push(`${col} < CAST(:hasta_sig AS date)::timestamp AT TIME ZONE '${TZ}'`);
    rep.hasta_sig = diaSiguiente(a.hasta);
  }
  return partes.length ? ` AND ${partes.join(" AND ")}` : "";
};

const pagina = (total: unknown, a: Record<string, any>, filas: unknown[]) => ({ total: num(total), limite: limiteDe(a), offset: offsetDe(a), filas });

export const herramientasApp = (d: DatosDeps): Record<string, HerramientaDatos> => {
  const filas = d.filas;
  const uno = async (sql: string, rep: Record<string, unknown> = {}) => (await filas(sql, rep))[0] ?? {};

  return {
    /* ---------------- Usuarios ---------------- */
    app_usuarios_buscar: {
      permisos: ["usuarios"],
      descripcion:
        "Busca usuarios de la app por usuario, nombre o apellido (y por email o teléfono si tu cuenta ve esos datos en el panel). Filtros: PRO, país, activo y rango de fecha de alta. Devuelve id, usuario, nombre, país, PRO y alta; email y teléfono como en la página Usuarios del panel.",
      esquema: esquema({
        q: P.q,
        pro: { type: "boolean", description: "Solo PRO (true) o solo no PRO (false)." },
        activo: { type: "boolean", description: "Cuenta activa (true) o dada de baja (false)." },
        pais: { type: "string", maxLength: 60, description: "País exacto (como lo cargó el usuario)." },
        desde: { ...P.desde, description: "Alta desde (YYYY-MM-DD)." },
        hasta: { ...P.hasta, description: "Alta hasta (YYYY-MM-DD)." },
        orden: { type: "string", enum: ["recientes", "antiguos", "usuario"], description: "Orden (por defecto recientes)." },
        limite: P.limite,
        offset: P.offset,
      }),
      fn: async (a, ctx) => {
        const rep: Record<string, unknown> = { limite: limiteDe(a), offset: offsetDe(a) };
        let w = "WHERE 1=1";
        const q = qSeguro(a.q, ctx.pii);
        if (q) {
          rep.q = like(q);
          w += ` AND (u.username ILIKE :q OR u.name ILIKE :q OR u.lastname ILIKE :q OR (COALESCE(u.name,'') || ' ' || COALESCE(u.lastname,'')) ILIKE :q${ctx.pii ? " OR u.email ILIKE :q OR u.phone ILIKE :q" : ""})`;
        }
        if (typeof a.pro === "boolean") w += a.pro ? " AND u.is_pro = true" : " AND COALESCE(u.is_pro, false) = false";
        if (typeof a.activo === "boolean") w += a.activo ? " AND u.status = true" : " AND COALESCE(u.status, false) = false";
        if (a.pais) {
          rep.pais = a.pais;
          w += " AND u.country = :pais";
        }
        w += rangoSql(`u."createdAt"`, a, rep);
        const orden = a.orden === "antiguos" ? `u."createdAt" ASC, u.id ASC` : a.orden === "usuario" ? "lower(u.username) ASC, u.id ASC" : `u."createdAt" DESC, u.id DESC`;
        const total = (await uno(`SELECT COUNT(*) AS n FROM "Users" u ${w}`, rep)).n;
        const rows = await filas(
          `SELECT u.id, u.username AS usuario, u.name AS nombre, u.lastname AS apellido, u.email, u.phone AS telefono,
                  u.country AS pais, u.province AS provincia, COALESCE(u.is_pro, false) AS pro, u.status AS activo, u."createdAt" AS alta
             FROM "Users" u ${w} ORDER BY ${orden} LIMIT :limite OFFSET :offset`,
          rep,
        );
        return pagina(total, a, rows);
      },
    },

    app_usuario_perfil: {
      permisos: ["usuarios"],
      descripcion:
        "Perfil completo de un usuario de la app (por id o usuario): datos públicos, perfil profesional, estado PRO y suscripciones (proveedor, estado, fechas), actividad (feed, amigos, seguidores, referidos, insignias, sorteos), vínculo con el foro. Con email, teléfono, nacimiento y pagos, como en la página Usuarios del panel.",
      esquema: esquema({ id: P.id, usuario: { type: "string", maxLength: 60, description: "Nombre de usuario exacto." } }),
      fn: async (a, ctx) => {
        if (!a.id && !a.usuario) throw new IntelError("Indicá id o usuario.");
        const u = (
          await filas(
            `SELECT id, username AS usuario, name AS nombre, lastname AS apellido, email, phone AS telefono,
                    to_char(birthday AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS fecha_nacimiento,
                    country AS pais, province AS provincia, status AS activo, COALESCE(is_pro, false) AS pro, avatar,
                    headline AS titular, bio, skills AS habilidades, certifications AS certificaciones,
                    "githubUrl" AS github, "linkedinUrl" AS linkedin, "websiteUrl" AS web, "createdAt" AS alta, "updatedAt" AS actualizado
               FROM "Users" WHERE ${a.id ? "id = :id" : "lower(username) = lower(:usuario)"} LIMIT 1`,
            { id: a.id ?? null, usuario: a.usuario ?? null },
          )
        )[0];
        if (!u) throw new IntelError("No existe ese usuario.");
        const id = Number(u.id);
        const [suscripciones, conteos, insignias, foro, pagos] = await Promise.all([
          filas(
            `SELECT COALESCE(provider::text, 'mercadopago') AS proveedor, status::text AS estado, "planKind" AS tipo_plan,
                    "startedAt" AS inicio, "nextPaymentDate" AS proximo_pago, "expirationDate" AS vence, "createdAt" AS creada
               FROM "SubscriptionPlans" WHERE "userId" = :id ORDER BY "createdAt" DESC LIMIT 20`,
            { id },
          ),
          uno(
            `SELECT
               (SELECT COUNT(*) FROM "FeedPosts" WHERE "authorUserId" = :id) AS posts_feed,
               (SELECT COUNT(*) FROM "FeedComments" WHERE "authorUserId" = :id) AS comentarios_feed,
               (SELECT COUNT(*) FROM "UserConnections" WHERE status = 'accepted' AND ("requesterId" = :id OR "addresseeId" = :id)) AS amigos,
               (SELECT COUNT(*) FROM "UserFollows" WHERE "followingId" = :id) AS seguidores,
               (SELECT COUNT(*) FROM "UserFollows" WHERE "followerId" = :id) AS siguiendo,
               (SELECT COUNT(*) FROM "UserReferrals" WHERE "inviterId" = :id) AS referidos,
               (SELECT COUNT(*) FROM "RaffleParticipants" WHERE "userId" = :id) AS sorteos_participados,
               (SELECT COUNT(*) FROM "Raffles" WHERE "winnerUserId" = :id AND "deletedAt" IS NULL) AS sorteos_ganados,
               (SELECT COUNT(*) FROM "ChallengeAttempts" WHERE "userId" = :id AND correct = true) AS retos_resueltos,
               (SELECT MAX(date) FROM "UserDailyActivity" WHERE "userId" = :id) AS ultima_actividad,
               (SELECT COUNT(*) FROM "UserDailyActivity" WHERE "userId" = :id AND date >= (now() AT TIME ZONE '${TZ}')::date - 29) AS dias_activo_30d`,
            { id },
          ),
          filas(`SELECT "badgeId" AS insignia, "awardedAt" AS otorgada FROM "UserBadges" WHERE "userId" = :id ORDER BY "awardedAt" DESC LIMIT 100`, { id }),
          filas(`SELECT "forumMemberId" AS foro_id_miembro, "linkedVia" AS vinculado_por, "createdAt" AS vinculado FROM "ForumAccountLinks" WHERE "appUserId" = :id LIMIT 5`, { id }),
          ctx.pii
            ? filas(
                `SELECT pay.amount AS monto, pay.currency AS moneda, pay.status::text AS estado, pay."paidAt" AS pagado, pay."failureReason" AS motivo_falla
                   FROM "Payments" pay JOIN "SubscriptionPlans" sp ON sp.id = pay."userSubscriptionId"
                  WHERE sp."userId" = :id ORDER BY pay."paidAt" DESC NULLS LAST LIMIT 50`,
                { id },
              )
            : Promise.resolve(null),
        ]);
        const c: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(conteos)) c[k] = k === "ultima_actividad" ? v : num(v);
        return {
          usuario: u,
          // Sin datos personales, de las suscripciones solo el proveedor, el estado y el tipo (sin fechas de cobro).
          suscripciones: ctx.pii ? suscripciones : suscripciones.map((x: any) => ({ proveedor: x.proveedor, estado: x.estado, tipo_plan: x.tipo_plan })),
          actividad: c,
          insignias,
          foro,
          ...(pagos ? { pagos: pagos.map((p: any) => ({ ...p, monto: num(p.monto) })) } : { _nota: "Los pagos solo se ven con el permiso de la página Usuarios." }),
        };
      },
    },

    app_usuarios_estadisticas: {
      permisos: ["usuarios", "dashboard", "metricas"],
      piiCon: [],
      descripcion:
        "Totales y crecimiento de usuarios: total, activos, altas del mes y del mes anterior, últimos 7 y 30 días, con push, con cumpleaños, PRO; altas por mes; usuarios por país y provincia; amistades y seguimientos.",
      esquema: esquema({ meses: P.meses }),
      fn: async (a) => {
        const meses = Math.max(1, Math.min(36, Number(a.meses) || 12));
        const [resumen, altas, paises, provincias, extra] = await Promise.all([
          d.app.usersSummary(),
          d.app.signupsByMonth(meses),
          d.app.usersByCountry(20),
          filas(
            `SELECT COALESCE(NULLIF(TRIM(province), ''), 'Sin dato') AS provincia, COUNT(*) AS usuarios
               FROM "Users" GROUP BY 1 ORDER BY 2 DESC LIMIT 25`,
          ),
          uno(
            `SELECT (SELECT COUNT(*) FROM "Users" WHERE is_pro = true) AS pro_flag,
                    (SELECT COUNT(*) FROM "UserConnections" WHERE status = 'accepted') AS amistades,
                    (SELECT COUNT(*) FROM "UserConnections" WHERE status = 'pending') AS solicitudes_pendientes,
                    (SELECT COUNT(*) FROM "UserFollows") AS seguimientos,
                    (SELECT COUNT(*) FROM "Users" WHERE headline IS NOT NULL AND headline <> '') AS con_perfil_profesional`,
          ),
        ]);
        const e: Record<string, number> = {};
        for (const [k, v] of Object.entries(extra)) e[k] = num(v);
        // usersSummary trae "withPush" y "withBirthday" (conteos, no datos): se renombran para que no parezcan datos personales.
        const { withPush, withBirthday, ...resto } = resumen as Record<string, number>;
        return {
          resumen: { ...resto, conPush: withPush, conCumpleanosCargado: withBirthday, ...e },
          altasPorMes: altas,
          porPais: paises,
          porProvincia: provincias.map((r: any) => ({ provincia: r.provincia, usuarios: num(r.usuarios) })),
        };
      },
    },

    app_dashboard: {
      permisos: ["dashboard"],
      descripcion:
        "El dashboard del panel completo (mismo cálculo): usuarios, PRO por origen, miembros que pagan por Mercado Pago y MRR, cobranza del mes, altas/bajas/churn por mes, ingresos por mes, cumpleaños de la semana, comercios, notificaciones, sorteos, eventos, bingo. Incluye los últimos pagos y los próximos cobros, como el Dashboard del panel.",
      esquema: esquema({}),
      fn: async (_a, ctx) => {
        const s = JSON.parse(JSON.stringify((await d.app.dashboardStats()) ?? null));
        if (s && typeof s === "object" && s.mpPaying) {
          // "mp…" son claves prohibidas para el sanitizador (ids de Mercado Pago): se renombra el resumen.
          s.pagan_mercado_pago = s.mpPaying;
          delete s.mpPaying;
        }
        if (s?.pro && "mpOverdue" in s.pro) {
          s.pro.atrasados_mercado_pago = s.pro.mpOverdue;
          delete s.pro.mpOverdue;
        }
        if (!ctx.pii && s && typeof s === "object") {
          if (s.revenue) delete s.revenue.latestPayments;
          if (s.upcoming) {
            s.upcoming = { next7: s.upcoming.next7, next30: s.upcoming.next30, _nota: "El detalle de cobros se ve con el permiso Dashboard." };
          }
        }
        return s;
      },
    },

    app_metricas_uso: {
      permisos: ["metricas"],
      piiCon: [],
      descripcion:
        "Métricas de uso de la app (página Métricas del panel): DAU/WAU/MAU, actividad diaria y mensual, retención D7/D30 por cohorte semanal, perfil completo, push, conversión a PRO, adopción de funciones, participación en sorteos.",
      esquema: esquema({}),
      fn: async () => d.app.metricasUso(),
    },

    /* ---------------- PRO, suscripciones y pagos ---------------- */
    app_suscripciones: {
      permisos: ["dashboard"],
      descripcion:
        "Suscripciones y PRO en agregado: PRO por origen (Mercado Pago, Apple, panel), miembros que pagan y MRR (PRO y Empresas Amigas), cobranza del mes, pagadores/altas/bajas/churn por mes, ingresos por mes y totales, precio vigente, suscripciones por proveedor y estado, altas de suscripciones por mes. Sin datos de personas.",
      esquema: esquema({ meses: P.meses }),
      fn: async (a) => {
        const meses = Math.max(1, Math.min(36, Number(a.meses) || 12));
        const [s, porEstado, altas] = await Promise.all([
          d.app.dashboardStats(),
          filas(
            `SELECT COALESCE(provider::text, 'mercadopago') AS proveedor, status::text AS estado, COUNT(*) AS cantidad
               FROM "SubscriptionPlans" GROUP BY 1, 2 ORDER BY 1, 2`,
          ),
          filas(
            `SELECT to_char(date_trunc('month', "startedAt" AT TIME ZONE '${TZ}'), 'YYYY-MM') AS mes,
                    COALESCE(provider::text, 'mercadopago') AS proveedor, COUNT(*) AS altas
               FROM "SubscriptionPlans"
              WHERE "startedAt" IS NOT NULL AND "startedAt" >= date_trunc('month', now()) - (:back || ' months')::interval
              GROUP BY 1, 2 ORDER BY 1, 2`,
            { back: String(meses - 1) },
          ),
        ]);
        const rev = s?.revenue ?? {};
        return {
          pro: s?.pro ?? null,
          pagan: s?.mpPaying ?? null,
          cobranzaDelMes: s?.monthCollection ?? null,
          flujoPorMes: (s?.subscriptions?.flowByMonth ?? []).slice(-meses),
          churnUltimoMes: s?.subscriptions?.churnLastMonth ?? null,
          churnPromedio3m: s?.subscriptions?.churnAvg3m ?? null,
          ingresos: {
            total: rev.total,
            pagos: rev.payments,
            esteMes: rev.thisMonth,
            mesAnterior: rev.lastMonth,
            ultimos30d: rev.last30d,
            moneda: rev.currency,
            mrrEstimado: rev.mrrEstimate,
            suscriptoresPagando: rev.mrrPayingSubscribers,
            arpu: rev.arpu,
            porMes: (rev.byMonth ?? []).slice(-meses),
          },
          precioPro: s?.mercadoPago?.price ?? null,
          proximosCobros: { en7dias: s?.upcoming?.next7 ?? null, en30dias: s?.upcoming?.next30 ?? null },
          suscripcionesPorEstado: porEstado.map((r: any) => ({ ...r, cantidad: num(r.cantidad) })),
          altasDeSuscripcionesPorMes: altas.map((r: any) => ({ ...r, altas: num(r.altas) })),
        };
      },
    },

    app_pagos: {
      // El historial de pagos por usuario es de la página Usuarios (el Dashboard muestra solo los últimos 10).
      permisos: ["usuarios"],
      descripcion:
        "Lista de pagos de suscripciones (como en la página Usuarios del panel): monto, moneda, estado, fecha, motivo de falla, proveedor y usuario. Filtros: rango de fechas, estado (approved, rejected, …) y usuario.",
      esquema: esquema({ desde: P.desde, hasta: P.hasta, estado: P.estado, usuario_id: P.id, limite: P.limite, offset: P.offset }),
      fn: async (a) => {
        const rep: Record<string, unknown> = { limite: limiteDe(a), offset: offsetDe(a) };
        let w = "WHERE 1=1";
        if (a.estado) {
          rep.estado = a.estado;
          w += " AND pay.status::text = :estado";
        }
        if (a.usuario_id) {
          rep.uid = a.usuario_id;
          w += ` AND sp."userId" = :uid`;
        }
        w += rangoSql(`pay."paidAt"`, a, rep);
        const from = `FROM "Payments" pay LEFT JOIN "SubscriptionPlans" sp ON sp.id = pay."userSubscriptionId" LEFT JOIN "Users" u ON u.id = sp."userId"`;
        const tot = await uno(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN pay.status::text = 'approved' THEN pay.amount ELSE 0 END), 0) AS aprobado ${from} ${w}`, rep);
        const rows = await filas(
          `SELECT pay.id, pay.amount AS monto, pay.currency AS moneda, pay.status::text AS estado, pay."paidAt" AS pagado,
                  pay."failureReason" AS motivo_falla, COALESCE(sp.provider::text, 'mercadopago') AS proveedor, sp."planKind" AS tipo_plan,
                  u.id AS usuario_id, u.username AS usuario
             ${from} ${w} ORDER BY pay."paidAt" DESC NULLS LAST, pay.id DESC LIMIT :limite OFFSET :offset`,
          rep,
        );
        return { ...pagina(tot.n, a, rows.map((r: any) => ({ ...r, monto: num(r.monto) }))), montoAprobado: num(tot.aprobado) };
      },
    },

    app_cumpleanios: {
      permisos: ["cumpleanos"],
      descripcion:
        "Cumpleaños de usuarios activos de la app: los próximos N días (por defecto 7) o un mes entero. Devuelve usuario, nombre y día/mes; con la fecha completa y el teléfono, como la página Cumpleaños del panel.",
      esquema: esquema({
        dias: { type: "integer", minimum: 1, maximum: 60, description: "Próximos N días, incluido hoy (por defecto 7)." },
        mes: { type: "integer", minimum: 1, maximum: 12, description: "Mes (1-12). Si viene, ignora 'dias'." },
        limite: P.limite,
      }),
      fn: async (a) => {
        let dias: string[] = [];
        let cond: string;
        const rep: Record<string, unknown> = { limite: limiteDe(a) };
        if (a.mes) {
          cond = `to_char(birthday AT TIME ZONE 'UTC', 'MM') = :mes`;
          rep.mes = String(a.mes).padStart(2, "0");
        } else {
          const n = Math.max(1, Math.min(60, Number(a.dias) || 7));
          const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, month: "2-digit", day: "2-digit" });
          const ahora = Date.now();
          dias = Array.from({ length: n }, (_, i) => fmt.format(new Date(ahora + i * 86400_000)));
          cond = `to_char(birthday AT TIME ZONE 'UTC', 'MM-DD') IN (:dias)`;
          rep.dias = dias;
        }
        const rows = await filas(
          `SELECT id, username AS usuario, name AS nombre, lastname AS apellido, phone AS telefono,
                  to_char(birthday AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS fecha_nacimiento,
                  to_char(birthday AT TIME ZONE 'UTC', 'MM-DD') AS dia_mes
             FROM "Users" WHERE status = true AND birthday IS NOT NULL AND ${cond}
            ORDER BY 7, name LIMIT :limite`,
          rep,
        );
        if (dias.length) rows.sort((x: any, y: any) => dias.indexOf(x.dia_mes) - dias.indexOf(y.dia_mes));
        return { total: rows.length, filas: rows };
      },
    },

    /* ---------------- Feed ---------------- */
    app_feed_posts: {
      permisos: ["feed"],
      piiCon: [],
      descripcion:
        "Publicaciones del feed de la app: autor, texto (recortado), estado, comentarios, reacciones, compartidos y fecha. Filtros: rango de fechas, autor, estado (visible, hidden, removed…), texto. Orden: recientes, más comentadas o con más reacciones. Incluye totales por estado del período.",
      esquema: esquema({
        desde: P.desde,
        hasta: P.hasta,
        autor_id: P.id,
        estado: P.estado,
        q: P.q,
        orden: { type: "string", enum: ["recientes", "comentadas", "reacciones"], description: "Orden (por defecto recientes)." },
        limite: P.limite,
        offset: P.offset,
      }),
      fn: async (a, ctx) => {
        const rep: Record<string, unknown> = { limite: limiteDe(a), offset: offsetDe(a) };
        let w = "WHERE 1=1";
        if (a.autor_id) {
          rep.autor = a.autor_id;
          w += ` AND p."authorUserId" = :autor`;
        }
        if (a.estado) {
          rep.estado = a.estado;
          w += " AND p.status = :estado";
        }
        const q = qSeguro(a.q, ctx.pii);
        if (q) {
          rep.q = like(q);
          w += " AND p.body ILIKE :q";
        }
        w += rangoSql(`p."createdAt"`, a, rep);
        // Reacciones: un solo agregado unido (no un COUNT por fila al ordenar).
        const reac = `COALESCE(rc.n, 0)`;
        const orden = a.orden === "comentadas" ? `p."commentCount" DESC, p.id DESC` : a.orden === "reacciones" ? `${reac} DESC, p.id DESC` : `p."createdAt" DESC, p.id DESC`;
        const [porEstado, rows] = await Promise.all([
          filas(`SELECT p.status AS estado, COUNT(*) AS cantidad FROM "FeedPosts" p ${w} GROUP BY 1 ORDER BY 2 DESC`, rep),
          filas(
            `SELECT p.id, p."authorUserId" AS autor_id, u.username AS autor, p.body AS texto, p.status AS estado,
                    p."commentCount" AS comentarios, ${reac} AS reacciones, p."shareCount" AS compartidos,
                    p."sharedPostId" AS comparte_post_id, p."globalPinnedAt" AS fijado_global, p."createdAt" AS creado, p."editedAt" AS editado
               FROM "FeedPosts" p LEFT JOIN "Users" u ON u.id = p."authorUserId"
               LEFT JOIN (SELECT "postId", COUNT(*) AS n FROM "FeedReactions" GROUP BY "postId") rc ON rc."postId" = p.id
               ${w} ORDER BY ${orden} LIMIT :limite OFFSET :offset`,
            rep,
          ),
        ]);
        const total = porEstado.reduce((s: number, r: any) => s + num(r.cantidad), 0);
        return {
          ...pagina(total, a, rows.map((r: any) => ({ ...r, reacciones: num(r.reacciones) }))),
          porEstado: porEstado.map((r: any) => ({ estado: r.estado, cantidad: num(r.cantidad) })),
        };
      },
    },

    app_feed_moderacion: {
      permisos: ["feed"],
      piiCon: [],
      descripcion:
        "Moderación del feed: denuncias por estado y motivo, denuncias abiertas (las más recientes), suspensiones vigentes, acciones de moderación por tipo en el período, moderadores, y actividad (posts, comentarios, reacciones) del período. Por defecto últimos 30 días.",
      esquema: esquema({ desde: P.desde, hasta: P.hasta, limite: P.limite }),
      fn: async (a) => {
        const rep: Record<string, unknown> = { limite: limiteDe(a) };
        const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
        const r = { desde: a.desde ?? new Date(Date.now() - 29 * 86400_000).toISOString().slice(0, 10), hasta: a.hasta ?? hoy };
        const wRep = rangoSql(`"createdAt"`, r, rep);
        const [porEstado, porMotivo, abiertas, bans, acciones, mods, act] = await Promise.all([
          filas(`SELECT status AS estado, COUNT(*) AS cantidad FROM "FeedReports" WHERE 1=1 ${wRep} GROUP BY 1 ORDER BY 2 DESC`, rep),
          filas(`SELECT reason AS motivo, COUNT(*) AS cantidad FROM "FeedReports" WHERE 1=1 ${wRep} GROUP BY 1 ORDER BY 2 DESC`, rep),
          filas(
            `SELECT fr.id, fr."targetType" AS tipo, fr."targetId" AS objetivo_id, fr.reason AS motivo, fr.note AS nota,
                    u.username AS denunciante, fr."createdAt" AS creada
               FROM "FeedReports" fr LEFT JOIN "Users" u ON u.id = fr."reporterUserId"
              WHERE fr.status = 'open' ORDER BY fr."createdAt" DESC LIMIT :limite`,
            rep,
          ),
          uno(`SELECT COUNT(*) AS n FROM "FeedBans" WHERE "liftedAt" IS NULL AND (until IS NULL OR until > now())`),
          filas(`SELECT action AS accion, "targetType" AS tipo, COUNT(*) AS cantidad FROM "FeedModerationLogs" WHERE 1=1 ${wRep} GROUP BY 1, 2 ORDER BY 3 DESC`, rep),
          uno(`SELECT COUNT(*) AS n FROM "FeedModerators"`),
          uno(
            `SELECT (SELECT COUNT(*) FROM "FeedPosts" WHERE 1=1 ${wRep}) AS posts,
                    (SELECT COUNT(*) FROM "FeedComments" WHERE 1=1 ${wRep}) AS comentarios,
                    (SELECT COUNT(*) FROM "FeedReactions" WHERE 1=1 ${wRep}) AS reacciones,
                    (SELECT COUNT(DISTINCT "authorUserId") FROM "FeedPosts" WHERE 1=1 ${wRep}) AS autores`,
            rep,
          ),
        ]);
        const n = (rows: any[]) => rows.map((x) => ({ ...x, cantidad: num(x.cantidad) }));
        return {
          periodo: r,
          denunciasPorEstado: n(porEstado),
          denunciasPorMotivo: n(porMotivo),
          denunciasAbiertas: abiertas,
          suspensionesVigentes: num(bans.n),
          accionesDeModeracion: n(acciones),
          moderadores: num(mods.n),
          actividad: { posts: num(act.posts), comentarios: num(act.comentarios), reacciones: num(act.reacciones), autores: num(act.autores) },
        };
      },
    },

    /* ---------------- Notificaciones y emails ---------------- */
    app_notificaciones: {
      permisos: ["notificaciones"],
      piiCon: [],
      descripcion:
        "Notificaciones push enviadas (campañas del panel y automáticas): título, mensaje, audiencia, estado, tipo, origen, destinatarios, enviados y fallidos. Filtros: fechas, origen, tipo. Incluye totales del período y notificaciones in-app (creadas y leídas).",
      esquema: esquema({
        desde: P.desde,
        hasta: P.hasta,
        origen: { type: "string", pattern: "^[a-z_]{1,30}$", description: "Origen (p. ej. panel, raffle, event…)." },
        tipo: { type: "string", pattern: "^[a-z_]{1,30}$", description: "Tipo de notificación." },
        limite: P.limite,
        offset: P.offset,
      }),
      fn: async (a) => {
        const rep: Record<string, unknown> = { limite: limiteDe(a), offset: offsetDe(a) };
        let w = "WHERE 1=1";
        if (a.origen) {
          rep.origen = a.origen;
          w += " AND source = :origen";
        }
        if (a.tipo) {
          rep.tipo = a.tipo;
          w += " AND type = :tipo";
        }
        w += rangoSql(`"createdAt"`, a, rep);
        const [tot, porOrigen, rows, inApp] = await Promise.all([
          uno(`SELECT COUNT(*) AS n, COALESCE(SUM("recipientCount"),0) AS destinatarios, COALESCE(SUM("pushSentCount"),0) AS enviados, COALESCE(SUM("pushFailedCount"),0) AS fallidos FROM "PushNotifications" ${w}`, rep),
          filas(`SELECT COALESCE(source, 'panel') AS origen, COUNT(*) AS cantidad, COALESCE(SUM("pushSentCount"),0) AS enviados FROM "PushNotifications" ${w} GROUP BY 1 ORDER BY 2 DESC`, rep),
          filas(
            `SELECT id, title AS titulo, message AS mensaje, audience AS audiencia, status AS estado, type AS tipo, source AS origen,
                    "recipientCount" AS destinatarios, "pushSentCount" AS enviados, "pushFailedCount" AS fallidos, "createdAt" AS creada
               FROM "PushNotifications" ${w} ORDER BY "createdAt" DESC, id DESC LIMIT :limite OFFSET :offset`,
            rep,
          ),
          uno(
            `SELECT COUNT(*) AS creadas, SUM(CASE WHEN "readAt" IS NOT NULL THEN 1 ELSE 0 END) AS leidas FROM "UserNotifications" WHERE 1=1 ${rangoSql(`"createdAt"`, a, rep)}`,
            rep,
          ),
        ]);
        return {
          ...pagina(tot.n, a, rows),
          totales: { destinatarios: num(tot.destinatarios), enviados: num(tot.enviados), fallidos: num(tot.fallidos) },
          porOrigen: porOrigen.map((r: any) => ({ origen: r.origen, cantidad: num(r.cantidad), enviados: num(r.enviados) })),
          inApp: { creadas: num(inApp.creadas), leidas: num(inApp.leidas) },
        };
      },
    },

    app_campanias_email: {
      permisos: ["mails"],
      piiCon: [],
      descripcion:
        "Campañas de email: nombre, asunto, audiencia, estado, destinatarios, inicio y fin, y entregas por estado (enviados, fallidos, pendientes). Incluye el total de bajas (desuscripciones).",
      esquema: esquema({ estado: P.estado, limite: P.limite, offset: P.offset }),
      fn: async (a) => {
        const rep: Record<string, unknown> = { limite: limiteDe(a), offset: offsetDe(a) };
        const w = a.estado ? "WHERE status = :estado" : "";
        if (a.estado) rep.estado = a.estado;
        const tot = await uno(`SELECT COUNT(*) AS n FROM "EmailCampaigns" ${w}`, rep);
        const rows = await filas(
          `SELECT id, name AS nombre, subject AS asunto, audience AS audiencia, status AS estado, "totalRecipients" AS destinatarios,
                  "startedAt" AS inicio, "finishedAt" AS fin, "createdAt" AS creada
             FROM "EmailCampaigns" ${w} ORDER BY "createdAt" DESC, id DESC LIMIT :limite OFFSET :offset`,
          rep,
        );
        const ids = rows.map((r: any) => Number(r.id));
        const entregas = ids.length
          ? await filas(`SELECT "campaignId" AS id, status AS estado, COUNT(*) AS cantidad FROM "EmailDeliveries" WHERE "campaignId" IN (:ids) GROUP BY 1, 2`, { ids })
          : [];
        const porCampania = new Map<number, Record<string, number>>();
        for (const e of entregas) {
          const m = porCampania.get(Number(e.id)) ?? {};
          m[String(e.estado)] = num(e.cantidad);
          porCampania.set(Number(e.id), m);
        }
        const bajas = await uno(`SELECT COUNT(*) AS n FROM "EmailUnsubscribes"`);
        return { ...pagina(tot.n, a, rows.map((r: any) => ({ ...r, entregas: porCampania.get(Number(r.id)) ?? {} }))), bajasTotales: num(bajas.n) };
      },
    },

    /* ---------------- Comercios y beneficios ---------------- */
    app_comercios: {
      permisos: ["comercios"],
      descripcion:
        "Comercios con beneficios: nombre, categoría, activo, descuento para PRO y para usuarios, web, detalle. Dirección, teléfono y email como en la página Comercios del panel. Filtros: texto, categoría (id), activo.",
      esquema: esquema({ q: P.q, categoria_id: P.uuid, activo: { type: "boolean" }, limite: P.limite, offset: P.offset }),
      fn: async (a, ctx) => {
        const rep: Record<string, unknown> = { limite: limiteDe(a), offset: offsetDe(a) };
        let w = "WHERE 1=1";
        const q = qSeguro(a.q, ctx.pii);
        if (q) {
          rep.q = like(q);
          w += " AND (m.name ILIKE :q OR m.detail ILIKE :q)";
        }
        if (a.categoria_id) {
          rep.cat = a.categoria_id;
          w += " AND m.category = :cat";
        }
        if (typeof a.activo === "boolean") w += a.activo ? " AND m.status = true" : " AND COALESCE(m.status, false) = false";
        const tot = await uno(`SELECT COUNT(*) AS n FROM "Merchants" m ${w}`, rep);
        const rows = await filas(
          `SELECT m.id, m.name AS nombre, c.name AS categoria, m.status AS activo, m."usersProDisccount" AS descuento_pro,
                  m."usersDisccount" AS descuento_usuarios, m.url AS web, m.detail AS detalle, m.address AS direccion,
                  m.phone AS telefono, m.email, m."createdAt" AS alta
             FROM "Merchants" m LEFT JOIN "Categories" c ON c.id = m.category
             ${w} ORDER BY lower(m.name) LIMIT :limite OFFSET :offset`,
          rep,
        );
        return pagina(tot.n, a, rows);
      },
    },

    app_categorias: {
      permisos: ["categorias", "comercios"],
      piiCon: [],
      descripcion: "Categorías de comercios/beneficios con su orden, si están activas y cuántos comercios (activos y en total) tiene cada una.",
      esquema: esquema({}),
      fn: async () => {
        const rows = await filas(
          `SELECT c.id, c.name AS nombre, c.status AS activa, c."sortOrder" AS orden,
                  COUNT(m.id) AS comercios, SUM(CASE WHEN m.status THEN 1 ELSE 0 END) AS comercios_activos
             FROM "Categories" c LEFT JOIN "Merchants" m ON m.category = c.id
            GROUP BY c.id, c.name, c.status, c."sortOrder" ORDER BY c."sortOrder", c.name`,
        );
        return { total: rows.length, filas: rows.map((r: any) => ({ ...r, comercios: num(r.comercios), comercios_activos: num(r.comercios_activos) })) };
      },
    },

    /* ---------------- Sorteos, bingo, retos ---------------- */
    app_sorteos: {
      permisos: ["sorteos"],
      piiCon: [],
      descripcion:
        "Sorteos de la app: título, estado, solo PRO, visible, país/provincia permitidos, fechas, participantes, entradas extra y ganador (usuario). Filtro por estado (draft, published, closed, drawn…).",
      esquema: esquema({ estado: P.estado, limite: P.limite, offset: P.offset }),
      fn: async (a) => {
        const rep: Record<string, unknown> = { limite: limiteDe(a), offset: offsetDe(a) };
        let w = `WHERE r."deletedAt" IS NULL`;
        if (a.estado) {
          rep.estado = a.estado;
          w += " AND r.status = :estado";
        }
        const tot = await uno(`SELECT COUNT(*) AS n FROM "Raffles" r ${w}`, rep);
        const rows = await filas(
          `SELECT r.id, r.title AS titulo, r.status AS estado, r."proOnly" AS solo_pro, r."visibleInApp" AS visible,
                  r."allowedCountry" AS pais_permitido, r."allowedProvince" AS provincia_permitida,
                  r."participationDeadline" AS cierre_participacion, r."claimDeadline" AS limite_reclamo, r."publishedAt" AS publicado,
                  (SELECT COUNT(*) FROM "RaffleParticipants" p WHERE p."raffleId" = r.id) AS participantes,
                  (SELECT COALESCE(SUM(b.entries), 0) FROM "RaffleBonusEntries" b WHERE b."raffleId" = r.id) AS entradas_extra,
                  w.username AS ganador, r."createdAt" AS creado
             FROM "Raffles" r LEFT JOIN "Users" w ON w.id = r."winnerUserId"
             ${w} ORDER BY r."createdAt" DESC LIMIT :limite OFFSET :offset`,
          rep,
        );
        return pagina(tot.n, a, rows.map((r: any) => ({ ...r, participantes: num(r.participantes), entradas_extra: num(r.entradas_extra) })));
      },
    },

    app_sorteo_detalle: {
      permisos: ["sorteos"],
      piiCon: [],
      descripcion: "Detalle de un sorteo: datos, descripción, participantes por día, entradas extra por motivo y todos los sorteos realizados (número, ganador, participantes, fecha, si se anuló).",
      esquema: esquema({ id: P.uuid }, ["id"]),
      fn: async (a) => {
        const r = (
          await filas(
            `SELECT r.id, r.title AS titulo, r.description AS descripcion, r.status AS estado, r."proOnly" AS solo_pro, r."visibleInApp" AS visible,
                    r."allowedCountry" AS pais_permitido, r."allowedProvince" AS provincia_permitida, r."participationDeadline" AS cierre_participacion,
                    r."claimDeadline" AS limite_reclamo, r."publishedAt" AS publicado, w.username AS ganador, r."createdAt" AS creado
               FROM "Raffles" r LEFT JOIN "Users" w ON w.id = r."winnerUserId" WHERE r.id = :id AND r."deletedAt" IS NULL`,
            { id: a.id },
          )
        )[0];
        if (!r) throw new IntelError("No existe ese sorteo.");
        const [porDia, bonus, sorteos] = await Promise.all([
          filas(
            `SELECT to_char("enteredAt" AT TIME ZONE '${TZ}', 'YYYY-MM-DD') AS dia, COUNT(*) AS participantes
               FROM "RaffleParticipants" WHERE "raffleId" = :id GROUP BY 1 ORDER BY 1`,
            { id: a.id },
          ),
          filas(`SELECT reason AS motivo, COUNT(*) AS usuarios, COALESCE(SUM(entries),0) AS entradas FROM "RaffleBonusEntries" WHERE "raffleId" = :id GROUP BY 1`, { id: a.id }),
          filas(
            `SELECT d."drawNumber" AS numero, u.username AS ganador, d."participantCount" AS participantes, d."drawnAt" AS fecha, d.superseded AS anulado
               FROM "RaffleDraws" d LEFT JOIN "Users" u ON u.id = d."winnerUserId" WHERE d."raffleId" = :id ORDER BY d."drawNumber"`,
            { id: a.id },
          ),
        ]);
        return {
          sorteo: r,
          participantes: porDia.reduce((s: number, x: any) => s + num(x.participantes), 0),
          participantesPorDia: porDia.map((x: any) => ({ dia: x.dia, participantes: num(x.participantes) })),
          entradasExtra: bonus.map((x: any) => ({ motivo: x.motivo, usuarios: num(x.usuarios), entradas: num(x.entradas) })),
          sorteosRealizados: sorteos,
        };
      },
    },

    app_bingo: {
      permisos: ["bingo"],
      piiCon: [],
      descripcion:
        "Bingos (eventos presenciales con stands): estado, fechas, participantes, cartones completos, inscriptos al sorteo, stands y check-ins. Con evento_id: check-ins por stand y ganadores (nombre; el email sale enmascarado: el panel no lo muestra).",
      esquema: esquema({ evento_id: P.uuid }),
      fn: async (a) => {
        const eventos = await filas(
          `SELECT e.id, e.name AS nombre, e.status AS estado, e."startDate" AS inicio, e."endDate" AS fin,
                  (SELECT COUNT(*) FROM "BingoBoardEntries" b WHERE b."bingoEventId" = e.id) AS participantes,
                  (SELECT COUNT(*) FROM "BingoBoardEntries" b WHERE b."bingoEventId" = e.id AND b."completedAt" IS NOT NULL) AS cartones_completos,
                  (SELECT COUNT(*) FROM "BingoRaffleEntries" r WHERE r."bingoEventId" = e.id) AS en_sorteo,
                  (SELECT COUNT(*) FROM "BingoStands" s WHERE s."bingoEventId" = e.id) AS stands
             FROM "BingoEvents" e ${a.evento_id ? "WHERE e.id = :id" : ""} ORDER BY e."startDate" DESC NULLS LAST LIMIT 100`,
          { id: a.evento_id ?? null },
        );
        const lista = eventos.map((e: any) => ({
          ...e,
          participantes: num(e.participantes),
          cartones_completos: num(e.cartones_completos),
          en_sorteo: num(e.en_sorteo),
          stands: num(e.stands),
        }));
        if (!a.evento_id) return { total: lista.length, eventos: lista };
        if (!lista.length) throw new IntelError("No existe ese bingo.");
        const [stands, ganadores] = await Promise.all([
          filas(
            `SELECT s.label AS stand, m.name AS comercio, COUNT(c.id) AS checkins
               FROM "BingoStands" s LEFT JOIN "Merchants" m ON m.id = s."merchantId"
               LEFT JOIN "BingoCheckins" c ON c."bingoStandId" = s.id
              WHERE s."bingoEventId" = :id GROUP BY s.id, s.label, m.name ORDER BY 3 DESC`,
            { id: a.evento_id },
          ),
          filas(
            `SELECT p.name AS nombre, p.email, d."participantCount" AS participantes, d."drawnAt" AS fecha, d.superseded AS anulado
               FROM "BingoDraws" d LEFT JOIN "BingoParticipants" p ON p.id = d."winnerParticipantId"
              WHERE d."bingoEventId" = :id ORDER BY d."drawnAt"`,
            { id: a.evento_id },
          ),
        ]);
        return { evento: lista[0], stands: stands.map((s: any) => ({ ...s, checkins: num(s.checkins) })), ganadores };
      },
    },

    app_retos: {
      // El panel no tiene página de retos: solo Admin.
      permisos: [SOLO_ADMIN],
      piiCon: [],
      descripcion:
        "Retos diarios (CTF): catálogo (título, categoría, dificultad, activo; sin enunciado, pistas ni solución), los retos de los últimos N días con jugadores, resueltos, intentos y pistas usadas, y totales.",
      esquema: esquema({ dias: { type: "integer", minimum: 1, maximum: 365, description: "Días hacia atrás (por defecto 30)." } }),
      fn: async (a) => {
        const dias = Math.max(1, Math.min(365, Number(a.dias) || 30));
        const [catalogo, porDia, tot] = await Promise.all([
          filas(`SELECT id, title AS titulo, category AS categoria, difficulty AS dificultad, active AS activo, "rotationOrder" AS orden FROM "Challenges" ORDER BY "rotationOrder", id`),
          filas(
            `SELECT s.day AS dia, c.title AS reto, c.difficulty AS dificultad,
                    (SELECT COUNT(*) FROM "ChallengeAttempts" t WHERE t.day = s.day) AS jugadores,
                    (SELECT COUNT(*) FROM "ChallengeAttempts" t WHERE t.day = s.day AND t.correct = true) AS resueltos,
                    (SELECT COALESCE(SUM(t.attempts),0) FROM "ChallengeAttempts" t WHERE t.day = s.day) AS intentos,
                    (SELECT COUNT(*) FROM "ChallengeHintUnlocks" h WHERE h.day = s.day) AS pistas
               FROM "ChallengeSchedule" s JOIN "Challenges" c ON c.id = s."challengeId"
              WHERE s.day <= (now() AT TIME ZONE '${TZ}')::date AND s.day > (now() AT TIME ZONE '${TZ}')::date - :dias
              ORDER BY s.day DESC`,
            { dias },
          ),
          uno(
            `SELECT COUNT(DISTINCT "userId") AS jugadores, SUM(CASE WHEN correct THEN 1 ELSE 0 END) AS resueltos, COUNT(*) AS participaciones
               FROM "ChallengeAttempts" WHERE day > (now() AT TIME ZONE '${TZ}')::date - :dias`,
            { dias },
          ),
        ]);
        return {
          dias,
          totales: { jugadores: num(tot.jugadores), resueltos: num(tot.resueltos), participaciones: num(tot.participaciones) },
          porDia: porDia.map((r: any) => ({ ...r, jugadores: num(r.jugadores), resueltos: num(r.resueltos), intentos: num(r.intentos), pistas: num(r.pistas) })),
          catalogo,
        };
      },
    },

    app_gamificacion: {
      permisos: ["metricas"],
      piiCon: [],
      descripcion:
        "Gamificación: insignias otorgadas por tipo (y en el período), usuarios activos por día (últimos N días) y distribución de niveles mínimos alcanzados.",
      esquema: esquema({ dias: { type: "integer", minimum: 1, maximum: 120, description: "Días de actividad diaria (por defecto 30)." } }),
      fn: async (a) => {
        const dias = Math.max(1, Math.min(120, Number(a.dias) || 30));
        const [insignias, activos, niveles] = await Promise.all([
          filas(
            `SELECT "badgeId" AS insignia, COUNT(*) AS usuarios,
                    SUM(CASE WHEN "awardedAt" > now() - (:dias || ' days')::interval THEN 1 ELSE 0 END) AS en_periodo
               FROM "UserBadges" GROUP BY 1 ORDER BY 2 DESC`,
            { dias: String(dias) },
          ),
          filas(
            `SELECT to_char(date, 'YYYY-MM-DD') AS dia, COUNT(*) AS activos FROM "UserDailyActivity"
              WHERE date > (now() AT TIME ZONE '${TZ}')::date - :dias GROUP BY 1 ORDER BY 1`,
            { dias },
          ),
          filas(`SELECT level AS nivel, COUNT(*) AS usuarios FROM "UserLevelFloors" GROUP BY 1 ORDER BY 1`),
        ]);
        return {
          insignias: insignias.map((r: any) => ({ insignia: r.insignia, usuarios: num(r.usuarios), en_periodo: num(r.en_periodo) })),
          activosPorDia: activos.map((r: any) => ({ dia: r.dia, activos: num(r.activos) })),
          niveles: niveles.map((r: any) => ({ nivel: num(r.nivel), usuarios: num(r.usuarios) })),
        };
      },
    },

    app_referidos: {
      permisos: ["metricas"],
      piiCon: [],
      descripcion: "Referidos (invitaciones): total, por canal, por mes y los usuarios que más invitaron, en un rango de fechas opcional.",
      esquema: esquema({ desde: P.desde, hasta: P.hasta, limite: P.limite }),
      fn: async (a) => {
        const rep: Record<string, unknown> = { limite: limiteDe(a) };
        const w = `WHERE 1=1 ${rangoSql(`r."createdAt"`, a, rep)}`;
        const [tot, canal, mes, top] = await Promise.all([
          uno(`SELECT COUNT(*) AS n FROM "UserReferrals" r ${w}`, rep),
          filas(`SELECT COALESCE(r.channel, 'sin dato') AS canal, COUNT(*) AS cantidad FROM "UserReferrals" r ${w} GROUP BY 1 ORDER BY 2 DESC`, rep),
          filas(`SELECT to_char(date_trunc('month', r."createdAt" AT TIME ZONE '${TZ}'), 'YYYY-MM') AS mes, COUNT(*) AS cantidad FROM "UserReferrals" r ${w} GROUP BY 1 ORDER BY 1`, rep),
          filas(
            `SELECT u.id, u.username AS usuario, COUNT(*) AS invitados FROM "UserReferrals" r JOIN "Users" u ON u.id = r."inviterId"
              ${w} GROUP BY u.id, u.username ORDER BY 3 DESC LIMIT :limite`,
            rep,
          ),
        ]);
        const n = (rows: any[], k: string) => rows.map((x) => ({ ...x, [k]: num(x[k]) }));
        return { total: num(tot.n), porCanal: n(canal, "cantidad"), porMes: n(mes, "cantidad"), topInvitadores: n(top, "invitados") };
      },
    },

    /* ---------------- WhatsApp y foro ---------------- */
    app_whatsapp_bot: {
      permisos: ["whatsapp-bot"],
      piiCon: [],
      descripcion:
        "Bot de WhatsApp (UnderB0t): estado y disponibilidad, mensajes (total, hoy, 7 días), comandos más usados, grupos (miembros, mensajes, altas/bajas), comunidad activa, actividad diaria de 30 días, ranking. Último reporte del bot.",
      esquema: esquema({}),
      fn: async () => {
        const { snapshot: s, receivedAt, uptime } = d.app.whatsappBot();
        if (!s || typeof s !== "object") return { sinDatos: true, uptime };
        // Lista cerrada de campos (la forma del reporte la define el bot): sin admins, chats ni detalle.
        const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
        const lista = (v: unknown, f: (x: any) => unknown) => (Array.isArray(v) ? v.slice(0, 100).map(f) : null);
        return {
          recibido: receivedAt ? new Date(receivedAt).toISOString() : null,
          desactualizado: !receivedAt || Date.now() - receivedAt > 15 * 60_000,
          uptime,
          bot: s.bot ? { estado: typeof s.bot.state === "string" ? s.bot.state : null, desde: n(s.bot.since) ? new Date(s.bot.since).toISOString() : null } : null,
          mensajes: s.stats
            ? {
                total: n(s.stats.total),
                hoy: n(s.stats.today),
                ultimos7: n(s.stats.last7),
                topComandos: lista(s.stats.topCommands, (x) => (Array.isArray(x) ? { comando: String(x[0] ?? ""), usos: n(x[1]) } : null)),
              }
            : null,
          grupos: s.groups ? { total: n(s.groups.total), underc0de: n(s.groups.underc0de), botAdmin: n(s.groups.botAdmin), miembros: n(s.groups.members) } : null,
          comunidad: s.community
            ? { activos1d: n(s.community.active1d), activos7d: n(s.community.active7d), activos30d: n(s.community.active30d), total: n(s.community.total) }
            : null,
          porTipo: s.types && typeof s.types === "object" ? Object.fromEntries(Object.entries(s.types).map(([k, v]) => [k, n(v)])) : null,
          diario: lista(s.daily, (x) => ({
            fecha: typeof x?.date === "string" ? x.date : null,
            mensajes: n(x?.messages),
            activos: n(x?.active),
            altas: n(x?.joins),
            bajas: n(x?.leaves),
            comandos: n(x?.commands),
            reconexiones: n(x?.reconnects),
          })),
          tablaGrupos: lista(s.groupsTable, (x) => ({
            grupo: typeof x?.name === "string" ? x.name : null,
            miembros: n(x?.members),
            mensajes7d: n(x?.messages7d),
            mensajes30d: n(x?.messages30d),
            activos7d: n(x?.active7d),
            altas30d: n(x?.joins30d),
            bajas30d: n(x?.leaves30d),
            botAdmin: x?.botAdmin === true,
            cerrado: x?.closed === true,
            advertencias: n(x?.warns),
          })),
          ranking: lista(s.ranking, (x) => ({ nombre: typeof x?.name === "string" ? x.name : null, puntos: n(x?.points), grupos: n(x?.groups) })),
          programados: n(s.scheduled),
          advertenciasActivas: n(s.warnsActive),
        };
      },
    },

    app_foro_vinculos: {
      // Vincular cuentas del foro es la página "Alta miembro" (permiso que solo da un Admin).
      permisos: ["alta-miembro"],
      descripcion:
        "Vínculo app ↔ foro: cuentas vinculadas (total, por método y por mes), identidades de login social por proveedor, miembros internos por estado, y cambios del grupo PRO del foro (por acción, aplicados, los más recientes).",
      esquema: esquema({ limite: P.limite }),
      fn: async (a) => {
        const rep = { limite: limiteDe(a) };
        const [tot, via, mes, social, internos, cambios, recientes] = await Promise.all([
          uno(`SELECT COUNT(*) AS n FROM "ForumAccountLinks"`),
          filas(`SELECT COALESCE("linkedVia", 'sin dato') AS metodo, COUNT(*) AS cantidad FROM "ForumAccountLinks" GROUP BY 1 ORDER BY 2 DESC`),
          filas(
            `SELECT to_char(date_trunc('month', "createdAt" AT TIME ZONE '${TZ}'), 'YYYY-MM') AS mes, COUNT(*) AS cantidad
               FROM "ForumAccountLinks" WHERE "createdAt" > now() - interval '12 months' GROUP BY 1 ORDER BY 1`,
          ),
          filas(`SELECT provider AS proveedor, COUNT(*) AS cantidad FROM "SocialIdentities" GROUP BY 1 ORDER BY 2 DESC`),
          filas(`SELECT "forumStatus" AS estado_foro, "subscriptionStatus" AS estado_suscripcion, COUNT(*) AS cantidad FROM "InternalMembers" GROUP BY 1, 2 ORDER BY 3 DESC`),
          filas(`SELECT action AS accion, applied AS aplicado, COUNT(*) AS cantidad FROM "ForumProGroupChanges" GROUP BY 1, 2 ORDER BY 3 DESC`),
          filas(
            `SELECT "memberName" AS miembro_foro, action AS accion, applied AS aplicado, "appUserId" AS usuario_app_id, "createdAt" AS fecha
               FROM "ForumProGroupChanges" ORDER BY "createdAt" DESC LIMIT :limite`,
            rep,
          ),
        ]);
        const n = (rows: any[]) => rows.map((x) => ({ ...x, cantidad: num(x.cantidad) }));
        return {
          cuentasVinculadas: num(tot.n),
          porMetodo: n(via),
          porMes: n(mes),
          loginSocial: n(social),
          miembrosInternos: n(internos),
          grupoProCambios: n(cambios),
          grupoProRecientes: recientes,
        };
      },
    },
  };
};
