import { bbcodePeligroso } from "../core/bbcode.js";
import { intelConfig } from "../core/config.js";
import { http_ } from "./http.js";
import { puente } from "./puente.js";

/**
 * Reglas de los artículos que redactan los agentes (igual que intel/redaccion.php). Un borrador
 * solo pasa la revisión técnica (READY_FOR_APPROVAL) si cumple: foro público elegido, extensión
 * de artículo largo, imágenes de Wikimedia Commons que existen de verdad y tamaño que entra en un
 * mensaje de SMF. La publicación sigue siendo de un admin.
 */
export const REDACCION_MIN_PALABRAS = 3500; // objetivo: ~5000
export const REDACCION_IMG_MIN = 2;
export const REDACCION_IMG_MAX = 12;
/** smf_messages.body es TEXT (65.535 bytes) y SMF guarda el texto escapado. */
export const REDACCION_MAX_BYTES = 64000;
export const IMG_HOSTS = ["upload.wikimedia.org", "thumb.wikimedia.org"];

/** Palabras del texto visible (sin etiquetas BBCode ni URLs). */
export const textoPalabras = (bbcode: string): number => {
  let t = bbcode.replace(/\[(img|url)[^\]]*\][\s\S]*?\[\/\1\]/gi, " ");
  t = t.replace(/\[\/?[a-z*]+[^\]]{0,200}\]/gi, " ");
  t = t.replace(/https?:\/\/\S+/gi, " ");
  return (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
};

/** URLs de las imágenes [img] del texto (sin repetir). */
export const textoImagenes = (bbcode: string): string[] => {
  const out = new Set<string>();
  for (const m of bbcode.matchAll(/\[img[^\]]{0,60}\]\s*([^[\s]{1,500})\s*\[\/img\]/gi)) out.add(m[1]);
  return [...out];
};

export const imgHostPermitido = (url: string): boolean => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && IMG_HOSTS.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
};

/** ¿La URL responde 200 con una imagen? (HEAD, sin seguir redirecciones, solo https e IPv4). */
export const imgExiste = async (url: string): Promise<boolean> => {
  if (!imgHostPermitido(url)) return false;
  const r = await http_.pedir(url, {
    method: "HEAD",
    timeoutMs: 15_000,
    ipv4: true,
    headers: { "User-Agent": "Underc0deIntel/1.0 (https://underc0de.org/; panel de administración)" },
  });
  return r.status === 200 && String(r.headers["content-type"] ?? "").toLowerCase().startsWith("image/");
};

/** Foros públicos: Map id → "Categoría › Nombre" (vacío si el puente no responde). */
export const forosPublicos = async (): Promise<Map<number, string>> => {
  const foros = new Map<number, string>();
  const r = await puente("foros", {});
  for (const f of r.ok ? (r.datos?.foros ?? []) : []) {
    if (f && f.id_board !== undefined) {
      const nombre = `${f.categoria ?? ""} › ${f.nombre ?? ""}`.replace(/^[\s›]+|[\s›]+$/g, "");
      foros.set(Number(f.id_board), nombre);
    }
  }
  return foros;
};

/** Error si el foro no es público (o null si está bien). Si no se puede consultar, falla cerrado. */
export const foroInvalido = async (board: number): Promise<string | null> => {
  const foros = await forosPublicos();
  if (!foros.size) return "No se pudo verificar que el foro sea público (el puente no respondió). Probá de nuevo más tarde.";
  if (!foros.has(board)) {
    return `El foro ${board} no existe o no es público. Elegí uno de forum_get_board_statistics.`;
  }
  return null;
};

/** Bytes del texto como lo guarda SMF (htmlspecialchars con ENT_QUOTES). */
export const bytesSmf = (s: string): number =>
  Buffer.byteLength(s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;"), "utf8");

/** Problemas que impiden aprobar el borrador en la revisión técnica. Lista vacía = cumple. */
export const redaccionProblemas = async (
  b: { contenido?: string | null; board_id?: number | null; titulo?: string | null },
  verificarImagenes = true,
): Promise<string[]> => {
  const p: string[] = [];
  const contenido = String(b.contenido ?? "");
  if (!b.board_id) {
    p.push("Falta elegir el foro donde se va a publicar (board_id).");
  } else {
    const e = await foroInvalido(Number(b.board_id));
    if (e) p.push(e);
  }
  const palabras = textoPalabras(contenido);
  if (palabras < REDACCION_MIN_PALABRAS) {
    p.push(`Tiene ${palabras} palabras: el mínimo es ${REDACCION_MIN_PALABRAS} (objetivo: unas 5000).`);
  }
  const imgs = textoImagenes(contenido);
  if (imgs.length < REDACCION_IMG_MIN || imgs.length > REDACCION_IMG_MAX) {
    p.push(`Tiene ${imgs.length} imágenes: tienen que ser entre ${REDACCION_IMG_MIN} y ${REDACCION_IMG_MAX}.`);
  }
  for (const u of imgs) {
    if (!imgHostPermitido(u)) {
      p.push(`Imagen de una fuente no permitida: ${u} (solo Wikimedia Commons: https://upload.wikimedia.org/ o https://thumb.wikimedia.org/).`);
    } else if (verificarImagenes && intelConfig.verificarImagenes() && !(await imgExiste(u))) {
      p.push(`La imagen no existe o no es una imagen: ${u}`);
    }
  }
  p.push(...bbcodePeligroso(contenido), ...bbcodePeligroso((b as { titulo?: unknown }).titulo));
  const bytes = bytesSmf(contenido);
  if (bytes > REDACCION_MAX_BYTES) {
    p.push(`Es demasiado largo para un mensaje del foro (${bytes} bytes; máximo ${REDACCION_MAX_BYTES}). Acortá o pasá código largo a un enlace.`);
  }
  return p;
};
