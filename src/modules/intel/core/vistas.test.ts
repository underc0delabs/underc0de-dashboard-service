import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cantidadAlertas,
  erroresAgrupar,
  erroresClave,
  erroresPicos,
  estadoFuente,
  franjasHorarios,
  ga4MatrizSesiones,
  ga4SerieDiaria,
  gscFilasVista,
  horariosFilasExport,
  mesesDe,
  paginaQuery,
  participacion,
  quiereExportar,
  resumenFilasExport,
  tablaActividadDe,
  temasFiltros,
  temasParams,
  tipoErrorDe,
  tipoInformeDe,
  topFranjas,
  usuariosParams,
  vistaGscDe,
  type GrupoError,
} from "./vistas.js";

describe("intel/vistas: estado de fuentes y exportación", () => {
  it("estadoFuente distingue error de configuración y error real", () => {
    assert.deepEqual(estadoFuente({ ok: true, error: null, cache: true, obtenido: "2026-12-24T10:00:00.000Z" }), {
      ok: true,
      error: null,
      texto: null,
      config: false,
      obtenido: "2026-12-24T10:00:00.000Z",
      cache: true,
    });
    const nc = estadoFuente({ ok: false, error: "no_configurado", cache: false, obtenido: null });
    assert.equal(nc.config, true);
    assert.equal(nc.texto, "La conexión con el foro todavía no está configurada.");
    const x = estadoFuente({ ok: false, error: "http_502", cache: false, obtenido: null });
    assert.equal(x.config, false);
    assert.equal(x.texto, "El puente respondió con un error (http_502).");
    assert.equal(estadoFuente(null).error, "conexion");
  });

  it("quiereExportar solo con 1/csv/json", () => {
    assert.equal(quiereExportar({ export: "1" }), true);
    assert.equal(quiereExportar({ export: "csv" }), true);
    assert.equal(quiereExportar({ export: "json" }), true);
    assert.equal(quiereExportar({ export: "xlsx" }), false);
    assert.equal(quiereExportar({ export: ["1"] }), false);
    assert.equal(quiereExportar({}), false);
  });

  it("resumenFilasExport: indicadores + totales acumulados, null si falta", () => {
    const filas = resumenFilasExport({
      periodo: { usuarios_nuevos: 5, temas: 2, respuestas: 9, autores_activos: 4 },
      anterior: { usuarios_nuevos: 3, temas: 2 },
      totales: { usuarios_activados: 100, temas_publicos: 50 },
    });
    assert.equal(filas.length, 7);
    assert.deepEqual(filas[0], { indicador: "Usuarios nuevos", periodo: 5, anterior: 3 });
    assert.deepEqual(filas[2], { indicador: "Respuestas", periodo: 9, anterior: null });
    assert.deepEqual(filas[4], { indicador: "Páginas vistas (SMF)", periodo: null, anterior: null });
    assert.deepEqual(filas[5], { indicador: "usuarios_activados (acumulado)", periodo: 100, anterior: null });
  });
});

describe("intel/vistas: validación de la query", () => {
  it("meses, tabla, tipo de error, tipo de informe y vista de GSC con lista cerrada", () => {
    assert.equal(mesesDe("24"), 24);
    assert.equal(mesesDe("36"), 36);
    assert.equal(mesesDe("48"), 12);
    assert.equal(mesesDe(undefined), 12);
    assert.equal(tablaActividadDe("mes"), "mes");
    assert.equal(tablaActividadDe("otra"), "dia");
    assert.equal(tipoErrorDe("database"), "database");
    assert.equal(tipoErrorDe("x' OR 1=1"), "");
    assert.equal(tipoErrorDe("a".repeat(31)), "");
    assert.equal(tipoInformeDe("mensual"), "mensual");
    assert.equal(tipoInformeDe("anual"), "diario");
    assert.equal(vistaGscDe("ctr"), "ctr");
    assert.equal(vistaGscDe("constructor"), "consultas");
    assert.equal(vistaGscDe("__proto__"), "consultas");
  });

  it("paginaQuery: 1..4000, solo dígitos", () => {
    assert.equal(paginaQuery("3"), 3);
    assert.equal(paginaQuery("0"), 1);
    assert.equal(paginaQuery("99999"), 4000);
    assert.equal(paginaQuery("-2"), 1);
    assert.equal(paginaQuery("2abc"), 1);
    assert.equal(paginaQuery(undefined), 1);
  });

  it("temasFiltros + temasParams (y límite 100 al exportar)", () => {
    const f = temasFiltros({ orden: "respuestas", filtro: "todos", foro: "12", pag: "3" });
    assert.deepEqual(f, { orden: "respuestas", filtro: "todos", foro: 12, pagina: 3 });
    const p = temasParams({ desde: "2026-11-01", hasta: "2026-11-30" }, f, false);
    assert.deepEqual(p, { desde: "2026-11-01", hasta: "2026-11-30", orden: "respuestas", filtro: "todos", limite: 25, offset: 50, foro: 12 });
    assert.equal(temasParams({ desde: "a", hasta: "b" }, f, true).limite, 100);

    const def = temasFiltros({ orden: "toString", filtro: "x", foro: "12; DROP", pag: "x" });
    assert.deepEqual(def, { orden: "vistas", filtro: "creados", foro: 0, pagina: 1 });
    assert.equal("foro" in temasParams({ desde: "a", hasta: "b" }, def, false), false);
    assert.equal(temasFiltros({ foro: "9999999" }).foro, 0);
  });

  it("usuariosParams", () => {
    assert.deepEqual(usuariosParams({ desde: "a", hasta: "b" }, 2, false), { desde: "a", hasta: "b", limite: 25, offset: 25 });
    assert.equal(usuariosParams({ desde: "a", hasta: "b" }, 2, true).limite, 100);
  });
});

describe("intel/vistas: horarios", () => {
  const vacio = () => Array.from({ length: 7 }, () => new Array(24).fill(0));
  const d = { dias: ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"], temas: vacio(), respuestas: vacio() };
  d.temas[0][10] = 3; // lunes 10 h: 3 temas → 6
  d.respuestas[0][10] = 1; // + 1 = 7
  d.respuestas[4][22] = 9; // viernes 22 h: 9

  it("filas de exportación: 7 × 24, día y hora", () => {
    const filas = horariosFilasExport(d);
    assert.equal(filas.length, 168);
    assert.deepEqual(filas[10], { dia: "lun", hora: 10, temas: 3, respuestas: 1 });
  });

  it("participación pesa los temas doble y las franjas traen el detalle", () => {
    assert.equal(participacion(d)[0][10], 7);
    const f = franjasHorarios(d, 6);
    assert.deepEqual(f[0], { dia: "vie", hora: 22, valor: 9, temas: 0, respuestas: 9 });
    assert.deepEqual(f[1], { dia: "lun", hora: 10, valor: 7, temas: 3, respuestas: 1 });
    assert.equal(f.length, 2);
    assert.deepEqual(topFranjas(vacio(), d.dias), []);
  });

  it("GA4 dayOfWeek 0 = domingo → índice 6", () => {
    const m = ga4MatrizSesiones([
      { dayOfWeek: "0", hour: "23", sessions: 5 },
      { dayOfWeek: "1", hour: "0", sessions: 2 },
      { dayOfWeek: "1", hour: "0", sessions: 3 },
      { dayOfWeek: "9", hour: "99", sessions: 3 },
    ]);
    assert.equal(m[6][23], 5);
    assert.equal(m[0][0], 5);
  });
});

describe("intel/vistas: errores del foro", () => {
  const g = (o: Partial<GrupoError>): GrupoError => ({
    tipo: "database",
    mensaje: "x",
    archivo: "Subs.php",
    linea: 10,
    cantidad: 1,
    primero: "2026-12-01 10:00:00",
    ultimo: "2026-12-01 10:00:00",
    url: null,
    ...o,
  });

  it("la clave ignora números/códigos y el usuario en errores 'user'", () => {
    assert.equal(erroresClave(g({ mensaje: "Fallo en tema 1234 hash a1b2c3" })), "database|Fallo en tema # hash #|Subs.php|10");
    assert.equal(erroresClave(g({ tipo: "user", mensaje: "Intento de login - pepe", archivo: null, linea: null })), "user|Intento de login - (usuario)||");
  });

  it("agrupa, suma, conserva hasta 3 ejemplos/urls y ordena por cantidad y último", () => {
    const out = erroresAgrupar([
      g({ mensaje: "Error 1", cantidad: 2, url: "https://f/a", primero: "2026-12-02 00:00:00", ultimo: "2026-12-03 00:00:00" }),
      g({ mensaje: "Error 2", cantidad: 3, url: "https://f/a", primero: "2026-12-01 00:00:00", ultimo: "2026-12-02 00:00:00" }),
      g({ mensaje: "Error 3", cantidad: 1, url: "https://f/b" }),
      g({ mensaje: "Error 4", cantidad: 1, url: "https://f/c" }),
      g({ mensaje: "Error 5", cantidad: 1, url: "https://f/d" }),
      g({ tipo: "critical", mensaje: "Otro", cantidad: 7, ultimo: "2026-11-01 00:00:00" }),
      g({ tipo: "general", mensaje: "Otro", cantidad: 7, ultimo: "2026-11-05 00:00:00" }),
    ]);
    assert.equal(out.length, 3);
    assert.equal(out[0].tipo, "database");
    assert.equal(out[0].cantidad, 8);
    assert.equal(out[0].patron, "Error #");
    assert.deepEqual(out[0].ejemplos, ["Error 1", "Error 2", "Error 3"]);
    assert.deepEqual(out[0].urls, ["https://f/a", "https://f/b", "https://f/c"]);
    assert.equal(out[0].primero, "2026-12-01 00:00:00");
    assert.equal(out[0].ultimo, "2026-12-03 00:00:00");
    assert.equal(out[1].tipo, "general"); // empate en cantidad: gana el más reciente
    assert.equal(out[2].tipo, "critical");
  });

  it("picos: media + 2 desvíos, al menos 10 y 7 días", () => {
    const dias = Array.from({ length: 10 }, (_, i) => ({ fecha: `2026-12-${String(i + 1).padStart(2, "0")}`, cantidad: 2 }));
    dias[5].cantidad = 40;
    assert.deepEqual(erroresPicos(dias), [{ fecha: "2026-12-06", cantidad: 40 }]);
    assert.deepEqual(erroresPicos(dias.slice(0, 6)), []);
    const bajos = dias.map((x) => ({ ...x, cantidad: x.cantidad === 40 ? 9 : 0 }));
    assert.deepEqual(erroresPicos(bajos), []);
  });
});

describe("intel/vistas: Google", () => {
  it("serie diaria de GA4 completa el rango con ceros", () => {
    const s = ga4SerieDiaria([{ fecha: "2026-12-02", sessions: 4, screenPageViews: 9, activeUsers: 3 }], "2026-12-01", 3);
    assert.deepEqual(s.etiquetas, ["01/12", "02/12", "03/12"]);
    assert.deepEqual(s.sesiones, [0, 4, 0]);
    assert.deepEqual(s.vistas, [0, 9, 0]);
    assert.deepEqual(s.usuarios, [0, 3, 0]);
  });

  it("gscFilasVista elige la fuente y las funciones de cada vista", () => {
    const fn = {
      oportunidades: (f: any[]) => f.filter((x) => x.query === "b"),
      bajoCtr: (f: any[]) => f.slice(0, 1),
      tendencias: () => ({ suben: [{ query: "s" }], bajan: [{ query: "b" }] }),
    };
    const c = [{ query: "a" }, { query: "b" }];
    const p = [{ page: "1" }, { page: "2" }];
    assert.deepEqual(gscFilasVista("consultas", c, p, null, fn), c);
    assert.deepEqual(gscFilasVista("paginas", c, p, null, fn), p);
    assert.deepEqual(gscFilasVista("oportunidades", c, p, null, fn), [{ query: "b" }]);
    assert.deepEqual(gscFilasVista("ctr", c, p, null, fn), [{ page: "1" }]);
    assert.deepEqual(gscFilasVista("tendencias", c, p, [], fn), [{ query: "s" }, { query: "b" }]);
    assert.deepEqual(gscFilasVista("tendencias", c, p, null, fn), []);
  });
});

describe("intel/vistas: informes", () => {
  it("cantidadAlertas tolera JSON roto", () => {
    assert.equal(cantidadAlertas('[{"nivel":"alta","texto":"x"},{"nivel":"media","texto":"y"}]'), 2);
    assert.equal(cantidadAlertas("[]"), 0);
    assert.equal(cantidadAlertas("{roto"), 0);
    assert.equal(cantidadAlertas(null), 0);
    assert.equal(cantidadAlertas([1]), 1);
  });
});
