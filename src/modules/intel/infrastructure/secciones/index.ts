import type { IntelSeccion } from "./tipos.js";
import { seccion as plan } from "./plan.js";
import { seccion as resumen } from "./resumen.js";
import { seccion as actividad } from "./actividad.js";
import { seccion as horarios } from "./horarios.js";
import { seccion as temas } from "./temas.js";
import { seccion as usuarios } from "./usuarios.js";
import { seccion as errores } from "./errores.js";
import { seccion as analytics } from "./analytics.js";
import { seccion as search } from "./search.js";
import { seccion as recomendaciones } from "./recomendaciones.js";
import { seccion as cambios } from "./cambios.js";
import { seccion as seo } from "./seo.js";
import { seccion as oportunidades } from "./oportunidades.js";
import { seccion as estudio } from "./estudio.js";
import { seccion as agentes } from "./agentes.js";
import { seccion as informes } from "./informes.js";
import { seccion as configuracion } from "./configuracion.js";
import { seccion as auditoria } from "./auditoria.js";

/**
 * Secciones de Intelligence, en el orden del menú (igual que intel/secciones.php).
 * titulo e icono los usa el panel para el submenú.
 */
export const SECCIONES_MENU = [
  { id: "plan", titulo: "Plan del mes" },
  { id: "resumen", titulo: "Resumen" },
  { id: "actividad", titulo: "Actividad del foro" },
  { id: "horarios", titulo: "Horarios" },
  { id: "temas", titulo: "Temas más vistos" },
  { id: "usuarios", titulo: "Usuarios que más publican" },
  { id: "errores", titulo: "Errores del foro" },
  { id: "analytics", titulo: "Google Analytics" },
  { id: "search", titulo: "Search Console" },
  { id: "recomendaciones", titulo: "Recomendaciones" },
  { id: "cambios", titulo: "Cambios en el foro" },
  { id: "seo", titulo: "SEO y GEO" },
  { id: "oportunidades", titulo: "Oportunidades de contenido" },
  { id: "estudio", titulo: "Estudio de contenido IA" },
  { id: "agentes", titulo: "Agentes" },
  { id: "informes", titulo: "Informes" },
  { id: "configuracion", titulo: "Configuración" },
  { id: "auditoria", titulo: "Auditoría" },
] as const;

/** Mapa sin prototipo: un nombre como "constructor" o "__proto__" nunca resuelve a nada. */
export const SECCIONES: Record<string, IntelSeccion> = Object.assign(Object.create(null), {
  plan,
  resumen,
  actividad,
  horarios,
  temas,
  usuarios,
  errores,
  analytics,
  search,
  recomendaciones,
  cambios,
  seo,
  oportunidades,
  estudio,
  agentes,
  informes,
  configuracion,
  auditoria,
});
