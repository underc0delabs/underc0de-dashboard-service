import { nombreClave } from "./comparativo.js";

/**
 * Ediciones históricas (2024, 2025) cargadas desde el sitio público underc0deday.com
 * (relevamiento-ucday/datos/historico.json). Solo hay nombres de empresas, rol en el sitio
 * (sponsor, aliado, "otro") y a veces la web: nada de montos, niveles, staff ni asistentes.
 *
 * Coincidencias entre años (para nuevas / recurrentes en el comparativo):
 * - FUERTES (se vinculan con origen_id): mismo nombre normalizado (nombreClave), mismo nombre sin
 *   espacios ("TiendaOP" = "Tienda OP"), mismo dominio web o mismo usuario de Instagram.
 * - DUDOSAS (NO se vinculan; van al reporte para que el dueño las revise): un nombre contiene al
 *   otro, o comparten todas las palabras significativas del más corto.
 */

export const NOTA_PARCIAL = "Edición histórica: solo empresas del sitio público, sin montos.";

export type EmpresaHist = { nombre: string; web: string | null; instagram: string | null; rol: string; nivel: string | null };
export type EdicionHist = {
  anio: number;
  nombre: string;
  fecha: string | null;
  nota: string;
  soloVerificacion: boolean;
  empresas: EmpresaHist[];
  omitidas: string[];
};

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};

const fechaOk = (v: unknown): string | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
};

/** URL http(s) sin credenciales; si no, null. */
export const urlOk = (v: unknown): string | null => {
  const s = str(v, 255);
  if (!s) return null;
  try {
    const u = new URL(s);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return null;
    return u.toString().slice(0, 255);
  } catch {
    return null;
  }
};

const REDES = /(^|\.)(instagram\.com|facebook\.com|fb\.com|linktr\.ee|twitter\.com|x\.com|linkedin\.com|tiktok\.com|youtube\.com|wa\.me|whatsapp\.com)$/;

/** Dominio de la web propia ("miempresa.com"), o null si es una red social. */
export const dominioDe = (web: unknown): string | null => {
  const u = urlOk(web);
  if (!u) return null;
  const h = new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  return REDES.test(h) ? null : h;
};

/** Usuario de Instagram desde un link o un "@usuario". */
export const instagramDe = (v: unknown): string | null => {
  const s = str(v, 255);
  if (!s) return null;
  const m = /instagram\.com\/([A-Za-z0-9._]{1,30})/i.exec(s) || /^@?([A-Za-z0-9._]{1,30})$/.exec(s);
  if (!m) return null;
  const h = m[1].toLowerCase().replace(/\.+$/, "");
  return ["p", "reel", "explore", "stories", "accounts"].includes(h) || !h ? null : h;
};

const ROL_PRIORIDAD: Record<string, number> = { sponsor: 3, expositor: 2, aliado: 1 };

/** Valida y limpia el JSON. Lanza si el formato no sirve. */
export const parseHistorico = (raw: unknown): EdicionHist[] => {
  const eds = (raw as any)?.ediciones;
  if (!Array.isArray(eds) || eds.length > 50) throw new Error("historico.json: falta la lista «ediciones».");
  const out: EdicionHist[] = [];
  for (const e of eds) {
    const anio = Number(e?.anio);
    if (!Number.isInteger(anio) || anio < 2000 || anio > 2100) throw new Error(`historico.json: año inválido (${String(e?.anio).slice(0, 20)}).`);
    if (!Array.isArray(e.empresas) || e.empresas.length > 2000) throw new Error(`historico.json ${anio}: falta la lista «empresas».`);
    const fuente = Array.isArray(e.fuente) ? e.fuente.map((x: unknown) => str(x, 120)).filter(Boolean).join(", ") : str(e.fuente, 300);
    const lugar = str(e.lugar, 200);
    const notas = typeof e.notas === "string" ? e.notas.replace(/\r/g, "").trim().slice(0, 6000) : "";
    const nota = [NOTA_PARCIAL, lugar ? `Lugar: ${lugar}.` : "", fuente ? `Fuente: underc0deday.com (${fuente}).` : "", notas].filter(Boolean).join("\n\n");
    const porClave = new Map<string, EmpresaHist>();
    const omitidas: string[] = [];
    for (const x of e.empresas) {
      const nombre = str(x?.nombre, 180);
      const rol = (str(x?.rol, 40) ?? "otro").toLowerCase();
      if (!nombre) {
        omitidas.push("(sin nombre)");
        continue;
      }
      if (rol === "organizador") {
        omitidas.push(`${nombre} (organizador)`);
        continue;
      }
      if (/^sin identificar/i.test(nombre)) {
        omitidas.push(`${nombre} (sin identificar)`);
        continue;
      }
      const k = nombreClave(nombre);
      if (!k) {
        omitidas.push(`${nombre} (nombre vacío al normalizar)`);
        continue;
      }
      const web = urlOk(x?.web);
      const ig = instagramDe(x?.web) ?? instagramDe(x?.instagram);
      const emp: EmpresaHist = {
        nombre,
        web: web && !instagramDe(web) ? web : null,
        instagram: ig ? `https://www.instagram.com/${ig}/` : null,
        rol,
        nivel: str(x?.nivel, 80),
      };
      const prev = porClave.get(k);
      if (prev) {
        // Repetida en el mismo año: queda una, con el rol "más alto" y lo que falte.
        if ((ROL_PRIORIDAD[rol] ?? 0) > (ROL_PRIORIDAD[prev.rol] ?? 0)) (prev.rol = rol), (prev.nivel = emp.nivel ?? prev.nivel);
        prev.web = prev.web ?? emp.web;
        prev.instagram = prev.instagram ?? emp.instagram;
        omitidas.push(`${nombre} (repetida en ${anio})`);
        continue;
      }
      porClave.set(k, emp);
    }
    out.push({
      anio,
      nombre: str(e.nombre, 120) ?? `Underc0de Day ${anio}`,
      fecha: fechaOk(e.fecha),
      nota,
      soloVerificacion: e.solo_verificacion === true,
      empresas: [...porClave.values()],
      omitidas,
    });
  }
  return out.sort((a, b) => a.anio - b.anio);
};

export type Candidata = { id: number; edicion_id: number; origen_id: number | null; nombre: string; web: string | null; instagram: string | null };

const pegado = (k: string) => k.replace(/ /g, "");
const palabras = (k: string) => k.split(" ").filter((w) => w.length >= 3);

/** Coincidencia fuerte con alguna candidata (o null) + las dudosas (para el reporte). */
export const buscarCoincidencia = (
  e: { nombre: string; web: string | null; instagram: string | null },
  candidatas: Candidata[],
): { match: Candidata | null; por: string | null; dudosas: Candidata[] } => {
  const k = nombreClave(e.nombre);
  const dom = dominioDe(e.web);
  const ig = instagramDe(e.instagram);
  let match: Candidata | null = null;
  let por: string | null = null;
  for (const c of candidatas) {
    const kc = nombreClave(c.nombre);
    let p: string | null = null;
    if (k && kc === k) p = "nombre";
    else if (k && pegado(kc) === pegado(k) && pegado(k).length >= 4) p = "nombre";
    else if (dom && dominioDe(c.web) === dom) p = "web";
    else if (ig && (instagramDe(c.instagram) === ig || instagramDe(c.web) === ig)) p = "instagram";
    // La más antigua primero (id más chico) para que la raíz sea estable.
    if (p && (!match || c.id < match.id)) (match = c), (por = p);
  }
  const dudosas: Candidata[] = [];
  if (!match && k) {
    const pk = pegado(k);
    const wk = palabras(k);
    for (const c of candidatas) {
      const kc = nombreClave(c.nombre);
      const pc = pegado(kc);
      if (!kc) continue;
      const corto = pk.length <= pc.length ? pk : pc;
      const largo = pk.length <= pc.length ? pc : pk;
      const wc = palabras(kc);
      const [wa, wb] = wk.length <= wc.length ? [wk, wc] : [wc, wk];
      const contiene = corto.length >= 4 && largo.includes(corto);
      const comparte = wa.length > 0 && wa.every((w) => wb.includes(w));
      if (contiene || comparte) dudosas.push(c);
    }
  }
  return { match, por, dudosas: dudosas.slice(0, 5) };
};
