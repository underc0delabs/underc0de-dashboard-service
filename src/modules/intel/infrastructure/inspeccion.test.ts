import assert from "node:assert/strict";
import test from "node:test";
import { http_, type HttpOpciones } from "./http.js";
import {
  decodificarEntidades,
  etiquetasHtml,
  insAnalizar,
  insEsErrorSmf,
  insNormalizar,
  insProblemasPagina,
  insSaltear,
  inspeccionarSitio,
} from "./inspeccion.js";

const conSitio = <T>(fn: () => T): T => {
  const antes = { ...process.env };
  process.env.INTEL_SITIO_URL = "https://underc0de.org/";
  // Sin Google: no se piden URLs a Search Console ni GA4.
  delete process.env.INTEL_GOOGLE_CREDENCIALES;
  delete process.env.INTEL_GA4_PROPIEDAD;
  delete process.env.INTEL_GSC_SITIO;
  try {
    return fn();
  } finally {
    process.env = antes;
  }
};

test("insNormalizar: solo http(s) del mismo host y puerto, relativo al origen", () =>
  conSitio(() => {
    const desde = "https://underc0de.org/foro/hacking/tema-1/";
    assert.equal(insNormalizar("https://UNDERC0DE.org/foro/?a=1#x"), "https://underc0de.org/foro/?a=1");
    assert.equal(insNormalizar("http://underc0de.org"), "http://underc0de.org/");
    assert.equal(insNormalizar("/foro/"), "https://underc0de.org/foro/");
    assert.equal(insNormalizar("//underc0de.org/x"), "https://underc0de.org/x");
    assert.equal(insNormalizar("otro/", desde), "https://underc0de.org/foro/hacking/tema-1/otro/");
    assert.equal(insNormalizar("otro.html", "https://underc0de.org/foro/a.php"), "https://underc0de.org/foro/otro.html");
    assert.equal(insNormalizar("?topic=1.0", "https://underc0de.org/foro/index.php"), "https://underc0de.org/foro/?topic=1.0");
    assert.equal(insNormalizar("/index.php?topic=5&amp;b=1"), "https://underc0de.org/index.php?topic=5&b=1");
    assert.equal(insNormalizar("  /foro/  "), "https://underc0de.org/foro/");
    for (const fuera of [
      "",
      "#arriba",
      "javascript:alert(1)",
      "mailto:a@b.c",
      "data:text/html,x",
      "https://evil.com/",
      "https://underc0de.org.evil.com/",
      "https://underc0de.org:8443/",
      "https://user@underc0de.org/",
      "https://evil.com\\@underc0de.org/",
      "https://underc0de.org\\@evil.com/",
      "//evil.com/x",
      "ftp://underc0de.org/",
      "https://underc0de.org/a\nb",
    ]) {
      assert.equal(insNormalizar(fuera, desde), null, fuera);
    }
  }));

test("insSaltear: acciones de SMF, sesiones y archivos", () => {
  for (const s of [
    "https://u.org/foro/index.php?action=login",
    "https://u.org/foro/index.php?topic=1.0;msg=5",
    "https://u.org/foro/index.php?PHPSESSID=abc",
    "https://u.org/foro/index.php?a=1&sesc=x",
    "https://u.org/login",
    "https://u.org/foro/register/",
    "https://u.org/img/logo.PNG",
    "https://u.org/a.js?v=2",
    "https://u.org/sitemap.xml",
  ]) {
    assert.equal(insSaltear(s), true, s);
  }
  for (const s of ["https://u.org/foro/", "https://u.org/foro/index.php?topic=1.0", "https://u.org/logins-y-mas", "https://u.org/a.json"]) {
    assert.equal(insSaltear(s), false, s);
  }
});

test("entidades y etiquetas: orden de atributos, comillas, mayúsculas, comentarios y scripts", () => {
  assert.equal(decodificarEntidades("a&amp;b &#x41;&#66; &aacute; &noexiste; &#0;"), "a&b AB á &noexiste; &#0;");
  const html = `<!-- <a href="/oculto"> --><A HREF='/uno?a=1&amp;b=2' class=x>1</A>
    <a class="y" href=/dos>2</a><a data-x="a>b" href="/tres">3</a>
    <script>var s = "<a href='/script'>";</script><STYLE>a{}</STYLE><a href="/cuatro" href="/no">4</a>`;
  const as = etiquetasHtml(html).filter((t) => t.nombre === "a").map((t) => t.attrs.href);
  assert.deepEqual(as, ["/uno?a=1&b=2", "/dos", "/tres", "/cuatro"]);
});

test("insAnalizar: título, meta, canonical, h1 y enlaces internos", () =>
  conSitio(() => {
    const html = `<!doctype html><html><head>
      <TITLE>  Underc0de &amp;  Foro
      de hacking </TITLE>
      <meta content="Descripción del sitio" NAME="Description">
      <meta name='robots' content='NOINDEX, follow'>
      <link href="/foro/" rel="Canonical">
      </head><body><h1>Uno</h1><H1 class="x">Dos</H1>
      <!-- <h1>no</h1> -->
      <a href="/foro/hacking/">h</a><a href="https://underc0de.org/foro/hacking/#c">dup</a>
      <a href="https://otro.com/">ext</a><a href="/foro/index.php?action=login">login</a><a>sin href</a>
      </body></html>`;
    const a = insAnalizar(html, "https://underc0de.org/");
    assert.equal(a.titulo, "Underc0de & Foro de hacking");
    assert.equal(a.descripcion, "Descripción del sitio");
    assert.equal(a.robots, "noindex, follow");
    assert.equal(a.canonical, "https://underc0de.org/foro/");
    assert.equal(a.h1, 2);
    assert.deepEqual(a.enlaces, ["https://underc0de.org/foro/hacking/"]);
    const vacio = insAnalizar("<p>nada</p>", "https://underc0de.org/");
    assert.deepEqual(vacio, { titulo: "", descripcion: "", robots: "", canonical: "", h1: 0, enlaces: [] });
  }));

test("insProblemasPagina: mismos mensajes que el PHP", () => {
  const base = { titulo: "Un título de largo correcto", descripcion: "d".repeat(100), robots: "", canonical: "", h1: 1, enlaces: [] };
  assert.deepEqual(insProblemasPagina(base, "https://u/", 100).problemas, []);
  const p = insProblemasPagina({ ...base, titulo: "", descripcion: "", h1: 0, robots: "noindex" }, "https://u/", 3500).problemas;
  assert.deepEqual(p, [
    "No tiene título (<title>).",
    "Sin meta description: Google arma el resumen solo.",
    "Marcada noindex: no aparece en Google.",
    "Sin encabezado H1.",
    "Lenta: 3.5 s.",
  ]);
  const q = insProblemasPagina({ ...base, titulo: "t".repeat(70), descripcion: "d".repeat(171), h1: 3, canonical: "https://u/otra/" }, "https://u/", 4000);
  assert.deepEqual(q.problemas, [
    "Título de 70 caracteres: Google corta alrededor de 60.",
    "Meta description de 171 caracteres (se corta alrededor de 155).",
    "Tiene 3 encabezados H1.",
    "El canonical apunta a otra URL: https://u/otra/",
    "Lenta: 4 s.",
  ]);
  assert.deepEqual(insProblemasPagina({ ...base, titulo: "Corto", canonical: "https://u" }, "https://u/", 0).problemas, ["Título muy corto (5 caracteres)."]);
  assert.equal(insEsErrorSmf("Un Error Ha Ocurrido!"), true);
  assert.equal(insProblemasPagina({ ...base, titulo: "Página no se encontró nada" }, "https://u/", 0).problemas[0].startsWith("Muestra una página de error"), true);
});

test("inspeccionarSitio: redirecciones dentro del sitio, enlaces rotos, títulos duplicados y soft 404", async () => {
  const antes = { ...process.env };
  process.env.INTEL_SITIO_URL = "https://underc0de.org/";
  delete process.env.INTEL_GOOGLE_CREDENCIALES;
  const pedidos: Array<[string, string | undefined]> = [];
  const pagina = (titulo: string, enlaces: string[]) =>
    `<title>${titulo}</title><meta name="description" content="${"d".repeat(80)}"><h1>x</h1>${enlaces.map((e) => `<a href="${e}">e</a>`).join("")}`;
  const r = (status: number, body = "", headers: Record<string, string> = {}) => ({ status, headers, body, cortado: false, error: null, ms: 5 });
  http_.usar(async (url: string, o?: HttpOpciones) => {
    pedidos.push([url, o?.method]);
    if (url === "https://underc0de.org/") return r(301, "", { location: "/inicio/" });
    if (url === "https://underc0de.org/inicio/") return r(200, pagina("Underc0de - Comunidad de hacking", ["/foro/", "/roto/", "/head-no/", "https://evil.com/x"]));
    if (url === "https://underc0de.org/foro/") return r(200, pagina("Underc0de - Comunidad de hacking", ["/roto/"]));
    if (url === "https://underc0de.org/afuera/") return r(302, "", { location: "https://evil.com/" });
    if (url === "https://underc0de.org/roto/") return r(404);
    if (url === "https://underc0de.org/head-no/") return o?.method === "HEAD" ? r(405) : r(200, "ok");
    if (url.startsWith("https://underc0de.org/foro/u0intel-pagina-inexistente-")) return r(200, "soft");
    throw new Error(`pedido inesperado: ${url}`);
  });
  try {
    const res = await inspeccionarSitio(["/afuera/", "https://evil.com/"], 5);
    assert.equal(res.sitio, "https://underc0de.org/");
    assert.equal(res.paginas_revisadas, 3);
    // Una sola redirección dentro del sitio no es un problema: se sigue y se analiza el destino.
    assert.ok(res.paginas_sin_problemas.includes("https://underc0de.org/"));
    assert.ok(pedidos.some(([u]) => u === "https://underc0de.org/inicio/"));
    const afuera = res.paginas_con_problemas.find((p: any) => p.url === "https://underc0de.org/afuera/") as any;
    assert.equal(afuera, undefined);
    assert.ok(res.paginas_sin_problemas.includes("https://underc0de.org/afuera/"));
    assert.ok(!pedidos.some(([u]) => u.includes("evil.com")));
    assert.deepEqual(res.enlaces_rotos, [{ enlace: "https://underc0de.org/roto/", codigo: 404, encontrado_en: "https://underc0de.org/" }]);
    assert.equal(res.enlaces_probados, 2);
    assert.deepEqual(
      pedidos.filter(([u]) => u.endsWith("/head-no/")).map(([, m]) => m),
      ["HEAD", "GET"],
    );
    assert.equal(res.problemas_del_sitio.length, 2);
    assert.match(res.problemas_del_sitio[0], /^2 páginas con el mismo título "Underc0de - Comunidad de hacking": https:\/\/underc0de.org\/, https:\/\/underc0de.org\/foro\/$/);
    assert.match(res.problemas_del_sitio[1], /soft 404/);
  } finally {
    http_.usar(null);
    process.env = antes;
  }
});
