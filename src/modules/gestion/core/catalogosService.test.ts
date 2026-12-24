import assert from "node:assert/strict";
import test from "node:test";
import {
  isValidHttpUrl,
  normalizeInstagram,
  normalizeUrl,
  parseInstitutoInput,
  parseMerchandisingFilters,
  parseMerchandisingInput,
  parseProveedorFilters,
  parseProveedorInput,
  parseSpeakerFilters,
  parseSpeakerInput,
  parseTipoDonacionInput,
  productList,
} from "./domain/catalogosInput.js";
import { CatalogosService, type ICatalogosRepository } from "./catalogosService.js";
import { CATALOGO_IMPORTS, legacyCantidad, legacyImporte, sameValue } from "./catalogosImport.js";
import { GestionForeignKeyError } from "./gestionService.js";

const fails = (fn: () => unknown, ...fragments: string[]) => {
  assert.throws(fn, (e: any) => {
    assert.equal(e.code, "UC-GCA-001");
    assert.equal(e.status, 400);
    for (const f of fragments) assert.ok(e.message.includes(f), `"${e.message}" incluye "${f}"`);
    return true;
  });
};

test("institutos: nombre obligatorio, email válido, opcionales a null (como institutos.php)", () => {
  fails(() => parseInstitutoInput({}), "nombre del instituto es obligatorio");
  fails(() => parseInstitutoInput({ nombre: "UTN", email: "nope" }), "email");
  fails(() => parseInstitutoInput({ nombre: "x".repeat(151) }), "150");
  assert.deepEqual(parseInstitutoInput({ nombre: " UTN ", referente: "", telefono: " 11 ", email: "a@b.co", id: 3, legacyId: 9 }), {
    nombre: "UTN",
    referente: null,
    telefono: "11",
    email: "a@b.co",
  });
});

test("tipos de donación: tipo obligatorio, importe opcional >= 0 con coma decimal y 2 decimales", () => {
  fails(() => parseTipoDonacionInput({ tipo: "" }), "tipo de donación es obligatorio");
  fails(() => parseTipoDonacionInput({ tipo: "M", importe: "-1" }), "mayor o igual a 0");
  fails(() => parseTipoDonacionInput({ tipo: "M", importe: "abc" }), "mayor o igual a 0");
  fails(() => parseTipoDonacionInput({ tipo: "M", importe: "1e20" }), "demasiado grande");
  assert.equal(parseTipoDonacionInput({ tipo: "M", importe: "1500,555" }).importe, "1500.56");
  assert.equal(parseTipoDonacionInput({ tipo: "M", importe: 20 }).importe, "20.00");
  assert.equal(parseTipoDonacionInput({ tipo: "M", importe: "0" }).importe, "0.00");
  assert.deepEqual(parseTipoDonacionInput({ tipo: " Canje ", importe: "", intercambio: " logo ", notas: "" }), {
    tipo: "Canje",
    importe: null,
    intercambio: "logo",
    notas: null,
  });
});

test("proveedores: URLs con https:// agregado, @usuario de Instagram, productos uno por línea", () => {
  assert.equal(normalizeUrl("negocio.com"), "https://negocio.com");
  assert.equal(normalizeUrl("//negocio.com"), "https://negocio.com");
  assert.equal(normalizeUrl("http://x.com"), "http://x.com");
  assert.equal(normalizeInstagram("@tienda"), "https://instagram.com/tienda");
  assert.equal(normalizeInstagram("instagram.com/tienda"), "https://instagram.com/tienda");
  assert.equal(normalizeInstagram(""), "");
  assert.equal(isValidHttpUrl("https://negocio.com/a?b=1"), true);
  assert.equal(isValidHttpUrl("https://neg ocio.com"), false);
  assert.equal(isValidHttpUrl("https://"), false);
  // Nada de javascript: (siempre queda con https:// adelante y se valida el host).
  fails(() => parseProveedorInput({ nombre: "X", web: "javascript:alert(1)" }), "web no es válida");
  fails(() => parseProveedorInput({ nombre: "" }), "nombre del negocio es obligatorio");
  fails(() => parseProveedorInput({ nombre: "X", web: "https://a b" }), "web no es válida");
  fails(() => parseProveedorInput({ nombre: "X", instagram: "https://a b" }), "Instagram no es válido");
  fails(() => parseProveedorInput({ nombre: "X", email: "x" }), "email");
  const p = parseProveedorInput({ nombre: " Tienda ", web: "tienda.com", instagram: "@tienda", productos: "Remeras\r\n\nGorras\n", pais: " Argentina " });
  assert.equal(p.web, "https://tienda.com");
  assert.equal(p.instagram, "https://instagram.com/tienda");
  assert.equal(p.pais, "Argentina");
  assert.equal(p.provincia, null);
  assert.deepEqual(productList(p.productos), ["Remeras", "Gorras"]);
  assert.deepEqual(productList(null), []);
});

test("speakers: nombre obligatorio; modalidad y tipo desconocidos vuelven al valor por defecto", () => {
  fails(() => parseSpeakerInput({}), "nombre y apellido es obligatorio");
  assert.deepEqual(parseSpeakerInput({ nombreApellido: "Ana", modalidad: "x", tipoCharla: "y" }), {
    nombreApellido: "Ana",
    temas: null,
    modalidad: "presencial",
    tipoCharla: "tecnica",
  });
  assert.equal(parseSpeakerInput({ nombreApellido: "Ana", modalidad: "ambos", tipoCharla: "soft" }).tipoCharla, "soft");
});

test("merchandising: producto obligatorio, cantidad entera >= 0 (0 si no viene), responsable numérico", () => {
  fails(() => parseMerchandisingInput({ producto: "" }), "producto es obligatorio");
  fails(() => parseMerchandisingInput({ producto: "S", cantidad: "" }), "cantidad");
  fails(() => parseMerchandisingInput({ producto: "S", cantidad: "1.5" }), "cantidad");
  fails(() => parseMerchandisingInput({ producto: "S", cantidad: "-2" }), "cantidad");
  fails(() => parseMerchandisingInput({ producto: "S", cantidad: "99999999999" }), "cantidad");
  fails(() => parseMerchandisingInput({ producto: "S", responsableId: "abc" }), "responsable");
  assert.deepEqual(parseMerchandisingInput({ producto: "Stickers" }), { producto: "Stickers", cantidad: 0, responsableId: null });
  assert.deepEqual(parseMerchandisingInput({ producto: "S", cantidad: 12, responsableId: "4" }), {
    producto: "S",
    cantidad: 12,
    responsableId: 4,
  });
});

test("filtros: lo inválido se ignora", () => {
  assert.deepEqual(parseSpeakerFilters({ q: " ", modalidad: "x", tipoCharla: "soft" }), { q: null, modalidad: null, tipoCharla: "soft" });
  assert.deepEqual(parseMerchandisingFilters({ q: "st", responsableId: "x" }), { q: "st", responsableId: null });
  assert.deepEqual(parseProveedorFilters({ pais: " Argentina ", provincia: "" }), { q: null, pais: "Argentina", provincia: null });
});

const fakeRepo = (overrides: Partial<ICatalogosRepository> = {}) => {
  const calls: any[] = [];
  const repo: ICatalogosRepository = {
    list: async (kind, f) => (calls.push(["list", kind, f]), []),
    get: async (kind, id) => (id < 100 ? { id, kind } : null),
    insert: async (kind, data) => (calls.push(["insert", kind, data]), 7),
    update: async (kind, id, data) => (calls.push(["update", kind, id, data]), id < 100),
    remove: async (_kind, id) => id < 100,
    suggestions: async () => ({ nombres: ["a"] }),
    staffExists: async (id) => id < 50,
    ...overrides,
  };
  return { repo, calls };
};

test("servicio: alta, edición, 404 y validación antes de guardar", async () => {
  const { repo, calls } = fakeRepo();
  const svc = CatalogosService(repo);
  assert.deepEqual(await svc.create("institutos", { nombre: "UTN" }), { id: 7, kind: "institutos" });
  assert.deepEqual(calls.at(-1), ["insert", "institutos", { nombre: "UTN", referente: null, telefono: null, email: null }]);
  await assert.rejects(svc.update("speakers", 500, { nombreApellido: "A" }), (e: any) => e.code === "UC-GCA-404" && e.status === 404);
  await assert.rejects(svc.update("speakers", "abc", { nombreApellido: "A" }), (e: any) => e.code === "UC-GCA-404");
  await assert.rejects(svc.get("proveedores", 101), (e: any) => e.status === 404);
  const before = calls.length;
  await assert.rejects(svc.create("proveedores", {}), (e: any) => e.code === "UC-GCA-001");
  assert.equal(calls.length, before);
});

test("servicio: responsable de merchandising inexistente es 400 UC-GCA-002 sin guardar", async () => {
  const { repo, calls } = fakeRepo();
  const svc = CatalogosService(repo);
  await assert.rejects(svc.create("merchandising", { producto: "S", responsableId: 60 }), (e: any) => e.code === "UC-GCA-002");
  assert.equal(calls.filter((c) => c[0] === "insert").length, 0);
  await svc.create("merchandising", { producto: "S", responsableId: 3 });
  // Se borró entre la validación y el guardado.
  const race = CatalogosService(fakeRepo({ insert: async () => { throw new GestionForeignKeyError(); } }).repo);
  await assert.rejects(race.create("merchandising", { producto: "S", responsableId: 3 }), (e: any) => e.code === "UC-GCA-002");
});

test("servicio: borrar con registros asociados es 409 'tiene registros asociados'; inexistente 404", async () => {
  const svc = CatalogosService(fakeRepo({ remove: async () => { throw new GestionForeignKeyError(); } }).repo);
  await assert.rejects(svc.remove("tiposDonacion", 1), (e: any) => e.code === "UC-GCA-409" && /registros asociados/.test(e.message));
  const svc2 = CatalogosService(fakeRepo().repo);
  assert.deepEqual(await svc2.remove("institutos", "3"), { id: 3 });
  await assert.rejects(svc2.remove("institutos", 300), (e: any) => e.status === 404);
});

test("servicio: filtros pasan parseados al repositorio", async () => {
  const { repo, calls } = fakeRepo();
  await CatalogosService(repo).list("merchandising", { q: "x", responsableId: "2", otro: "y" });
  assert.deepEqual(calls.at(-1), ["list", "merchandising", { q: "x", responsableId: 2 }]);
});

test("importación: conversión de filas viejas (importe, cantidad, enums, responsable por mapa de staff)", () => {
  assert.equal(legacyImporte("1500.5"), "1500.50");
  assert.equal(legacyImporte(null), null);
  assert.equal(legacyCantidad("12"), 12);
  assert.equal(legacyCantidad("x"), 0);
  const by = (s: string) => CATALOGO_IMPORTS.find((c) => c.source === s)!;
  const ctx = { staffMap: new Map([[5, 105]]) };
  assert.deepEqual(by("merchandising").map({ id: 1, producto: " Pines ", cantidad: "3", responsable_id: "5" }, ctx), {
    producto: "Pines",
    cantidad: 3,
    responsableId: 105,
  });
  assert.equal(by("merchandising").map({ id: 1, producto: "P", cantidad: 0, responsable_id: 99 }, ctx).responsableId, null);
  assert.deepEqual(by("speakers").map({ id: 1, nombre_apellido: "A", temas: "", modalidad: "virtual", tipo_charla: "zzz" }, ctx), {
    nombreApellido: "A",
    temas: null,
    modalidad: "virtual",
    tipoCharla: "tecnica",
  });
  assert.equal(sameValue("importe", "10.00", "10.00"), true);
  assert.equal(sameValue("importe", "10.00", null), false);
  assert.equal(sameValue("cantidad", 3, 3), true);
  assert.equal(sameValue("email", null, null), true);
  assert.equal(sameValue("email", "a", "b"), false);
});
