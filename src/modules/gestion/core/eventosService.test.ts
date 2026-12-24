import assert from "node:assert/strict";
import test from "node:test";
import { cumpleEn, parseEventoInterno, parseEventoPublico, parseHora, parseMes } from "./domain/eventosInput.js";
import {
  GestionEventosService,
  grupoTipo,
  permisosDe,
  proximosCumples,
  sumarMeses,
  type DashboardRaw,
  type EventoRow,
  type EventoSave,
  type IGestionEventosRepository,
} from "./eventosService.js";
import { mapEvento, legacyPairs } from "./legacyImportE4.js";

const NOW = new Date("2026-12-24T15:00:00Z"); // 12:00 en Argentina
const ID = "11111111-1111-4111-8111-111111111111";

const row = (over: Partial<EventoRow> = {}): EventoRow => ({
  id: ID,
  title: "Ekoparty",
  eventType: "stand",
  description: null,
  startDate: "2027-01-10",
  endDate: null,
  startTime: null,
  endTime: null,
  place: null,
  modality: "presencial",
  notes: null,
  internalNotes: "interno",
  imageUrl: null,
  visibleInApp: false,
  origen: "gestion",
  staff: [],
  merchandising: [],
  speakers: [],
  ...over,
});

const fakeRepo = (initial: EventoRow | null = row()) => {
  let current = initial;
  const saves: Array<{ id: string | null; data: EventoSave }> = [];
  const deleted: string[] = [];
  const repo: IGestionEventosRepository = {
    listEventos: async () => (current ? [current] : []),
    getEvento: async (id) => (current && (id === current.id || id === "nuevo") ? current : null),
    async saveEvento(id, data) {
      saves.push({ id, data });
      if (id === null) {
        current = row({ id: "nuevo", visibleInApp: data.visibleInApp ?? false });
        return "nuevo";
      }
      return current ? current.id : null;
    },
    deleteEvento: async (id) => {
      deleted.push(id);
      return true;
    },
    existentes: async (_t, ids) => ids.filter((i) => i < 100),
    opciones: async () => ({ staff: [], merchandising: [], speakers: [] }),
    calendario: async () => ({ eventos: [], staff: [], publicaciones: [] }),
    dashboard: async () => ({}) as DashboardRaw,
  };
  return { repo, saves, deleted };
};

const images: string[] = [];
const svc = (repo: IGestionEventosRepository) =>
  GestionEventosService(repo, {
    guardarImagen: async (f) => {
      images.push(f.originalname);
      return "/uploads/events/x.png";
    },
    now: () => NOW,
  });

const BODY = {
  title: "Ekoparty",
  eventType: "stand",
  startDate: "2027-01-10",
  endDate: "2027-01-12",
  startTime: "10:00",
  endTime: "09:00",
  modality: "presencial",
  internalNotes: "Llevar banner",
  staffIds: ["1", "2", "2"],
  merchandisingIds: "3,4",
  speakerIds: ["5"],
};

/* ---------- Validación ---------- */

test("parseEventoPublico: reglas de eventos.php", () => {
  const p = parseEventoPublico(BODY);
  assert.equal(p.endTime, "09:00"); // distinto día: la hora de fin puede ser menor
  assert.throws(() => parseEventoPublico({ ...BODY, endDate: "" }), /La hora de fin no puede ser anterior/);
  assert.throws(() => parseEventoPublico({ ...BODY, title: "" }), /título del evento es obligatorio/);
  assert.throws(() => parseEventoPublico({ ...BODY, eventType: "charla" }), /Elegí el tipo/); // en la app es "talk"
  assert.throws(() => parseEventoPublico({ ...BODY, startDate: "" }), /fecha de inicio es obligatoria/);
  assert.throws(() => parseEventoPublico({ ...BODY, endDate: "2027-01-01" }), /fecha de fin no puede ser anterior/);
  assert.throws(() => parseEventoPublico({ ...BODY, modality: "remoto" }), /modalidad/);
  assert.throws(() => parseEventoPublico({ ...BODY, startTime: "25:00" }), (e: any) => e.code === "UC-GEV-001");
  assert.equal(parseEventoPublico({ ...BODY, modality: "" }).modality, "presencial");
});

test("parseEventoInterno: merch solo Stand, speakers solo Charla, ids limpios", () => {
  assert.deepEqual(parseEventoInterno(BODY, "stand"), { internalNotes: "Llevar banner", staffIds: [1, 2], merchandisingIds: [3, 4], speakerIds: [] });
  assert.deepEqual(parseEventoInterno(BODY, "talk").speakerIds, [5]);
  assert.deepEqual(parseEventoInterno(BODY, "talk").merchandisingIds, []);
  assert.deepEqual(parseEventoInterno({ ...BODY, staffIds: ["x", "0", "-1", "7"] }, "hackathon").staffIds, [7]);
});

test("parseHora, parseMes y cumpleEn", () => {
  assert.equal(parseHora("9:05"), "09:05");
  assert.equal(parseHora("12:00:00"), "12:00");
  assert.equal(parseHora(""), "");
  assert.equal(parseHora("ab"), null);
  assert.deepEqual(parseMes("2027-02", "2026-12-24"), { mes: "2027-02", desde: "2027-02-01", hasta: "2027-02-28" });
  assert.equal(parseMes("2027-13", "2026-12-24").mes, "2026-12");
  assert.equal(parseMes("'; DROP", "2026-12-24").mes, "2026-12");
  assert.deepEqual(cumpleEn("2000-02-29", 2027), { fecha: "2027-02-28", anios: 27 });
  assert.deepEqual(cumpleEn("2000-02-29", 2028), { fecha: "2028-02-29", anios: 28 });
  assert.equal(cumpleEn("2027-05-01", 2027), null);
});

/* ---------- Permisos ---------- */

test("permisos: Admin todo; gestión no publica, ni toca lo público de lo publicado, ni borra lo de la app", () => {
  assert.deepEqual(permisosDe("admin", { visibleInApp: true, origen: "app" }), { editarPublico: true, publicar: true, imagen: true, borrar: true });
  for (const r of ["gestion", "gestionadmin"]) {
    assert.deepEqual(permisosDe(r, { visibleInApp: false, origen: "gestion" }), { editarPublico: true, publicar: false, imagen: false, borrar: true });
    assert.deepEqual(permisosDe(r, { visibleInApp: true, origen: "gestion" }), { editarPublico: false, publicar: false, imagen: false, borrar: false });
    assert.equal(permisosDe(r, { visibleInApp: false, origen: "app" }).borrar, false);
  }
});

test("create (gestión): queda sin publicar aunque mande visibleInApp, sin foto ni notas para la app", async () => {
  const { repo, saves } = fakeRepo(null);
  images.length = 0;
  const img = { originalname: "evento.png", mimetype: "image/png", size: 10, buffer: Buffer.from("x") };
  const out = await svc(repo).create({ ...BODY, visibleInApp: "true", notes: "para la app", imageUrl: "/x", origen: "app" }, "gestion", img);
  const d = saves[0].data;
  assert.equal(saves[0].id, null);
  assert.equal(d.visibleInApp, false);
  assert.equal(d.origen, "gestion");
  assert.equal(d.notes, undefined);
  assert.equal(d.imageUrl, undefined);
  assert.deepEqual(images, []);
  assert.deepEqual(d.interno.merchandisingIds, [3, 4]);
  assert.equal(out.permisos.publicar, false);
});

test("create (Admin): puede publicar, subir foto y notas para la app", async () => {
  const { repo, saves } = fakeRepo(null);
  images.length = 0;
  const img = { originalname: "evento.png", mimetype: "image/png", size: 10, buffer: Buffer.from("x") };
  await svc(repo).create({ ...BODY, visibleInApp: "true", notes: "hola" }, "admin", img);
  assert.equal(saves[0].data.visibleInApp, true);
  assert.equal(saves[0].data.notes, "hola");
  assert.equal(saves[0].data.imageUrl, "/uploads/events/x.png");
});

test("create: staff/merch/speaker inexistente → 400 UC-GEV-002 y no se guarda nada (ni la foto)", async () => {
  const { repo, saves } = fakeRepo(null);
  images.length = 0;
  const img = { originalname: "evento.png", mimetype: "image/png", size: 10, buffer: Buffer.from("x") };
  await assert.rejects(svc(repo).create({ ...BODY, staffIds: ["1", "500"] }, "admin", img), (e: any) => e.code === "UC-GEV-002" && e.status === 400);
  assert.equal(saves.length, 0);
  assert.deepEqual(images, []);
});

test("update (gestión) de un evento publicado: solo datos internos; lo público y la publicación no cambian", async () => {
  const { repo, saves } = fakeRepo(row({ visibleInApp: true, eventType: "talk" }));
  await svc(repo).update(ID, { ...BODY, title: "Hackeado", visibleInApp: "false", removeImage: "true" }, "gestion");
  const d = saves[0].data;
  assert.equal(d.publico, undefined);
  assert.equal(d.visibleInApp, undefined);
  assert.equal(d.imageUrl, undefined);
  // El tipo que manda es el guardado (talk): speakers sí, merch no.
  assert.deepEqual(d.interno.speakerIds, [5]);
  assert.deepEqual(d.interno.merchandisingIds, []);
});

test("update (gestión) de uno sin publicar: edita lo público pero no puede publicarlo", async () => {
  const { repo, saves } = fakeRepo();
  await svc(repo).update(ID, { ...BODY, title: "Nuevo", visibleInApp: "true" }, "gestionadmin");
  assert.equal(saves[0].data.publico?.title, "Nuevo");
  assert.equal(saves[0].data.visibleInApp, undefined);
});

test("update (Admin): publica, despublica y quita la foto", async () => {
  const { repo, saves } = fakeRepo();
  await svc(repo).update(ID, { ...BODY, visibleInApp: "true", removeImage: "true" }, "admin");
  assert.equal(saves[0].data.visibleInApp, true);
  assert.equal(saves[0].data.imageUrl, null);
});

test("remove: gestión no borra publicados ni de la app (403 UC-GEV-403); Admin sí", async () => {
  for (const [ev, role, ok] of [
    [row({ visibleInApp: true }), "gestion", false],
    [row({ origen: "app" }), "gestionadmin", false],
    [row(), "gestion", true],
    [row({ visibleInApp: true, origen: "app" }), "admin", true],
  ] as const) {
    const { repo, deleted } = fakeRepo(ev);
    if (ok) {
      await svc(repo).remove(ID, role);
      assert.deepEqual(deleted, [ID]);
    } else {
      await assert.rejects(svc(repo).remove(ID, role), (e: any) => e.code === "UC-GEV-403" && e.status === 403);
      assert.deepEqual(deleted, []);
    }
  }
});

test("ids de ruta que no son UUID → 404 sin consultar", async () => {
  const { repo } = fakeRepo();
  for (const id of ["1", "../x", "' OR 1=1", ""]) {
    await assert.rejects(svc(repo).get(id, "admin"), (e: any) => e.status === 404);
    await assert.rejects(svc(repo).remove(id, "admin"), (e: any) => e.status === 404);
  }
});

/* ---------- Tablero y calendario ---------- */

test("tablero: meses, tipos y cumpleaños", async () => {
  assert.equal(sumarMeses("2026-12", 1), "2027-01");
  assert.equal(sumarMeses("2026-12", 6), "2027-06");
  assert.equal(grupoTipo("talk"), "talk");
  assert.equal(grupoTipo("meetup"), "otros");
  assert.equal(grupoTipo(null), "otros");
  const c = proximosCumples(
    [
      { nombreApellido: "Hoy", fechaNacimiento: "1990-12-24" },
      { nombreApellido: "Ayer", fechaNacimiento: "1990-12-23" },
      { nombreApellido: "Enero", fechaNacimiento: "2000-01-05" },
      { nombreApellido: "Bebé", fechaNacimiento: "2026-12-30" },
    ],
    "2026-12-24",
  );
  assert.deepEqual(c.map((x) => [x.nombre, x.fecha, x.anios, x.esHoy]), [
    ["Hoy", "2026-12-24", 36, true],
    ["Enero", "2027-01-05", 27, false],
    ["Ayer", "2027-12-23", 37, false],
    ["Bebé", "2027-12-30", 1, false], // este año todavía no nació: cumple 1 el año que viene
  ]);

  const { repo } = fakeRepo();
  repo.dashboard = async (hoy, finMes, desde, hasta) => {
    assert.deepEqual([hoy, finMes, desde, hasta], ["2026-12-24", "2026-12-31", "2026-12-01", "2027-06-01"]);
    return {
      staffActivo: 3,
      speakers: 1,
      empresas: { total: 2, contactadas: 1, donantes: 1 },
      ingresoDonaciones: 1500.5,
      pasantes: { total: 4, trabajo: 2, profesional: 3, solidaria: 1 },
      pasantias: { programadas: 1, enCurso: 2, finalizadas: 0 },
      eventosProximos: 2,
      eventosPorTipo: [
        { eventType: "stand", total: 2 },
        { eventType: "meetup", total: 1 },
        { eventType: null, total: 1 },
      ],
      eventosPorMes: [
        { mes: "2027-01", eventType: "talk", total: 2 },
        { mes: "2030-01", eventType: "talk", total: 9 },
      ],
      staffPorArea: [{ nombre: "Prensa", total: 2 }],
      sinArea: 1,
      nacimientos: [],
      publicacionesDelMes: [],
      proximosEventos: [],
      pasantiasEnCurso: [],
    };
  };
  const d: any = await svc(repo).dashboard();
  assert.deepEqual(d.kpis, {
    staffActivo: 3,
    empresas: 2,
    ingresoDonaciones: 1500.5,
    pasantes: 4,
    insercionLaboral: 2,
    pasantiasEnCurso: 2,
    eventosProximos: 2,
    speakers: 1,
  });
  assert.deepEqual(d.eventosPorTipo, { stand: 2, talk: 0, hackathon: 0, otros: 2 });
  assert.equal(d.eventosPorMes.length, 6);
  assert.deepEqual(d.eventosPorMes[1], { mes: "2027-01", label: "ene", stand: 0, talk: 2, hackathon: 0, otros: 0, total: 2 });
  assert.deepEqual(d.staffPorArea.at(-1), { nombre: "Sin área", total: 1 });
});

test("calendario: mes pedido, cumpleaños del mes (29/2 → 28) y eventos sin datos internos", async () => {
  const { repo } = fakeRepo();
  repo.calendario = async (desde, hasta) => {
    assert.deepEqual([desde, hasta], ["2027-02-01", "2027-02-28"]);
    return {
      eventos: [row({ internalNotes: "secreto", staff: [{ id: 1, nombreApellido: "Ana" }] })],
      staff: [
        { nombreApellido: "Bisiesto", fechaNacimiento: "2000-02-29" },
        { nombreApellido: "NoNacido", fechaNacimiento: "2028-02-01" },
      ],
      publicaciones: [],
    };
  };
  const c: any = await svc(repo).calendario({ mes: "2027-02" });
  assert.equal(c.mes, "2027-02");
  assert.deepEqual(c.cumpleanos, [{ nombre: "Bisiesto", fecha: "2027-02-28", anios: 27, nacio: "2000-02-29" }]);
  assert.equal(JSON.stringify(c.eventos).includes("secreto"), false);
  assert.equal("staff" in c.eventos[0], false);
});

/* ---------- Importación ---------- */

test("mapEvento: tipos de gestión → app, horas HH:MM, modalidad y notas internas", () => {
  const m = mapEvento({
    id: 1,
    titulo: " Evento TiendaOP ",
    descripcion: "",
    fecha_inicio: "2026-07-04",
    fecha_fin: "2026-07-12",
    hora_inicio: "12:00:00",
    hora_fin: "18:00:00",
    lugar: "Espacio Arizu",
    modalidad: "presencial",
    tipo: "charla",
    notas: "interno",
  });
  assert.deepEqual(m, {
    title: "Evento TiendaOP",
    eventType: "talk",
    description: null,
    startDate: "2026-07-04",
    endDate: "2026-07-12",
    startTime: "12:00",
    endTime: "18:00",
    place: "Espacio Arizu",
    modality: "presencial",
    internalNotes: "interno",
  });
  assert.equal(mapEvento({ ...({} as any), tipo: "stand", modalidad: "virtual", titulo: "x", fecha_inicio: "0000-00-00" }).startDate, null);
  assert.deepEqual(
    legacyPairs([{ evento_id: 1, staff_id: 2 }, { evento_id: "1", staff_id: "2" }, { evento_id: 0, staff_id: 3 }], "staff_id"),
    [[1, 2]],
  );
});
