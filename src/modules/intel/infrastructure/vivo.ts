import { textoError } from "../core/errores.js";
import { horaLocal } from "../core/fechas.js";
import { ga4Ahora, ga4Configurado } from "./google.js";
import { puente } from "./puente.js";

/**
 * Datos de la tarjeta "Ahora mismo" (conectados al foro + usuarios activos en GA4).
 * El panel la refresca cada minuto con GET /gestion/intel/vivo. Igual que intel_vivo_datos().
 */
export const vivoDatos = async () => {
  const [foro, ga4] = await Promise.all([
    puente("en_linea", { minutos: 15 }),
    ga4Configurado() ? ga4Ahora() : Promise.resolve({ ok: false, error: "ga4_no_configurado", datos: null } as any),
  ]);
  return {
    foro: foro.ok
      ? { ok: true, total: foro.datos.total, miembros: foro.datos.miembros, invitados: foro.datos.invitados, bots: foro.datos.bots }
      : { ok: false, error: textoError(String(foro.error)) },
    ga4: ga4.ok
      ? {
          ok: true,
          activos: ga4.datos.activos_30min,
          por_minuto: ga4.datos.por_minuto,
          paginas: (ga4.datos.paginas ?? []).map((f: any) => ({ titulo: String(f.unifiedScreenName ?? ""), usuarios: f.activeUsers })),
          paises: (ga4.datos.paises ?? []).map((f: any) => ({ pais: String(f.country ?? ""), usuarios: f.activeUsers })),
        }
      : { ok: false, error: textoError(String(ga4.error)) },
    hora: horaLocal(),
  };
};
