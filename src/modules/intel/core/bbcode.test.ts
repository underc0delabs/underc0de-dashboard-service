import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bbcodePeligroso } from "./bbcode.js";

describe("bbcodePeligroso", () => {
  it("acepta BBCode normal", () => {
    assert.deepEqual(
      bbcodePeligroso("[b]Hola[/b] [url=https://underc0de.org/]foro[/url] [url]http://a.b/c[/url] [img]https://upload.wikimedia.org/x.png[/img] [code]javascript:alert(1)[/code]"),
      [],
    );
    assert.deepEqual(bbcodePeligroso(null), []);
  });

  it("rechaza etiquetas peligrosas", () => {
    assert.equal(bbcodePeligroso("[html]<script>x</script>[/html]").length, 1);
    assert.equal(bbcodePeligroso("[ IFRAME src=x]").length, 1);
    assert.equal(bbcodePeligroso("[/embed]").length, 1);
  });

  it("rechaza esquemas no http en enlaces", () => {
    assert.equal(bbcodePeligroso("[url=javascript:alert(1)]x[/url]").length, 1);
    assert.equal(bbcodePeligroso('[url="java\tscript:alert(1)"]x[/url]').length, 1);
    assert.equal(bbcodePeligroso("[url]data:text/html,x[/url]").length, 1);
    assert.equal(bbcodePeligroso("[img]vbscript:x[/img]").length, 1);
    assert.deepEqual(bbcodePeligroso("[url=/index.php?topic=1]x[/url]"), []);
  });
});
