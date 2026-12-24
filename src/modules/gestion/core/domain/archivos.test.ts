import assert from "node:assert/strict";
import test from "node:test";
import {
  contentDisposition,
  contenidoCoincide,
  crearEnlace,
  disposicionDe,
  enlaceValido,
  extensionDe,
  limpiarNombreOriginal,
  nombreAleatorio,
  nombreEnDiscoValido,
  validarArchivo,
  zipEntryNames,
} from "./archivos.js";
import { DOC, DOCX, JPG, PDF, PNG, SVG, makeZip } from "./archivos.fixtures.js";

test("contenido por bytes, no por nombre ni Content-Type", () => {
  assert.ok(contenidoCoincide(PNG, "png"));
  assert.ok(contenidoCoincide(JPG, "jpg") && contenidoCoincide(JPG, "jpeg"));
  assert.ok(contenidoCoincide(PDF, "pdf"));
  assert.ok(contenidoCoincide(DOC, "doc"));
  assert.ok(contenidoCoincide(DOCX, "docx"));
  assert.ok(contenidoCoincide(SVG, "svg"));
  // Cruzados y trampas.
  assert.ok(!contenidoCoincide(PNG, "jpg"));
  assert.ok(!contenidoCoincide(PDF, "png"));
  assert.ok(!contenidoCoincide(makeZip(["cualquier.txt"]), "docx"), "un ZIP cualquiera no es .docx");
  assert.ok(!contenidoCoincide(makeZip(["word/document.xml"]), "docx"));
  assert.ok(!contenidoCoincide(Buffer.from("<html><script>alert(1)</script>"), "svg"));
  assert.ok(!contenidoCoincide(Buffer.concat([Buffer.from("<svg"), Buffer.from([0])]), "svg"), "binario con <svg");
  assert.ok(!contenidoCoincide(Buffer.from("<?php echo 1; ?>"), "pdf"));
  assert.ok(!contenidoCoincide(PNG, "exe"));
  assert.equal(zipEntryNames(Buffer.from("PK\x03\x04roto")), null);
});

test("validarArchivo: mismas reglas y mensajes que subir_* de PHP", () => {
  const f = (originalname: string, buffer: Buffer, size = buffer.length) => ({ originalname, buffer, size });
  const err = (fn: () => unknown, code: string, frag: string) =>
    assert.throws(fn, (e: any) => e.code === code && e.status === 400 && e.message.includes(frag));

  assert.equal(validarArchivo("logo", f("Logo.PNG", PNG)).ext, "png");
  assert.equal(validarArchivo("logo", f("marca.svg", SVG)).ext, "svg");
  err(() => validarArchivo("logo", f("a.pdf", PDF)), "UC-GAR-003", "Formato de logo no permitido. Usá: PNG, JPG, JPEG, SVG.");
  err(() => validarArchivo("logo", f("a.png", JPG)), "UC-GAR-004", "no parece ser una imagen válida");
  err(() => validarArchivo("logo", f("a.svg", PNG)), "UC-GAR-004", "SVG válido");
  err(() => validarArchivo("logo", f("a.png", PNG, 2 * 1024 * 1024 + 1)), "UC-GAR-002", "El logo supera el tamaño máximo de 2 MB.");
  assert.equal(validarArchivo("contrato", f("c.docx", DOCX)).ext, "docx");
  assert.equal(validarArchivo("contrato", f("c.doc", DOC)).ext, "doc");
  err(() => validarArchivo("contrato", f("c.svg", SVG)), "UC-GAR-003", "PDF, DOC, DOCX, PNG, JPG, JPEG");
  err(() => validarArchivo("contrato", f("c.pdf", PDF, 5 * 1024 * 1024 + 1)), "UC-GAR-002", "5 MB");
  assert.equal(validarArchivo("cv", f("CV Ana.pdf", PDF)).nombreOriginal, "CV Ana.pdf");
  err(() => validarArchivo("cv", f("cv.docx", makeZip(["x"]))), "UC-GAR-004", "CV válido");
  err(() => validarArchivo("cv", f("cv.svg", SVG)), "UC-GAR-003", "Formato de CV");
  assert.equal(validarArchivo("flyer", f("f.jpeg", JPG)).ext, "jpeg");
  err(() => validarArchivo("flyer", f("f.docx", DOCX)), "UC-GAR-003", "PNG, JPG, JPEG, PDF");
  err(() => validarArchivo("flyer", f("f.pdf", Buffer.alloc(0))), "UC-GAR-001", "Hubo un problema al subir el flyer");
  err(() => validarArchivo("cv", f("sin-extension", PDF)), "UC-GAR-003", "Formato de CV");
});

test("nombres: aleatorios en disco, validados al servir y limpios para mostrar", () => {
  const n = nombreAleatorio("cv", "pdf");
  assert.match(n, /^cv_[0-9a-f]{20}\.pdf$/);
  assert.notEqual(n, nombreAleatorio("cv", "pdf"));
  assert.ok(nombreEnDiscoValido("cv", n));
  assert.ok(!nombreEnDiscoValido("logo", n), "otro tipo");
  assert.ok(!nombreEnDiscoValido("cv", "../cv_0123456789abcdef0123.pdf"));
  assert.ok(!nombreEnDiscoValido("cv", "cv_0123456789abcdef0123.php"));
  assert.ok(!nombreEnDiscoValido("cv", "cv_0123456789abcdef0123.svg"), "svg no es extensión de CV");
  assert.ok(!nombreEnDiscoValido("cv", null));
  assert.equal(limpiarNombreOriginal('C:\\fakepath\\mi "cv"\r\n.pdf'), "mi cv.pdf");
  assert.equal(limpiarNombreOriginal(""), "archivo");
  assert.equal(extensionDe("a.tar.GZ"), "gz");
  assert.equal(extensionDe("sinext"), "");
});

test("cómo se sirve: inline solo imágenes; Content-Disposition seguro", () => {
  assert.equal(disposicionDe("logo", "svg"), "inline");
  assert.equal(disposicionDe("flyer", "png"), "inline");
  assert.equal(disposicionDe("flyer", "pdf"), "attachment");
  assert.equal(disposicionDe("cv", "png"), "attachment");
  assert.equal(disposicionDe("contrato", "pdf"), "attachment");
  const h = contentDisposition("attachment", 'Currículum "Ñandú"\r\nX-Evil: 1.pdf');
  assert.ok(!/[\r\n]/.test(h));
  assert.match(h, /^attachment; filename="Curriculum NanduX-Evil_ 1.pdf"; filename\*=UTF-8''/);
  assert.ok(h.includes("Curr%C3%ADculum"));
});

test("enlaces firmados: ligados a tipo, id y archivo; vencen; no se pueden alterar", () => {
  const secret = "s3cr3t";
  const t0 = Date.UTC(2026, 11, 24, 15, 0, 1);
  const { exp, sig } = crearEnlace(secret, "cv", 7, "cv_0123456789abcdef0123.pdf", t0);
  assert.ok(exp > t0 / 1000 + 590 && exp <= t0 / 1000 + 900);
  // Mismo bloque de 5 minutos → misma URL (cacheable).
  assert.deepEqual(crearEnlace(secret, "cv", 7, "cv_0123456789abcdef0123.pdf", t0 + 60_000).exp, exp);
  const ok = (o: Partial<{ s: string; tipo: any; id: number; a: string; exp: number; sig: string; now: number }>) =>
    enlaceValido(o.s ?? secret, o.tipo ?? "cv", o.id ?? 7, o.a ?? "cv_0123456789abcdef0123.pdf", o.exp ?? exp, o.sig ?? sig, o.now ?? t0);
  assert.ok(ok({}));
  assert.ok(!ok({ s: "otro" }));
  assert.ok(!ok({ tipo: "logo" }));
  assert.ok(!ok({ id: 8 }));
  assert.ok(!ok({ a: "cv_ffffffffffffffffffff.pdf" }), "archivo reemplazado: el enlace viejo no sirve");
  assert.ok(!ok({ exp: exp + 300 }));
  assert.ok(!ok({ sig: sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A") }));
  assert.ok(!ok({ now: exp * 1000 }), "vencido");
  assert.ok(!ok({ exp: Math.floor(t0 / 1000) + 5000, sig }), "exp demasiado lejano");
  assert.throws(() => crearEnlace("", "cv", 1, "x"));
  assert.ok(!enlaceValido("", "cv", 7, "cv_0123456789abcdef0123.pdf", exp, sig, t0));
});
