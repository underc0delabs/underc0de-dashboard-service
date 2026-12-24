import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PDF } from "../core/domain/archivos.fixtures.js";
import { GestionArchivosDisco } from "./gestionArchivos.js";

test("disco de adjuntos: carpeta por tipo, nombres confinados, sin enlaces simbólicos, nunca en public/", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gestion-disco-"));
  try {
    const d = GestionArchivosDisco(dir);
    await d.guardar("cv", "cv_0123456789abcdef0123.pdf", PDF);
    const full = path.join(dir, "cv", "cv_0123456789abcdef0123.pdf");
    assert.ok(fs.readFileSync(full).equals(PDF));
    assert.deepEqual(fs.readdirSync(path.join(dir, "cv")), ["cv_0123456789abcdef0123.pdf"], "sin temporales");
    assert.equal((await d.ubicar("cv", "cv_0123456789abcdef0123.pdf"))?.size, PDF.length);
    assert.equal(await d.ubicar("logo", "cv_0123456789abcdef0123.pdf"), null);
    assert.equal(await d.ubicar("cv", "../cv/cv_0123456789abcdef0123.pdf"), null);
    await assert.rejects(d.guardar("cv", "../../x.pdf", PDF));
    await assert.rejects(d.guardar("cv", "cv_0123456789abcdef0123.pdf", PDF), "no pisa uno existente con el temporal");

    // Un enlace simbólico con nombre válido no se sigue.
    fs.writeFileSync(path.join(dir, "secreto.txt"), "x");
    try {
      fs.symlinkSync(path.join(dir, "secreto.txt"), path.join(dir, "cv", "cv_ffffffffffffffffffff.pdf"));
      assert.equal(await d.ubicar("cv", "cv_ffffffffffffffffffff.pdf"), null);
    } catch (e: any) {
      if (e.code !== "EPERM") throw e; // Windows sin permiso de symlink: se saltea.
    }

    await d.borrar("cv", "cv_0123456789abcdef0123.pdf");
    assert.ok(!fs.existsSync(full));
    await d.borrar("cv", "cv_0123456789abcdef0123.pdf"); // no lanza
    await d.borrar("cv", "../secreto.txt");
    assert.ok(fs.existsSync(path.join(dir, "secreto.txt")));
    assert.throws(() => GestionArchivosDisco(path.join(process.cwd(), "public", "gestion")), /public/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
