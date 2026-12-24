import assert from "node:assert/strict";
import test from "node:test";
import { legacyArchivo, extensionPermitida, mapEmpresa, mapMedios, mapPasante, mapPasantia, mapPublicacion } from "./legacyImportE3.js";

test("importación: filas de MySQL → columnas del panel", () => {
  const tipos = new Map([[1, 10]]);
  const e = mapEmpresa(
    {
      id: 3, nombre: " ACME ", encargado: "Ana", telefono: "11", web: "", instagram: null,
      logo_ruta: null, logo_nombre: null, contrato_ruta: null, contrato_nombre: null,
      contactada: 1, realiza_donacion: "1", tipo_donacion_id: 1, tipo_acuerdo: "  ",
    },
    tipos,
  );
  assert.deepEqual(e, {
    nombre: "ACME", encargado: "Ana", telefono: "11", web: null, instagram: null, contactada: true,
    realizaDonacion: true, tipoDonacionId: 10, tipoDonacionPerdido: false, tipoAcuerdo: null,
  });
  assert.equal(mapEmpresa({ ...(e as any), id: 1, tipo_donacion_id: 7, contactada: 0, realiza_donacion: 0 } as any, tipos).tipoDonacionPerdido, true);

  const p = mapPasante(
    { id: 1, nombre_apellido: "Bea", telefono: "1", email: "b@x.com", instituto_id: 4, tipo_practica: "solidaria", insercion_laboral: 0, cv_ruta: null, cv_nombre: null },
    new Map([[4, 40]]),
  );
  assert.equal(p.institutoId, 40);
  assert.equal(p.tipoPractica, "solidaria");
  assert.equal(p.insercionLaboral, false);

  assert.deepEqual(mapPasantia({ id: 1, pasante_id: 1, empresa_id: 1, modalidad: "hibrido", fecha_inicio: "2026-06-15", fecha_fin: "0000-00-00", tiene_seguro: 1, notas: null }), {
    modalidad: "hibrido", fechaInicio: "2026-06-15", fechaFin: null, tieneSeguro: true, notas: null,
  });
  assert.equal(mapMedios("whatsapp,instagram"), "instagram,whatsapp");
  assert.equal(mapMedios(""), "instagram", "SET vacío → default de la columna");
  assert.equal(mapPublicacion({ id: 1, titulo: "T", descripcion: null, medio: "x", estado: "raro", fecha_publicacion: "2026-12-01", flyer_ruta: null, flyer_nombre: null }).estado, "pendiente");
});

test("importación: adjuntos viejos (solo el basename; extensión permitida por tipo)", () => {
  assert.equal(legacyArchivo("cv", null, null), null);
  const a = legacyArchivo("cv", "../../etc/cv_0123456789abcdef0123.pdf", 'Mi "CV".pdf');
  assert.deepEqual(a, { tipo: "cv", origen: "cv_0123456789abcdef0123.pdf", nombre: "Mi CV.pdf", ext: "pdf" });
  assert.ok(extensionPermitida(a!));
  assert.ok(!extensionPermitida(legacyArchivo("cv", "x.php", null)!));
  assert.equal(legacyArchivo("cv", "..", null), null);
  assert.equal(legacyArchivo("logo", "logo_0123456789abcdef0123.svg", null)?.nombre, "logo_0123456789abcdef0123.svg");
});
