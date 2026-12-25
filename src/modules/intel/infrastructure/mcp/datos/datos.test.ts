import assert from "node:assert/strict";
import test from "node:test";
import { PERMISSION_KEYS } from "../../../../adminUsers/core/domain/permissions.js";
import { permissionsForRoute } from "../../../../../middlewares/panelRoutePermissions.js";
import type { IntelActor } from "../../auditoria.js";
import { mcpProcesar, unirHerramientas, type McpDeps } from "../McpRoutes.js";
import { mcpHerramientas, type Herramientas } from "../herramientas.js";
import { PAGINAS_INTEL, PERMISOS_DATOS, SOLO_ADMIN, permisosDeCuenta } from "../permisos.js";
import type { TokenFila } from "../tokens.js";
import { GESTION_ENTIDADES, lectoresGestion, permisoGestion } from "./areas.js";
import { mcpHerramientasDatos, puedeUsar, verPii } from "./index.js";
import { OCULTO, buscarEnFilas, qSeguro, sanitizar } from "./sanitizar.js";
import type { DatosDeps } from "./tipos.js";
/**
 * Herramientas de datos del MCP con servicios y base falsos. Cada fila falsa trae datos personales
 * y secretos: se verifica, herramienta por herramienta, que sin alcance no se ven ni se llaman, que
 * sin pii los datos personales salen enmascarados y que los secretos no salen nunca.
 */

const EMAIL = "ana.secreta@ejemplo.com";
const TEL = "+5491155554444";
const NAC = "1990-07-15";
const SECRETOS = ["HASH-SECRETO", "tok-SECRETO", "mp-SECRETO", "archivo-secreto.pdf", "logo-secreto.png", "/gestion/archivos/logo/1/9/abc", "fcm-SECRETO"];

const filaFalsa = () => ({
  id: 1,
  n: 3,
  cantidad: 2,
  total: 4,
  usuario: "ana",
  nombre: "Ana",
  estado: "open",
  mes: "2026-12",
  email: EMAIL,
  mail: EMAIL,
  telefono: TEL,
  phone: TEL,
  contacto: TEL,
  fecha_nacimiento: NAC,
  birthday: NAC,
  password: "HASH-SECRETO",
  token: "tok-SECRETO",
  fcmToken: "fcm-SECRETO",
  mpPreapprovalId: "mp-SECRETO",
  cvArchivo: "archivo-secreto.pdf",
  logo_archivo: "logo-secreto.png",
  texto: "x".repeat(2000),
});

const gestionFila = () => ({
  ...filaFalsa(),
  nombreApellido: "Juan Staff",
  fechaNacimiento: NAC,
  logo: { url: "/gestion/archivos/logo/1/9/abc", nombre: "logo-secreto.png" },
});

const depsFalsas = (): DatosDeps => ({
  filas: async () => [filaFalsa()],
  app: {
    dashboardStats: async () => ({
      users: { total: 10, active: 9 },
      mpPaying: { members: 3, mrrTotal: 9000 },
      pro: { total: 3, mpOverdue: 1 },
      revenue: { thisMonth: 100, latestPayments: [{ username: "ana", amount: 3000, email: EMAIL }], byMonth: [] },
      upcoming: { next7: 1, next30: 2, charges: [{ username: "ana" }] },
      birthdays: [{ username: "ana", phone: TEL, birthday: NAC }],
      subscriptions: { flowByMonth: [] },
      mercadoPago: { price: 3000 },
    }),
    metricasUso: async () => ({ dau: 5, usuarios: [filaFalsa()] }),
    usersSummary: async () => ({ total: 10, withPush: 4, withBirthday: 2 }),
    signupsByMonth: async () => [{ month: "2026-12", count: 1 }],
    usersByCountry: async () => [{ country: "AR", count: 9 }],
    whatsappBot: () => ({ snapshot: { bot: { state: "connected" }, stats: { total: 5 }, groupsTable: [{ name: "g", phone: TEL }] }, receivedAt: Date.now(), uptime: {} }),
  },
  gestion: {
    staff: async () => [gestionFila()],
    areas: async () => [gestionFila()],
    empresas: async () => [gestionFila()],
    pasantes: async () => [gestionFila()],
    pasantias: async () => [gestionFila()],
    publicaciones: async () => [gestionFila()],
    catalogo: async () => [gestionFila()],
    dashboard: async () => ({ eventos: 1, staff: [gestionFila()] }),
  },
  eventos: {
    listar: async () => [{ id: "e1", title: "Charla", startDate: "2026-12-30", origen: "app", permisos: { borrar: true }, staff: [gestionFila()] }],
    detalle: async () => ({ id: "e1", title: "Charla", permisos: { borrar: true }, staff: [gestionFila()] }),
    calendario: async () => ({ cumpleanos: [{ nombre: "Juan", fecha: "2026-12-01", anios: 40, nacio: NAC }] }),
  },
  ucday: {
    ediciones: async () => [{ id: 3, nombre: "Underc0de Day 2026", anio: 2026 }],
    listar: async () => [filaFalsa()],
    tareas: async () => [{ id: 1, titulo: "Tarea", descripcion: "d" }],
    dashboard: async () => ({ resumen: { empresas: 1 } }),
    comparativo: async () => ({ ediciones: [{ anio: 2026 }] }),
  },
});

const datos = mcpHerramientasDatos(depsFalsas());
const vacio = { type: "object" as const, properties: {}, required: [], additionalProperties: false as const };
/** Dos de Intelligence con nombres reales (toman los permisos de su página de PAGINAS_INTEL). */
const herramientas: Herramientas = unirHerramientas(
  {
    forum_get_top_topics: { descripcion: "Intel", esquema: vacio, escribe: false, fn: async () => ({ ok: 1 }) },
    content_update_draft: { descripcion: "Intel escritura", esquema: vacio, escribe: true, fn: async () => ({ ok: 1 }) },
  },
  datos,
);

/** Token de una cuenta del panel: Admin, o con su lista de permisos (separados por coma). */
const cuenta = (permisos: string | null, rol = "Editor", escritura = false): TokenFila => ({
  id: 1,
  nombre: "t",
  prefijo: "u0i_xxxxxxxx",
  permite_escritura: escritura,
  creado_por: "x",
  creado_por_admin_id: 7,
  creado_en: new Date(),
  ultimo_uso: null,
  revocado_en: null,
  admin_id: 7,
  admin_status: true,
  admin_rol: rol,
  admin_permisos: permisos,
});
const ADMIN = cuenta(null, "Admin");

const auditadas: string[] = [];
const deps = {
  llamadasUltimoMinuto: async () => 0,
  auditar: async (_a: IntelActor, accion: string, detalle?: string) => {
    auditadas.push(`${accion} ${detalle ?? ""}`);
  },
} as unknown as McpDeps;
const actor: IntelActor = { id: null, usuario: "mcp:1:t" };

const llamar = (t: TokenFila, name: string, args: Record<string, unknown> = {}) =>
  mcpProcesar({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, { token: t, actor, herramientas, deps }) as Promise<any>;
const listar = async (t: TokenFila): Promise<string[]> =>
  ((await mcpProcesar({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: t, actor, herramientas, deps })) as any).result.tools.map((x: any) => x.name);

/** Argumentos mínimos para que cada herramienta corra. */
const ARGS: Record<string, Record<string, unknown>> = {
  app_usuario_perfil: { id: 1 },
  app_sorteo_detalle: { id: "11111111-2222-3333-4444-555555555555" },
  eventos_detalle: { id: "11111111-2222-3333-4444-555555555555" },
  gestion_listar: { entidad: "staff" },
  eventos_calendario: {},
  ucday_listar: { entidad: "asistentes" },
};

const NOMBRES_DATOS = Object.keys(datos);
const permisosLista = (n: string): string[] => {
  const p = herramientas[n].permisos;
  return p === "datos" || p === undefined ? [] : [...p];
};

/**
 * Rutas del panel que muestran los mismos datos que cada herramienta de datos (las que usa la
 * página). Un permiso que habilita la herramienta tiene que abrir alguna de esas rutas en
 * panelRoutePermissions.ts: así un token nunca ve más que su cuenta en el panel.
 */
const RUTAS_PANEL: Record<string, Array<[string, string]>> = {
  app_usuarios_buscar: [["GET", "/users"]],
  app_usuario_perfil: [["GET", "/users/5"]],
  app_usuarios_estadisticas: [["GET", "/users"], ["GET", "/admin/dashboard/stats"], ["GET", "/admin/dashboard/metrics"]],
  app_dashboard: [["GET", "/admin/dashboard/stats"]],
  app_metricas_uso: [["GET", "/admin/dashboard/metrics"]],
  app_suscripciones: [["GET", "/admin/dashboard/stats"]],
  app_pagos: [["GET", "/users"], ["GET", "/users/5"]],
  app_cumpleanios: [["GET", "/admin/users/birthdays"]],
  app_feed_posts: [["GET", "/feed/admin/posts"]],
  app_feed_moderacion: [["GET", "/feed/admin/reports"]],
  app_notificaciones: [["GET", "/notifications"]],
  app_campanias_email: [["GET", "/email-campaigns"]],
  // Comercios y categorías: el GET es público; la página del panel es la de administrarlos.
  app_comercios: [["POST", "/commerces"]],
  app_categorias: [["POST", "/categories"], ["POST", "/commerces"]],
  app_sorteos: [["GET", "/admin/raffles"]],
  app_sorteo_detalle: [["GET", "/admin/raffles/5"]],
  app_bingo: [["GET", "/admin/bingo-events"]],
  app_retos: [],
  app_gamificacion: [["GET", "/admin/dashboard/metrics"]],
  app_referidos: [["GET", "/admin/dashboard/metrics"]],
  app_whatsapp_bot: [["GET", "/admin/whatsapp-bot/stats"]],
  app_foro_vinculos: [["GET", "/admin/members/forum-members/5"]],
  gestion_dashboard: [["GET", "/gestion/dashboard"]],
  gestion_listar: GESTION_ENTIDADES.map((e) => ["GET", `/gestion/${e.replace(/_/g, "-")}`] as [string, string]),
  eventos_listar: [["GET", "/admin/events"], ["GET", "/gestion/eventos"]],
  eventos_detalle: [["GET", "/admin/events/5"], ["GET", "/gestion/eventos/5"]],
  eventos_calendario: [["GET", "/gestion/calendario"]],
  ucday_ediciones: [["GET", "/ucday/ediciones"]],
  ucday_listar: [["GET", "/ucday/ediciones/5/datos/asistentes"]],
  ucday_dashboard: [["GET", "/ucday/ediciones/5/dashboard"]],
  ucday_comparativo: [["GET", "/ucday/comparativo"]],
};
const abre = (perm: string, rutas: Array<[string, string]>) =>
  rutas.some(([m, r]) => {
    const need = permissionsForRoute(m, `/api/v1${r}`);
    return Array.isArray(need) && need.includes(perm);
  });

test("hay herramientas de datos de cada área, todas de solo lectura y con prefijo", () => {
  for (const pre of ["app_", "gestion_", "eventos_", "ucday_"]) assert.ok(NOMBRES_DATOS.some((n) => n.startsWith(pre)), pre);
  assert.ok(NOMBRES_DATOS.includes("resumen_general"));
  assert.ok(NOMBRES_DATOS.includes("ucday_comparativo"));
  for (const [n, h] of Object.entries(datos)) {
    assert.equal(h.escribe, false, n);
    assert.equal(h.datos, true, n);
    assert.ok(/^(resumen_general|(app|gestion|eventos|ucday)_[a-z_]+)$/.test(n), n);
    if (n === "resumen_general") assert.equal(h.permisos, "datos");
    else for (const k of h.permisos as string[]) assert.ok(k === SOLO_ADMIN || PERMISOS_DATOS.includes(k), `${n} → ${k}`);
  }
});

test("ninguna herramienta de datos da más que el panel: cada permiso abre una ruta del panel con esos datos", () => {
  for (const n of NOMBRES_DATOS) {
    if (n === "resumen_general") continue;
    assert.ok(Object.prototype.hasOwnProperty.call(RUTAS_PANEL, n), `${n}: falta en RUTAS_PANEL`);
    const permisos = permisosLista(n);
    if (permisos.includes(SOLO_ADMIN)) {
      assert.deepEqual(permisos, [SOLO_ADMIN], `${n}: solo Admin, sin otros permisos`);
      continue;
    }
    for (const perm of permisos) assert.ok(abre(perm, RUTAS_PANEL[n]), `${n}: ${perm} no abre ninguna de sus rutas en el panel`);
    // Los datos personales, solo con un permiso cuya ruta los da.
    const pii = herramientas[n].piiCon!(ARGS[n] ?? {});
    for (const perm of pii) assert.ok(abre(perm, RUTAS_PANEL[n]), `${n}: datos personales con ${perm}, que no abre sus rutas`);
  }
  // Gestión: cada entidad, con su página o las que la leen en el panel (selectores).
  for (const e of GESTION_ENTIDADES) {
    const ruta: Array<[string, string]> = [["GET", `/gestion/${e.replace(/_/g, "-")}`]];
    for (const perm of lectoresGestion(e)) assert.ok(abre(perm, ruta), `gestion_listar ${e}: ${perm}`);
    assert.deepEqual(herramientas.gestion_listar.piiCon!({ entidad: e }), [permisoGestion(e)]);
  }
});

test("Intelligence: cada herramienta por página; las de escritura, solo con una página que hace esa acción", () => {
  const reales = mcpHerramientas();
  assert.deepEqual(Object.keys(reales).sort(), Object.keys(PAGINAS_INTEL).sort(), "toda herramienta de Intelligence tiene su página");
  for (const [n, paginas] of Object.entries(PAGINAS_INTEL)) {
    assert.ok(paginas.includes("intel-agentes"), n);
    for (const p of paginas) {
      assert.ok(PERMISSION_KEYS.includes(p) && p.startsWith("intel-"), `${n}: ${p}`);
      const sec = p.slice("intel-".length);
      const ruta = reales[n].escribe ? (sec === "agentes" ? `/gestion/intel/s/agentes/agente_ejecutar` : `/gestion/intel/s/${sec}/accion`) : `/gestion/intel/s/${sec}`;
      assert.ok(abre(p, [[reales[n].escribe ? "POST" : "GET", ruta]]), `${n}: ${p}`);
    }
  }
  // Las de escritura que en el panel hacen solo los agentes: solo intel-agentes (que solo da un Admin).
  for (const n of ["changes_start", "changes_add_action", "changes_submit", "recommendations_generate", "agents_run_start", "reports_add_analysis"]) {
    assert.deepEqual(PAGINAS_INTEL[n], ["intel-agentes"], n);
  }
});

test("cuenta sin páginas de datos: no ve ni llama ninguna herramienta de datos", async () => {
  const t = cuenta("intel-temas");
  const vistas = await listar(t);
  assert.ok(vistas.includes("forum_get_top_topics"));
  assert.ok(vistas.includes("resumen_general"), "resumen con lo de Intelligence");
  for (const n of NOMBRES_DATOS) {
    if (n === "resumen_general") continue;
    assert.ok(!vistas.includes(n), n);
    const r = await llamar(t, n, ARGS[n] ?? {});
    assert.equal(r.error?.code, -32003, n);
  }
  assert.ok(auditadas.some((a) => a.startsWith("mcp:app_dashboard rechazado: sin permiso dashboard")));
  assert.deepEqual(await listar(cuenta("")), [], "sin ningún permiso: nada");
});

test("escritura: solo con un token creado con escritura y con la página de esa acción", async () => {
  assert.ok(!(await listar(cuenta("intel-estudio"))).includes("content_update_draft"));
  assert.equal((await llamar(cuenta("intel-estudio"), "content_update_draft")).error?.message, "Este token es de solo lectura.");
  assert.ok((await listar(cuenta("intel-estudio", "Editor", true))).includes("content_update_draft"));
  assert.ok(!(await listar(cuenta("intel-temas,usuarios", "Editor", true))).includes("content_update_draft"));
  assert.equal((await llamar(cuenta("intel-temas", "Editor", true), "content_update_draft")).error?.code, -32003);
  assert.ok((await listar(cuenta(null, "Admin", true))).includes("content_update_draft"));
  // Ninguna herramienta de datos escribe.
  for (const n of NOMBRES_DATOS) assert.equal(herramientas[n].escribe, false);
});

for (const n of NOMBRES_DATOS) {
  test(`${n}: visible solo con su permiso, datos personales como en el panel, secretos nunca`, async () => {
    const h = herramientas[n];
    const permisos = permisosLista(n);
    const args = ARGS[n] ?? {};
    const todosMenos = (fuera: string[]) => PERMISSION_KEYS.filter((k) => !fuera.includes(k)).join(",");

    if (n !== "resumen_general") {
      // Con todos los permisos del panel menos los suyos (sin ser Admin): ni se ve ni se llama.
      const fuera = n === "gestion_listar" ? permisos : permisos;
      const sin = cuenta(todosMenos(fuera));
      assert.ok(!(await listar(sin)).includes(n));
      assert.equal((await llamar(sin, n, args)).error?.code, -32003);
    }

    // Con cada uno de sus permisos (solo ese), salvo los de Admin.
    const solos = n === "resumen_general" ? ["dashboard", "gestion-staff", "ucday", "intel-plan"] : permisos.filter((p) => p !== SOLO_ADMIN);
    for (const perm of solos) {
      const t = cuenta(perm === "eventos" && n === "eventos_detalle" ? "eventos-gestion" : perm);
      const a = n === "gestion_listar" ? { entidad: perm.slice("gestion-".length).replace(/-/g, "_") } : args;
      assert.ok((await listar(t)).includes(n), `${n} con ${perm}`);
      const r = await llamar(t, n, a);
      assert.equal(r.error, undefined, JSON.stringify(r.error));
      assert.equal(r.result.isError, false, r.result.content?.[0]?.text);
      const txt = r.result.content[0].text as string;
      for (const sec of SECRETOS) assert.ok(!txt.includes(sec), `${n} filtra ${sec}`);
      const pii = verPii(h, a, permisosDeCuenta({ rol: "Editor", permisos: t.admin_permisos }));
      assert.equal(r.result.structuredContent._pii, pii, `${n} con ${perm}`);
      if (!pii) for (const x of [EMAIL, TEL, NAC]) assert.ok(!txt.includes(x), `${n} con ${perm} muestra ${x}`);
      assert.ok(!/"x{501,}"/.test(txt), "texto sin recortar");
      assert.ok(String(r.result.structuredContent._aviso).includes("DATOS"));
    }

    // Admin: la ve siempre; secretos nunca.
    const r = await llamar(ADMIN, n, args);
    assert.equal(r.result?.isError, false, JSON.stringify(r.error ?? r.result?.content));
    for (const sec of SECRETOS) assert.ok(!r.result.content[0].text.includes(sec), `${n} filtra ${sec}`);
  });
}

test("datos personales: los muestra la cuenta que los ve en esa página del panel", async () => {
  for (const [n, perm, args] of [
    ["app_usuarios_buscar", "usuarios", {}],
    ["app_cumpleanios", "cumpleanos", {}],
    ["gestion_listar", "gestion-staff", { entidad: "staff" }],
    ["ucday_listar", "ucday", { entidad: "asistentes" }],
  ] as const) {
    const txt = (await llamar(cuenta(perm), n, args)).result.content[0].text as string;
    assert.ok(txt.includes(EMAIL) || txt.includes(TEL), n);
  }
  // Áreas lee el staff (selector del panel), pero la página que muestra sus contactos es Staff.
  const areas = await llamar(cuenta("gestion-areas"), "gestion_listar", { entidad: "staff" });
  assert.equal(areas.result.structuredContent._pii, false);
  assert.ok(areas.result.content[0].text.includes(OCULTO));
  assert.equal((await llamar(cuenta("gestion-areas"), "gestion_listar", { entidad: "empresas" })).result.isError, true);
  // Páginas que no muestran datos personales: enmascarados aunque sea Admin.
  assert.equal((await llamar(ADMIN, "app_metricas_uso")).result.structuredContent._pii, false);
  assert.equal((await llamar(ADMIN, "app_whatsapp_bot")).result.structuredContent._pii, false);
  // Eventos: con solo "eventos", sin datos internos ni personales.
  assert.equal((await llamar(cuenta("eventos"), "eventos_listar")).result.structuredContent._pii, false);
});

test("app_dashboard: los últimos pagos y cobros, como el Dashboard del panel", async () => {
  const s = (await llamar(cuenta("dashboard"), "app_dashboard")).result.structuredContent;
  assert.equal(s.revenue.latestPayments.length, 1);
  assert.equal(s.birthdays[0].phone, TEL);
  assert.equal(s.pagan_mercado_pago.members, 3);
});

test("buscar por email o teléfono solo donde la cuenta ve esos datos", async () => {
  assert.equal((await llamar(cuenta("usuarios"), "app_usuarios_buscar", { q: "ana@ejemplo.com" })).result.isError, false);
  const r = await llamar(cuenta("gestion-areas"), "gestion_listar", { entidad: "staff", q: "ana@ejemplo.com" });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /donde tu cuenta ve esos datos/);
  assert.throws(() => qSeguro("gestion@x.com", false));
  assert.equal(qSeguro("  ana ", false), "ana");
});

test("límite: por defecto 50, máximo 500", async () => {
  const t = cuenta("gestion-staff");
  assert.equal((await llamar(t, "gestion_listar", { entidad: "staff", limite: 501 })).result.isError, true);
  assert.equal((await llamar(t, "gestion_listar", { entidad: "staff" })).result.structuredContent.limite, 50);
});

test("resumen_general: solo las secciones de los permisos de la cuenta", async () => {
  const s = (await llamar(cuenta("gestion-staff"), "resumen_general")).result.structuredContent;
  assert.ok(s.gestion?.staff);
  assert.equal(s.gestion.empresas, undefined);
  for (const k of ["app", "ucday", "intel", "eventos"]) assert.equal(s[k], undefined, k);
  const i = (await llamar(cuenta("intel-estudio"), "resumen_general")).result.structuredContent;
  assert.deepEqual(Object.keys(i.intel), ["borradores"]);
  const todo = (await llamar(ADMIN, "resumen_general")).result.structuredContent;
  for (const k of ["intel", "app", "gestion", "eventos", "ucday"]) assert.ok(todo[k], k);
  assert.deepEqual(Object.keys(todo.intel).sort(), ["borradores", "oportunidades", "recomendaciones"]);
});

test("búsqueda sin ver datos personales no mira teléfonos ni emails (no sirve de oráculo)", async () => {
  const sin = (await llamar(cuenta("gestion-areas"), "gestion_listar", { entidad: "staff", q: "55554" })).result.structuredContent;
  assert.equal(sin.total, 0);
  const con = (await llamar(cuenta("gestion-staff"), "gestion_listar", { entidad: "staff", q: "55554" })).result.structuredContent;
  assert.equal(con.total, 1);
  const nombre = (await llamar(cuenta("gestion-areas"), "gestion_listar", { entidad: "staff", q: "juan" })).result.structuredContent;
  assert.equal(nombre.total, 1);
  assert.equal(buscarEnFilas([{ nota: "llamar al 11 5544-3322" }], "5544", false).length, 0);
  assert.equal(buscarEnFilas([{ nota: "llamar al 11 5544-3322" }], "5544", true).length, 1);
  assert.equal(buscarEnFilas([{ cvArchivo: "abc.pdf", cv: { nombre: "cv-juan.pdf" } }], "juan", true).length, 0);
});

test("eventos: sin eventos-gestion solo los publicados y sin datos internos", async () => {
  assert.equal((await llamar(cuenta("eventos"), "eventos_listar")).result.structuredContent.total, 0); // el falso no está publicado
  const g = (await llamar(cuenta("eventos-gestion"), "eventos_listar")).result.structuredContent;
  assert.equal(g.total, 1);
  assert.ok(Array.isArray(g.filas[0].staff));
  assert.equal((await llamar(cuenta("eventos"), "eventos_detalle", { id: "11111111-2222-3333-4444-555555555555" })).result.isError, true);
});

test("sin ver datos personales se tapan emails y teléfonos dentro de textos libres", () => {
  const s = sanitizar({ nota: "llamar al +54 9 11 5555-4444 o escribir a pepe@x.com", id: "fe1107f0-368a-45c5-a963-68d552fc6b8e", f: "2026-12-25T01:18:18.396Z", wa: "5491155554444@s.whatsapp.net" }, { pii: false });
  assert.equal(s.nota, "llamar al ••• o escribir a •••");
  assert.equal(s.id, "fe1107f0-368a-45c5-a963-68d552fc6b8e");
  assert.equal(s.f, "2026-12-25T01:18:18.396Z");
  assert.equal(s.wa, "•••");
  assert.equal(sanitizar({ nota: "pepe@x.com" }, { pii: true }).nota, "pepe@x.com");
  assert.equal(sanitizar({ importe: "1500000.00", n: "12345678" }, { pii: false }).importe, "1500000.00");
});

test("una cuenta que no es Admin nunca ve más que en el panel (matriz: plantillas y permisos sueltos)", async () => {
  const casos: Array<string | null> = [...PERMISSION_KEYS, "usuarios,ucday", "gestion-areas,eventos", ""];
  for (const permisos of casos) {
    const t = cuenta(permisos, "GestionAdmin");
    const p = permisosDeCuenta({ rol: "GestionAdmin", permisos });
    for (const n of await listar(t)) {
      if (n === "resumen_general") continue;
      const ok = permisosLista(n).some((k) => k !== SOLO_ADMIN && p.claves.has(k));
      assert.ok(ok, `${permisos}: ve ${n} sin su permiso`);
      if (RUTAS_PANEL[n]) assert.ok(permisosLista(n).some((k) => p.claves.has(k) && abre(k, RUTAS_PANEL[n])), `${permisos}: ${n}`);
    }
  }
  // Plantillas de antes (permisos NULL): GestionAdmin no ve nada de la app.
  const ga = await listar(cuenta(null, "GestionAdmin"));
  assert.ok(!ga.some((n) => n.startsWith("app_")));
  assert.ok(ga.includes("gestion_listar") && ga.includes("forum_get_top_topics"));
  const ucday = await listar(cuenta(null, "UcDay"));
  assert.deepEqual(ucday.filter((n) => !n.startsWith("ucday_")), ["resumen_general"]);
});

test("puedeUsar y verPii: alcanza un permiso; SOLO_ADMIN; datos; sin permisos de la cuenta, nada", async () => {
  const p = (permisos: string) => permisosDeCuenta({ rol: "Editor", permisos });
  assert.equal(puedeUsar({ permisos: ["usuarios", "dashboard"] }, p("dashboard")), true);
  assert.equal(puedeUsar({ permisos: ["usuarios"] }, p("dashboard")), false);
  assert.equal(puedeUsar({ permisos: [SOLO_ADMIN] }, p(PERMISSION_KEYS.join(","))), false);
  assert.equal(puedeUsar({ permisos: [SOLO_ADMIN] }, permisosDeCuenta({ rol: "Admin" })), true);
  assert.equal(puedeUsar({ permisos: "datos" }, p("")), false);
  assert.equal(puedeUsar({}, p("intel-temas"), "forum_get_top_topics"), true);
  assert.equal(puedeUsar({}, p("intel-temas"), "herramienta_nueva"), false, "sin página: solo Admin");
  assert.equal(verPii({ piiCon: () => [] }, {}, permisosDeCuenta({ rol: "Admin" })), false);
  // La función de la herramienta, llamada directo sin permisos, no devuelve nada.
  await assert.rejects(datos.app_usuarios_buscar.fn({}, { agente: "x", actor }), /no tiene permiso/);
});

test("sanitizar: claves prohibidas, archivos, pii, recorte y profundidad", () => {
  const s = sanitizar(
    {
      password: "x",
      hash: "x",
      token: "x",
      apiKey: "x",
      mpPaymentId: "x",
      mercadopago_email: "x",
      originalTransactionId: "x",
      idNumber: "x",
      cvArchivo: "x",
      logo_archivo: "x",
      logo_nombre: "x",
      legacyId: 9,
      ip: "1.2.3.4",
      logo: { url: "/x", nombre: "y" },
      cv: null,
      email: "a@b.c",
      telefono: "",
      fechaNacimiento: "1990-01-01",
      nombre: "a".repeat(600),
      anidado: { forumEmail: "f@x", contacto: "c", ok: 1 },
      fecha: new Date("2026-01-01T00:00:00Z"),
    },
    { pii: false },
  );
  for (const k of ["password", "hash", "token", "apiKey", "mpPaymentId", "mercadopago_email", "originalTransactionId", "idNumber", "cvArchivo", "logo_archivo", "logo_nombre", "legacyId", "ip"]) {
    assert.equal(k in s, false, k);
  }
  assert.equal(s.logo, true);
  assert.equal(s.cv, false);
  assert.equal(s.email, OCULTO);
  assert.equal(s.telefono, null);
  assert.equal(s.fechaNacimiento, OCULTO);
  assert.equal(Array.from(String(s.nombre)).length, 501);
  assert.deepEqual(s.anidado, { forumEmail: OCULTO, contacto: OCULTO, ok: 1 });
  assert.equal(s.fecha, "2026-01-01T00:00:00.000Z");
  assert.equal(s._pii, false);
  const p = sanitizar({ email: "a@b.c", password: "x" }, { pii: true });
  assert.equal(p.email, "a@b.c");
  assert.equal("password" in p, false);
});
