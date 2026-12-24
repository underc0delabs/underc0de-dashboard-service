import assert from "node:assert/strict";
import test from "node:test";
import {
  estadoPasantia,
  normalizarInstagram,
  normalizarUrl,
  parseEmpresaFilters,
  parseEmpresaInput,
  parseMedios,
  parsePasanteFilters,
  parsePasanteInput,
  parsePasantiaFilters,
  parsePasantiaInput,
  parsePublicacionFilters,
  parsePublicacionInput,
  urlValida,
} from "./domain/e3Input.js";

const fails = (fn: () => unknown, code: string, ...fragments: string[]) =>
  assert.throws(fn, (e: any) => {
    assert.equal(e.code, code);
    assert.equal(e.status, 400);
    for (const f of fragments) assert.ok(e.message.includes(f), `"${e.message}" incluye "${f}"`);
    return true;
  });

test("empresas: obligatorios, URLs como empresas.php y donación", () => {
  fails(() => parseEmpresaInput({}), "UC-GEM-001", "nombre de la empresa es obligatorio", "encargado es obligatorio", "teléfono es obligatorio");
  fails(() => parseEmpresaInput({ nombre: "A", encargado: "B", telefono: "1", web: "no es url" }), "UC-GEM-001", "página web no es válida");
  fails(() => parseEmpresaInput({ nombre: "A", encargado: "B", telefono: "1", instagram: "https://insta gram.com/x" }), "UC-GEM-001", "Instagram");
  fails(() => parseEmpresaInput({ nombre: "A", encargado: "B", telefono: "1", realizaDonacion: "true" }), "UC-GEM-001", "Elegí el tipo de donación");
  fails(() => parseEmpresaInput({ nombre: "A", encargado: "B", telefono: "1", realizaDonacion: "1", tipoDonacionId: "x" }), "UC-GEM-001", "tipo de donación no es válido");
  fails(() => parseEmpresaInput({ nombre: "x".repeat(151), encargado: "B", telefono: "1" }), "UC-GEM-001", "150");
  const ok = parseEmpresaInput({
    nombre: " ACME ",
    encargado: "Ana",
    telefono: "11",
    web: "acme.com",
    instagram: "@acme",
    contactada: "on",
    realizaDonacion: "false",
    tipoDonacionId: "3",
    tipoAcuerdo: "",
    id: 9,
    legacyId: 4,
    logoArchivo: "../../etc/passwd",
  });
  assert.deepEqual(ok, {
    nombre: "ACME",
    encargado: "Ana",
    telefono: "11",
    web: "https://acme.com",
    instagram: "https://instagram.com/acme",
    contactada: true,
    realizaDonacion: false,
    tipoDonacionId: null, // no dona → el tipo no aplica
    tipoAcuerdo: null,
  });
  assert.equal(parseEmpresaInput({ nombre: "A", encargado: "B", telefono: "1", realizaDonacion: true, tipoDonacionId: 2 }).tipoDonacionId, 2);
});

test("URLs: normalización y validación (FILTER_VALIDATE_URL, solo http/https)", () => {
  assert.equal(normalizarUrl("  //acme.com/x "), "https://acme.com/x");
  assert.equal(normalizarUrl("HTTP://acme.com"), "HTTP://acme.com");
  assert.equal(normalizarInstagram("underc0de"), "https://instagram.com/underc0de");
  assert.equal(normalizarInstagram("instagram.com/underc0de"), "https://instagram.com/underc0de");
  assert.equal(normalizarInstagram("https://www.instagram.com/u/"), "https://www.instagram.com/u/");
  assert.ok(urlValida("https://acme.com/a?b=c#d"));
  assert.ok(urlValida("http://sub.acme.com.ar:8080/"));
  for (const bad of ["javascript:alert(1)", "https://", "https://a b.com", "https://acme.com/\"><script>", "ftp://acme.com", "https://ácme.com", "https://-x.com"]) {
    assert.ok(!urlValida(bad), bad);
  }
});

test("pasantes: obligatorios, email, práctica por defecto profesional", () => {
  fails(() => parsePasanteInput({}), "UC-GPS-001", "nombre y apellido es obligatorio", "teléfono es obligatorio");
  fails(() => parsePasanteInput({ nombreApellido: "A", telefono: "1", email: "x@" }), "UC-GPS-001", "email");
  fails(() => parsePasanteInput({ nombreApellido: "A", telefono: "1", institutoId: "abc" }), "UC-GPS-001", "institución");
  assert.deepEqual(parsePasanteInput({ nombreApellido: "Ana", telefono: "1", tipoPractica: "otra", insercionLaboral: "1", institutoId: "" }), {
    nombreApellido: "Ana",
    telefono: "1",
    email: null,
    institutoId: null,
    tipoPractica: "profesional",
    insercionLaboral: true,
  });
  assert.equal(parsePasanteInput({ nombreApellido: "A", telefono: "1", tipoPractica: "solidaria" }).tipoPractica, "solidaria");
});

test("pasantías: pasante, empresa, fechas válidas y fin ≥ inicio", () => {
  fails(() => parsePasantiaInput({}), "UC-GPN-001", "Elegí el pasante", "Elegí la empresa", "fecha de inicio es obligatoria");
  fails(() => parsePasantiaInput({ pasanteId: 1, empresaId: 1, fechaInicio: "2026-02-30" }), "UC-GPN-001", "inicio no es válida");
  fails(
    () => parsePasantiaInput({ pasanteId: 1, empresaId: 1, fechaInicio: "2026-03-10", fechaFin: "2026-03-09" }),
    "UC-GPN-001",
    "no puede ser anterior",
  );
  assert.deepEqual(parsePasantiaInput({ pasanteId: "1", empresaId: 2, fechaInicio: "2026-03-10", fechaFin: "", modalidad: "zzz", tieneSeguro: "on", notas: " n " }), {
    pasanteId: 1,
    empresaId: 2,
    modalidad: "presencial",
    fechaInicio: "2026-03-10",
    fechaFin: null,
    tieneSeguro: true,
    notas: "n",
  });
});

test("estado calculado de la pasantía (como pasantias.php)", () => {
  const hoy = "2026-12-24";
  assert.equal(estadoPasantia("2026-12-25", null, hoy), "programada");
  assert.equal(estadoPasantia("2026-12-24", null, hoy), "en_curso");
  assert.equal(estadoPasantia("2026-01-01", "2026-12-24", hoy), "en_curso");
  assert.equal(estadoPasantia("2026-01-01", "2026-12-23", hoy), "finalizada");
});

test("publicaciones: título, al menos un medio, fecha válida; medios como SET", () => {
  fails(() => parsePublicacionInput({}), "UC-GPB-001", "título es obligatorio", "al menos un medio", "fecha estimada de publicación es obligatoria");
  fails(() => parsePublicacionInput({ titulo: "T", medios: ["tiktok"], fechaPublicacion: "2026-12-01" }), "UC-GPB-001", "al menos un medio");
  fails(() => parsePublicacionInput({ titulo: "T", medios: "x", fechaPublicacion: "24/12/2026" }), "UC-GPB-001", "no es válida");
  assert.deepEqual(parseMedios("whatsapp, instagram,whatsapp,nada"), ["instagram", "whatsapp"]);
  assert.deepEqual(parseMedios(["x", "discord"]), ["x", "discord"]);
  const ok = parsePublicacionInput({ titulo: "T", medios: "x", fechaPublicacion: "2026-12-01", estado: "borrada" });
  assert.equal(ok.estado, "pendiente");
  assert.deepEqual(ok.medios, ["x"]);
});

test("filtros: lo inválido se ignora", () => {
  assert.deepEqual(parseEmpresaFilters({ q: " a ", contactada: "1", realizaDonacion: "2", tipoDonacionId: "-1" }), {
    q: "a",
    contactada: true,
    realizaDonacion: null,
    tipoDonacionId: null,
  });
  assert.deepEqual(parsePasanteFilters({ tipoPractica: "solidaria", insercionLaboral: "0", institutoId: "4" }), {
    q: null,
    institutoId: 4,
    tipoPractica: "solidaria",
    insercionLaboral: false,
  });
  assert.equal(parsePasantiaFilters({ estado: "en_curso" }).estado, "en_curso");
  assert.equal(parsePasantiaFilters({ estado: "x", modalidad: "remoto" }).estado, null);
  assert.deepEqual(parsePublicacionFilters({ medio: "web", estado: "publicada" }), { q: null, medio: "web", estado: "publicada" });
  assert.equal(parsePublicacionFilters({ medio: "web' OR 1=1" }).medio, null);
});
