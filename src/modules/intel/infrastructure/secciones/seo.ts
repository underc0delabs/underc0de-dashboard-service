import { crearSeccionRec } from "./recomendaciones.js";
import type { IntelSeccion } from "./tipos.js";

/**
 * Sección "SEO y GEO" (antes intel/vistas/seo.php): recomendaciones de los agentes SEO, GEO y de
 * optimización de publicaciones. Misma vista y mismas acciones que Recomendaciones
 * (rec_estado, preparar_cambios, rec_aprobar_todo), filtradas a esos agentes.
 */
export const SEO_AGENTES = ["seo-analyst", "geo-analyst", "post-optimizer"] as const;

export const seccion: IntelSeccion = crearSeccionRec("seo", SEO_AGENTES);
