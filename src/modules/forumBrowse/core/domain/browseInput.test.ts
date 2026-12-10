import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildBooleanQuery,
  parseBoardId,
  parsePage,
  parseSearchQuery,
  parseSort,
  parseTopicId,
  searchWords,
  subjectLikePatterns,
} from "./browseInput.js";

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return { code: (e as any).code, status: (e as any).status };
  }
  return null;
};

describe("forumBrowse - validación de entrada", () => {
  it("q: 3..100 caracteres después de trim, si no 400 UC-FRM-003", () => {
    assert.equal(parseSearchQuery("  nmap  "), "nmap");
    assert.equal(parseSearchQuery("a   b\tc"), "a b c");
    for (const bad of [undefined, "", "  ab  ", "x".repeat(101), ["nmap", "x"], { $gt: "" }, 123]) {
      assert.deepEqual(code(() => parseSearchQuery(bad)), { code: "UC-FRM-003", status: 400 }, String(bad));
    }
    assert.equal(parseSearchQuery("x".repeat(100)).length, 100);
    // Controles y caracteres invisibles no cuentan.
    assert.deepEqual(code(() => parseSearchQuery("a\u0000\u200B")), { code: "UC-FRM-003", status: 400 });
    // Tope duro antes de normalizar.
    assert.deepEqual(code(() => parseSearchQuery(" ".repeat(1000) + "nmap")), { code: "UC-FRM-003", status: 400 });
  });

  it("page: entero en rango, por defecto 1", () => {
    assert.equal(parsePage(undefined, 10), 1);
    assert.equal(parsePage("", 10), 1);
    assert.equal(parsePage("10", 10), 10);
    for (const bad of ["0", "11", "-1", "1.5", "1e1", "0x2", " 2a", ["1"], "99999999999"]) {
      assert.deepEqual(code(() => parsePage(bad, 10)), { code: "UC-FRM-005", status: 400 }, String(bad));
    }
  });

  it("board: id numérico opcional", () => {
    assert.equal(parseBoardId(undefined), undefined);
    assert.equal(parseBoardId("121"), 121);
    for (const bad of ["abc", "1 OR 1=1", "-5", "0", "121;DROP", ["1", "2"]]) {
      assert.deepEqual(code(() => parseBoardId(bad)), { code: "UC-FRM-004", status: 400 }, String(bad));
    }
  });

  it("sort: recent | unanswered | popular", () => {
    assert.equal(parseSort(undefined), "recent");
    assert.equal(parseSort("unanswered"), "unanswered");
    assert.equal(parseSort("popular"), "popular");
    assert.deepEqual(code(() => parseSort("POPULAR")), { code: "UC-FRM-006", status: 400 });
    assert.deepEqual(code(() => parseSort("views")), { code: "UC-FRM-006", status: 400 });
    assert.deepEqual(code(() => parseSort(["recent"])), { code: "UC-FRM-006", status: 400 });
  });

  it("topic id obligatorio y numérico", () => {
    assert.equal(parseTopicId("42"), 42);
    for (const bad of [undefined, "", "status", "4.2", "1;--"]) {
      assert.deepEqual(code(() => parseTopicId(bad)), { code: "UC-FRM-001", status: 400 }, String(bad));
    }
  });
});

describe("forumBrowse - términos de búsqueda en modo booleano", () => {
  it("arma +palabra* con palabras de 4 o más letras", () => {
    assert.equal(buildBooleanQuery(searchWords("Cómo usar Metasploit en Kali")), "+cómo* +usar* +metasploit* +kali*");
    assert.equal(buildBooleanQuery(searchWords("sql en php")), null);
  });

  it("ningún operador booleano llega a la expresión", () => {
    const hostile = [
      '+nmap -windows',
      '"exploit kit"',
      'nmap*) (OR 1=1',
      '~bypass <waf> @distance',
      "' OR '1'='1",
      '\\"); DROP TABLE smf_messages; --',
      'nmap@4 +++---<<>>~~**""((',
      "pass\u0000word\u202Eabc",
    ];
    for (const q of hostile) {
      const expr = buildBooleanQuery(searchWords(q));
      if (expr === null) continue;
      for (const term of expr.split(" ")) {
        assert.match(term, /^\+[\p{L}\p{N}_]+\*$/u, `${q} -> ${expr}`);
      }
    }
    assert.equal(buildBooleanQuery(searchWords('"exploit kit"')), "+exploit*");
    assert.equal(buildBooleanQuery(searchWords("+nmap -windows")), "+nmap* +windows*");
    assert.equal(buildBooleanQuery(searchWords('\\"); DROP TABLE smf_messages; --')), "+drop* +table* +smf_messages*");
  });

  it("palabras sin repetir, máximo 8 y de hasta 40 caracteres", () => {
    assert.deepEqual(searchWords("Linux linux LINUX"), ["linux"]);
    assert.equal(searchWords("uno dos tres cuatro cinco seis siete ocho nueve diez").length, 8);
    assert.deepEqual(searchWords(`${"a".repeat(41)} kali`), ["kali"]);
    assert.deepEqual(searchWords("___ ok"), ["ok"]);
  });

  it("patrones LIKE para el asunto escapan comodines y saltean letras sueltas", () => {
    assert.deepEqual(subjectLikePatterns(searchWords("C++ en mi_red")), ["%en%", "%mi\\_red%"]);
    assert.deepEqual(subjectLikePatterns(searchWords("100% gratis")), ["%100%", "%gratis%"]);
  });
});
