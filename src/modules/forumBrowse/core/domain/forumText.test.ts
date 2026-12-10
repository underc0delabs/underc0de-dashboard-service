import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bbcodeToPlainText, buildSnippet, decodeEntities, plainInline, sanitizeBbc } from "./forumText.js";

describe("forumBrowse - BBCode a texto plano", () => {
  it("quita formato y respeta saltos de línea", () => {
    assert.equal(
      bbcodeToPlainText("[b]Hola[/b] [color=red]mundo[/color]<br />segunda [i]línea[/i]"),
      "Hola mundo\nsegunda línea",
    );
  });

  it("decodifica entidades una sola vez", () => {
    assert.equal(decodeEntities("&amp;lt;b&amp;gt; &lt;i&gt; &#039;x&#39; &quot;y&quot; &#x41;"), "&lt;b&gt; <i> 'x' \"y\" A");
    assert.equal(bbcodeToPlainText("a &amp;amp; b"), "a &amp; b");
    assert.equal(decodeEntities("&#0; &#xD800; &#9999999;"), "  ");
  });

  it("las citas salen como líneas \"> \" (anidadas también)", () => {
    const body =
      "[quote author=pepe link=msg=1 date=1]Primero<br />[quote=juan]adentro[/quote]fin[/quote]Respuesta";
    assert.equal(bbcodeToPlainText(body), "> pepe escribió:\n> Primero\n> > juan escribió:\n> > adentro\n> fin\nRespuesta");
  });

  it("el código queda como texto (sin interpretar BBCode adentro)", () => {
    const body = "Mirá:[code]if (a &lt; b) {<br />&nbsp; echo &quot;[b]x[/b]&quot;;<br />}[/code]listo";
    assert.equal(bbcodeToPlainText(body), 'Mirá:\nif (a < b) {\n  echo "[b]x[/b]";\n}\nlisto');
  });

  it("código dentro de una cita también lleva \"> \"", () => {
    assert.equal(bbcodeToPlainText("[quote]ver[code]ls -la[/code][/quote]"), "> ver\n> ls -la");
  });

  it("links: texto + url solo si es http(s)", () => {
    assert.equal(bbcodeToPlainText("[url=https://underc0de.org]foro[/url]"), "foro (https://underc0de.org)");
    assert.equal(bbcodeToPlainText("[url]https://x.org/a?b=1&amp;c=2[/url]"), "https://x.org/a?b=1&c=2");
    assert.equal(bbcodeToPlainText("[url=javascript:alert(1)]clic[/url]"), "clic");
    assert.equal(bbcodeToPlainText("[img]https://x/y.png[/img]"), "[imagen]");
    assert.equal(bbcodeToPlainText("[list][*]uno[*]dos[/list]"), "• uno\n• dos");
  });

  it("payloads XSS salen como texto plano, sin marcado ejecutable", () => {
    // Lo que el usuario escribió como "<script>" (SMF lo guarda escapado) se ve como texto.
    assert.equal(
      bbcodeToPlainText("&lt;script&gt;alert(1)&lt;/script&gt;"),
      "<script>alert(1)</script>",
    );
    // HTML real en el cuerpo (p. ej. [html] de un admin) se quita.
    assert.equal(bbcodeToPlainText('<img src=x onerror="alert(1)">hola<script>x()</script>'), "holax()");
    // BBCode raro no rompe ni deja etiquetas.
    const out = bbcodeToPlainText('[url="javascript:alert(1)"]a[/url][img onerror=alert(1)]x[/img][size=999]b[/size]');
    assert.equal(out, "a[imagen]b");
    // Marcadores internos y controles del usuario se descartan.
    assert.equal(bbcodeToPlainText("a\uE000b\uE001c\uE0020\uE003d\u202Ee\u0000f"), "abc0def");
  });

  it("plainInline para asuntos y nombres", () => {
    assert.equal(plainInline("Re: &lt;b&gt;Ayuda&lt;/b&gt; con [b]nmap[/b]"), "Re: <b>Ayuda</b> con nmap");
    assert.equal(plainInline('<a href="x">Hacking</a> &amp; Seguridad'), "Hacking & Seguridad");
    assert.equal(plainInline(null), "");
  });

  it("el texto sin etiquetas conocidas queda igual", () => {
    assert.equal(bbcodeToPlainText("array[0] y [sic]"), "array[0] y [sic]");
  });
});

describe("forumBrowse - fragmentos", () => {
  const long = `${"relleno ".repeat(60)}acá está el Exploit que buscás ${"cola ".repeat(60)}`;

  it("~200 caracteres alrededor de la primera coincidencia", () => {
    const s = buildSnippet(long, ["exploit"]);
    assert.ok(s.includes("Exploit"), s);
    assert.ok(s.startsWith("…") && s.endsWith("…"), s);
    assert.ok(s.length <= 205, String(s.length));
  });

  it("matchea sin acentos ni mayúsculas", () => {
    assert.ok(buildSnippet(`${"x ".repeat(200)}Configuración rápida ${"y ".repeat(200)}`, ["configuracion"]).includes("Configuración"));
  });

  it("sin coincidencia: el comienzo; texto corto: entero", () => {
    assert.ok(buildSnippet(long, ["nada"]).startsWith("relleno"));
    assert.equal(buildSnippet("[b]corto[/b]<br />texto", ["x"]), "corto texto");
  });

  it("deja afuera las citas y no devuelve marcado", () => {
    assert.equal(buildSnippet("[quote]viejo[/quote]&lt;b&gt;nuevo&lt;/b&gt;", []), "<b>nuevo</b>");
  });

  it("sin [imagen]/[adjunto]/[video] ni URLs largas, espacios colapsados", () => {
    assert.equal(
      buildSnippet("[img]https://i.imgur.com/abc.png[/img]<br /><br />La empresa [attach id=3]x[/attach] lanzó", []),
      "La empresa lanzó",
    );
    assert.equal(buildSnippet("Mirá [youtube]abc[/youtube]   esto", []), "Mirá esto");
    assert.equal(
      buildSnippet("Fuente: https://www.ejemplo.com/noticias/2024/una-nota-muy-larga?utm=1 y https://x.org/a", []),
      "Fuente: ejemplo.com y https://x.org/a",
    );
    assert.equal(
      buildSnippet("[url=https://underc0de.org/foro/seguridad-informatica/un-tema-largo/]leé[/url] esto", []),
      "leé (underc0de.org) esto",
    );
    // El cuerpo completo (no fragmento) mantiene los marcadores.
    assert.equal(bbcodeToPlainText("[img]https://x/y.png[/img]"), "[imagen]");
  });

  it("sanitizeBbc deja el BBCode y los <br /> pero neutraliza otro HTML", () => {
    assert.equal(sanitizeBbc("[b]a[/b]<br />b<BR>c<br/>"), "[b]a[/b]<br />b<BR>c<br/>");
    assert.equal(sanitizeBbc('<a href="javascript:x">y</a><brx>'), '&lt;a href="javascript:x">y&lt;/a>&lt;brx>');
    assert.equal(sanitizeBbc("a\r\nb\u2066c\uFEFFd\uE001"), "a\nbcd");
    assert.equal(sanitizeBbc(`${"x".repeat(9)}\uD83D\uDE00`, 10), "x".repeat(9));
    assert.equal(sanitizeBbc(undefined), "");
  });
});

describe("forumBrowse - mensajes armados para colgar el parser", () => {
  const payloads: Record<string, string> = {
    "url sin cierre": "[url=https://a]x".repeat(4000),
    "url sin ] ": "[url=".repeat(13000),
    "code sin cierre": "[code]a".repeat(9000),
    "quote sin cierre": "[quote]a".repeat(8000),
    "quote anidado": "[quote]".repeat(3000) + "x" + "[/quote]".repeat(3000),
    "img sin ]": "[img ".repeat(13000),
    "espacios": " ".repeat(64000) + "x",
    "saltos en código": "[code]" + "<br />".repeat(10000) + "x" + "\n".repeat(10000) + "[/code]",
    "html sin cierre": "<".repeat(64000),
    "br + quote": "<br />".repeat(5000) + "[quote]a[/quote]".repeat(2000),
    "entidades": "&#".repeat(30000),
  };
  for (const [name, body] of Object.entries(payloads)) {
    it(`${name}: termina rápido`, () => {
      const t0 = Date.now();
      bbcodeToPlainText(body);
      buildSnippet(body, ["a", "x"]);
      const ms = Date.now() - t0;
      assert.ok(ms < 1500, `${name}: ${ms} ms`);
    });
  }
});
