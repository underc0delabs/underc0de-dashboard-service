import assert from "node:assert/strict";
import test from "node:test";
import type { IntelActor } from "../../auditoria.js";
import { ALCANCES, PERMISOS_DATOS, alcancesDeCuenta, alcancesEfectivos, parseAlcances, serializarAlcances, type Alcance } from "../alcances.js";
import { mcpProcesar, unirHerramientas, type McpDeps } from "../McpRoutes.js";
import type { Herramientas } from "../herramientas.js";
import type { TokenFila } from "../tokens.js";
import { mcpHerramientasDatos, puedeUsar } from "./index.js";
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
const herramientas: Herramientas = unirHerramientas(
  {
    forum_falso: {
      descripcion: "Intel",
      esquema: { type: "object", properties: {}, required: [], additionalProperties: false },
      escribe: false,
      fn: async () => ({ ok: 1 }),
    },
    escribe_falso: {
      descripcion: "Intel escritura",
      esquema: { type: "object", properties: {}, required: [], additionalProperties: false },
      escribe: true,
      fn: async () => ({ ok: 1 }),
    },
  },
  datos,
);

const token = (alcances: Alcance[], rol = "Admin", escritura = false, permisos: string | null = null): TokenFila => ({
  id: 1,
  nombre: "t",
  prefijo: "u0i_xxxxxxxx",
  permite_escritura: escritura,
  alcances,
  creado_por: "admin",
  creado_por_admin_id: 7,
  creado_en: new Date(),
  ultimo_uso: null,
  revocado_en: null,
  admin_id: 7,
  admin_status: true,
  admin_rol: rol,
  admin_permisos: permisos,
});

const auditadas: string[] = [];
const deps = {
  llamadasUltimoMinuto: async () => 0,
  auditar: async (_a: IntelActor, accion: string, detalle?: string) => {
    auditadas.push(`${accion} ${detalle ?? ""}`);
  },
} as unknown as McpDeps;
const actor: IntelActor = { id: null, usuario: "mcp:t" };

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
  ucday_listar: { entidad: "empresas" },
};

const NOMBRES_DATOS = Object.keys(datos);

test("hay herramientas de datos de cada área, todas de solo lectura y con prefijo", () => {
  for (const pre of ["app_", "gestion_", "eventos_", "ucday_"]) assert.ok(NOMBRES_DATOS.some((n) => n.startsWith(pre)), pre);
  assert.ok(NOMBRES_DATOS.includes("resumen_general"));
  assert.ok(NOMBRES_DATOS.includes("ucday_comparativo"));
  for (const [n, h] of Object.entries(datos)) {
    assert.equal(h.escribe, false, n);
    assert.ok(/^(resumen_general|(app|gestion|eventos|ucday)_[a-z_]+)$/.test(n), n);
    const p = h.permisos;
    assert.ok(p !== undefined, n);
    if (n === "resumen_general") assert.equal(p, "datos");
    else for (const k of p as string[]) assert.ok((PERMISOS_DATOS as readonly string[]).includes(k), `${n} → ${k}`);
  }
});

test("token viejo (solo intel): no ve ni llama ninguna herramienta de datos", async () => {
  const t = token(["intel"]);
  const vistas = await listar(t);
  assert.ok(vistas.includes("forum_falso"));
  for (const n of NOMBRES_DATOS) {
    assert.ok(!vistas.includes(n), n);
    const r = await llamar(t, n, ARGS[n] ?? {});
    assert.equal(r.error?.code, -32003, n);
  }
  assert.ok(auditadas.some((a) => a.startsWith("mcp:app_dashboard rechazado: sin alcance dashboard")));
});

test("token sin intel no ve las de Intelligence; la escritura exige intel y ningún dato", async () => {
  const t = token(["usuarios"], "Admin", true);
  const vistas = await listar(t);
  assert.ok(!vistas.includes("forum_falso"));
  assert.ok(!vistas.includes("escribe_falso"));
  assert.equal((await llamar(t, "forum_falso")).error?.code, -32003);
  assert.equal((await llamar(t, "escribe_falso")).error?.code, -32003);
  assert.ok((await listar(token(["intel"], "Admin", true))).includes("escribe_falso"));
  // intel + datos (o pii) con permite_escritura: igual no escribe.
  assert.ok(!(await listar(token(["intel", "usuarios"], "Admin", true))).includes("escribe_falso"));
  assert.ok(!(await listar(token(["intel", "pii"], "Admin", true))).includes("escribe_falso"));
});

/** Alcances mínimos para cada herramienta (su primer permiso + lo que pide la llamada). */
const necesarios = (n: string): Alcance[] => {
  const p = datos[n].permisos;
  if (p === "datos" || p === undefined) return ["dashboard"];
  if (n === "gestion_listar") return ["gestion-staff"];
  if (n === "eventos_listar" || n === "eventos_detalle") return ["eventos-gestion"];
  return [p[0]];
};

for (const n of NOMBRES_DATOS) {
  test(`${n}: alcance, pii enmascarado y secretos nunca`, async () => {
    const h = datos[n];
    const propios = necesarios(n);
    const p = h.permisos;

    // Sin sus permisos (con todos los demás, incluso pii): no se ve ni se puede llamar.
    if (p !== "datos" && p !== undefined) {
      const sin = token(ALCANCES.filter((a) => !p.includes(a)));
      assert.ok(!(await listar(sin)).includes(n));
      const r = await llamar(sin, n, ARGS[n] ?? {});
      assert.equal(r.error?.code, -32003);
    }

    // Con su permiso y sin pii.
    const sinPii = token(propios);
    if (h.requierePii) {
      assert.ok(!(await listar(sinPii)).includes(n));
      const r = await llamar(sinPii, n, ARGS[n] ?? {});
      assert.equal(r.error?.code, -32003);
      assert.match(r.error.message, /pii/);
    } else {
      assert.ok((await listar(sinPii)).includes(n));
      const r = await llamar(sinPii, n, ARGS[n] ?? {});
      assert.equal(r.error, undefined, JSON.stringify(r.error));
      assert.equal(r.result.isError, false, r.result.content?.[0]?.text);
      const txt = r.result.content[0].text as string;
      for (const s of [EMAIL, TEL, NAC, ...SECRETOS]) assert.ok(!txt.includes(s), `${n} filtra ${s}`);
      assert.equal(r.result.structuredContent._pii, false);
      assert.ok(String(r.result.structuredContent._aviso).includes("DATOS"));
    }

    // Con pii: los secretos siguen sin salir.
    const r = await llamar(token([...propios, "pii"]), n, ARGS[n] ?? {});
    assert.equal(r.result?.isError, false, JSON.stringify(r.error ?? r.result?.content));
    const txt = r.result.content[0].text as string;
    for (const s of SECRETOS) assert.ok(!txt.includes(s), `${n} filtra ${s}`);
    assert.ok(!/"x{501,}"/.test(txt), "texto sin recortar");
  });
}

test("con pii los datos personales sí salen (usuarios, gestión, ucday)", async () => {
  for (const [n, area, args] of [
    ["app_usuarios_buscar", "usuarios", {}],
    ["gestion_listar", "gestion-staff", { entidad: "staff" }],
    ["ucday_listar", "ucday", { entidad: "asistentes" }],
  ] as const) {
    const r = await llamar(token([area, "pii"]), n, args);
    const txt = r.result.content[0].text as string;
    assert.ok(txt.includes(EMAIL) && txt.includes(TEL), n);
    const r2 = await llamar(token([area]), n, args);
    assert.ok(r2.result.content[0].text.includes(OCULTO), n);
  }
});

test("app_dashboard sin pii no trae últimos pagos ni cobros; con pii sí", async () => {
  const sin = (await llamar(token(["dashboard"]), "app_dashboard")).result.structuredContent;
  assert.equal(sin.revenue.latestPayments, undefined);
  assert.equal(sin.upcoming.charges, undefined);
  assert.equal(sin.pagan_mercado_pago.members, 3);
  assert.equal(sin.birthdays[0].phone, OCULTO);
  const con = (await llamar(token(["dashboard", "pii"]), "app_dashboard")).result.structuredContent;
  assert.equal(con.revenue.latestPayments.length, 1);
  assert.equal(con.birthdays[0].phone, TEL);
});

test("buscar por email o teléfono sin pii se rechaza", async () => {
  const r = await llamar(token(["usuarios"]), "app_usuarios_buscar", { q: "ana@ejemplo.com" });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /pii/);
  assert.equal((await llamar(token(["usuarios"]), "app_usuarios_buscar", { q: "1155554444" })).result.isError, true);
  assert.equal((await llamar(token(["usuarios", "pii"]), "app_usuarios_buscar", { q: "ana@ejemplo.com" })).result.isError, false);
  assert.throws(() => qSeguro("gestion@x.com", false));
  assert.equal(qSeguro("  ana ", false), "ana");
});

test("límite: por defecto 50, máximo 500", async () => {
  const r = await llamar(token(["gestion-staff"]), "gestion_listar", { entidad: "staff", limite: 501 });
  assert.equal(r.result.isError, true);
  const ok = (await llamar(token(["gestion-staff"]), "gestion_listar", { entidad: "staff" })).result.structuredContent;
  assert.equal(ok.limite, 50);
});

test("resumen_general: solo las secciones de los alcances del token", async () => {
  const s = (await llamar(token(["gestion-staff"]), "resumen_general")).result.structuredContent;
  assert.ok(s.gestion?.staff);
  assert.equal(s.gestion.empresas, undefined);
  assert.equal(s.app, undefined);
  assert.equal(s.ucday, undefined);
  assert.equal(s.intel, undefined);
  const todo = (await llamar(token(["intel", "dashboard", "gestion-staff", "eventos", "ucday"]), "resumen_general")).result.structuredContent;
  for (const k of ["intel", "app", "gestion", "eventos", "ucday"]) assert.ok(todo[k], k);
  // Solo pii o solo intel (sin secciones de datos): no lo ve.
  assert.ok(!(await listar(token(["pii"]))).includes("resumen_general"));
  assert.ok(!(await listar(token(["intel", "pii"]))).includes("resumen_general"));
});

test("gestion_listar: cada entidad exige su permiso gestion-*", async () => {
  const t = token(["gestion-staff"]);
  assert.equal((await llamar(t, "gestion_listar", { entidad: "staff" })).result.isError, false);
  const r = await llamar(t, "gestion_listar", { entidad: "empresas" });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /gestion-empresas/);
  assert.equal((await llamar(token(["gestion-tipos-donacion"]), "gestion_listar", { entidad: "tipos_donacion" })).result.isError, false);
});

test("búsqueda sin pii no mira teléfonos ni emails (no sirve de oráculo)", async () => {
  const sin = (await llamar(token(["gestion-staff"]), "gestion_listar", { entidad: "staff", q: "55554" })).result.structuredContent;
  assert.equal(sin.total, 0);
  const sin2 = (await llamar(token(["ucday"]), "ucday_listar", { entidad: "staff", q: "secreta" })).result.structuredContent;
  assert.equal(sin2.total, 0);
  const con = (await llamar(token(["gestion-staff", "pii"]), "gestion_listar", { entidad: "staff", q: "55554" })).result.structuredContent;
  assert.equal(con.total, 1);
  const nombre = (await llamar(token(["gestion-staff"]), "gestion_listar", { entidad: "staff", q: "juan" })).result.structuredContent;
  assert.equal(nombre.total, 1);
  // Un teléfono escrito en un texto libre tampoco sirve de oráculo sin pii; los archivos nunca.
  assert.equal(buscarEnFilas([{ nota: "llamar al 11 5544-3322" }], "5544", false).length, 0);
  assert.equal(buscarEnFilas([{ nota: "llamar al 11 5544-3322" }], "5544", true).length, 1);
  assert.equal(buscarEnFilas([{ cvArchivo: "abc.pdf", cv: { nombre: "cv-juan.pdf" } }], "juan", true).length, 0);
});

test("eventos: sin eventos-gestion solo los publicados y sin datos internos", async () => {
  const s = (await llamar(token(["eventos"]), "eventos_listar")).result.structuredContent;
  assert.equal(s.total, 0); // el evento falso no está publicado en la app
  const g = (await llamar(token(["eventos-gestion"]), "eventos_listar")).result.structuredContent;
  assert.equal(g.total, 1);
  assert.ok(Array.isArray(g.filas[0].staff));
  assert.equal((await llamar(token(["eventos"]), "eventos_detalle", { id: "11111111-2222-3333-4444-555555555555" })).result.isError, true);
});

test("sin pii se tapan emails y teléfonos dentro de textos libres", () => {
  const s = sanitizar({ nota: "llamar al +54 9 11 5555-4444 o escribir a pepe@x.com", id: "fe1107f0-368a-45c5-a963-68d552fc6b8e", f: "2026-12-25T01:18:18.396Z", wa: "5491155554444@s.whatsapp.net" }, { pii: false });
  assert.equal(s.nota, "llamar al ••• o escribir a •••");
  assert.equal(s.id, "fe1107f0-368a-45c5-a963-68d552fc6b8e");
  assert.equal(s.f, "2026-12-25T01:18:18.396Z");
  assert.equal(s.wa, "•••");
  assert.equal(sanitizar({ nota: "pepe@x.com" }, { pii: true }).nota, "pepe@x.com");
  assert.equal(sanitizar({ importe: "1500000.00", n: "12345678" }, { pii: false }).importe, "1500000.00");
});

test("alcances: los permisos actuales de la cuenta creadora recortan los del token", async () => {
  assert.deepEqual(parseAlcances("usuarios, intel,foo,USUARIOS,pii"), ["intel", "usuarios", "pii"]);
  assert.equal(serializarAlcances(["ucday", "intel"]), "intel,ucday");
  // GestionAdmin (plantilla): gestión, eventos internos e intel; nunca app ni pii.
  const ga = alcancesDeCuenta({ rol: "GestionAdmin" });
  assert.ok(ga.has("gestion-staff") && ga.has("eventos-gestion") && ga.has("intel"));
  assert.ok(!ga.has("usuarios") && !ga.has("ucday") && !ga.has("pii"));
  // Lista propia de permisos: manda la lista; accesoUcday solo suma sin lista.
  assert.deepEqual([...alcancesEfectivos("intel,usuarios,ucday,pii", { rol: "Editor", permisos: "usuarios" })], ["intel", "usuarios"]);
  assert.ok(alcancesEfectivos("ucday", { rol: "GestionAdmin", accesoUcday: true }).has("ucday"));
  assert.equal(alcancesDeCuenta({ rol: "Admin" }).size, ALCANCES.length);
  // Token con usuarios creado por alguien que hoy no tiene ese permiso: ya no ve esas herramientas.
  const t = token(["intel", "usuarios", "gestion-staff"], "GestionAdmin");
  const vistas = await listar(t);
  assert.ok(!vistas.includes("app_usuarios_buscar"));
  assert.ok(vistas.includes("gestion_listar"));
  assert.equal((await llamar(t, "app_usuarios_buscar")).error?.code, -32003);
  // Con permisos propios que incluyen usuarios: sí.
  const t2 = token(["usuarios"], "GestionAdmin", false, "usuarios");
  assert.ok((await listar(t2)).includes("app_usuarios_buscar"));
});

test("puedeUsar: por defecto intel; cualquiera de los permisos; requierePii; datos", () => {
  assert.equal(puedeUsar({}, new Set<Alcance>(["intel"])), true);
  assert.equal(puedeUsar({}, new Set<Alcance>(["usuarios"])), false);
  assert.equal(puedeUsar({ permisos: ["usuarios", "dashboard"] }, new Set<Alcance>(["dashboard"])), true);
  assert.equal(puedeUsar({ permisos: ["dashboard"], requierePii: true }, new Set<Alcance>(["dashboard"])), false);
  assert.equal(puedeUsar({ permisos: ["dashboard"], requierePii: true }, new Set<Alcance>(["dashboard", "pii"])), true);
  assert.equal(puedeUsar({ permisos: "datos" }, new Set<Alcance>(["intel", "pii"])), false);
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
