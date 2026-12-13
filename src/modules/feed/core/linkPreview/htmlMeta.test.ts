import test from "node:test";
import assert from "node:assert/strict";
import { cleanText, decodeEntities, extractPreviewMeta, resolveImageUrl } from "./htmlMeta.js";

const BASE = "https://underc0de.org/foro/tema";

test("toma og:* y cae a twitter:*, <title> y meta description", () => {
  const html = `<!doctype html><html><head>
    <meta property="og:title" content="Título &amp; más">
    <meta name='twitter:description' content='Desc de twitter'>
    <meta content="/img/a.png" property="og:image">
    <meta property="og:site_name" content="Underc0de">
    <title>Ignorado</title></head><body><meta property="og:title" content="no"></body></html>`;
  assert.deepEqual(extractPreviewMeta(html, BASE), {
    title: "Título & más",
    description: "Desc de twitter",
    imageUrl: "https://underc0de.org/img/a.png",
    siteName: "Underc0de",
  });
  const fallback = extractPreviewMeta(`<head><TITLE> Hola
    mundo </TITLE><meta name="description" content="d"></head>`, BASE);
  assert.equal(fallback.title, "Hola mundo");
  assert.equal(fallback.description, "d");
  assert.equal(fallback.imageUrl, null);
});

test("ignora meta dentro de comentarios, scripts y estilos", () => {
  const html = `<head><!-- <meta property="og:title" content="comentario"> -->
    <script>var s = '<meta property="og:title" content="script">';</script>
    <style>/* <meta property="og:title" content="style"> */</style>
    <meta property="og:title" content="real"></head>`;
  assert.equal(extractPreviewMeta(html, BASE).title, "real");
});

test("el texto sale plano: sin etiquetas, sin controles y recortado", () => {
  const html = `<head><meta property="og:title" content="&lt;script&gt;alert(1)&lt;/script&gt;x&#0;&#x202E;y">
    <meta property="og:description" content="${"a".repeat(400)}"></head>`;
  const meta = extractPreviewMeta(html, BASE);
  // Las etiquetas escapadas quedan como texto sin etiquetas; los controles se van.
  assert.equal(meta.title, "alert(1) x y");
  assert.equal(Array.from(meta.description ?? "").length, 300);
  assert.ok(meta.description?.endsWith("…"));
  assert.equal(cleanText("   ", 10), null);
  assert.equal(Array.from(cleanText("ñ".repeat(250), 200) ?? "").length, 200);
});

test("decodeEntities: nombradas, decimales y hex; descarta code points inválidos", () => {
  assert.equal(decodeEntities("&lt;b&gt; &#65;&#x42; &quot;&apos; &desconocida;"), `<b> AB "' &desconocida;`);
  assert.equal(decodeEntities("&#xD800;&#1114112;"), "");
});

test("imageUrl solo https absoluta, resolviendo relativas y sin credenciales", () => {
  assert.equal(resolveImageUrl("/a.png", BASE), "https://underc0de.org/a.png");
  assert.equal(resolveImageUrl("//cdn.x.com/a.png", BASE), "https://cdn.x.com/a.png");
  assert.equal(resolveImageUrl("http://x.com/a.png", BASE), null);
  assert.equal(resolveImageUrl("/a.png", "http://x.com/"), null);
  assert.equal(resolveImageUrl("javascript:alert(1)", BASE), null);
  assert.equal(resolveImageUrl("data:image/png;base64,AAAA", BASE), null);
  assert.equal(resolveImageUrl("https://u:p@x.com/a.png", BASE), null);
  assert.equal(resolveImageUrl(`https://x.com/${"a".repeat(2100)}`, BASE), null);
});

test("HTML hostil grande no se cuelga (sin backtracking)", () => {
  const evil = `<head>${"<script".repeat(50_000)}${"<meta a=".repeat(20_000)}${"<!--".repeat(20_000)}`;
  const start = Date.now();
  extractPreviewMeta(evil, BASE);
  extractPreviewMeta(`<head><title>${"<".repeat(500_000)}`, BASE);
  extractPreviewMeta(`<head><meta ${"x".repeat(900_000)}>`, BASE);
  assert.ok(Date.now() - start < 2000, `tardó ${Date.now() - start} ms`);
});
