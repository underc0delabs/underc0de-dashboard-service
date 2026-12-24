import { parseRango } from "../../core/fechas.js";
import { estadoFuente, paginaQuery, POR_PAGINA, quiereExportar, usuariosParams } from "../../core/vistas.js";
import { puente } from "../puente.js";
import type { IntelSeccion } from "./tipos.js";

/**
 * Sección "usuarios" (antes intel/vistas/usuarios.php): quién más publicó en el período
 * (foros públicos, mensajes aprobados). ?pag=; ?export=1 → hasta 100 usuarios desde la página actual.
 */
export const seccion: IntelSeccion = {
  cargar: async ({ query }) => {
    const rango = parseRango(query);
    const pagina = paginaQuery(query.pag);
    const exportar = quiereExportar(query);
    const res = await puente("usuarios_top", usuariosParams(rango, pagina, exportar));
    const usuarios = res.ok && Array.isArray(res.datos?.usuarios) ? res.datos.usuarios : [];

    if (exportar) {
      return { rango, exportar: res.ok ? { nombre: "intel_usuarios", filas: usuarios, meta: res.datos.meta ?? {} } : null };
    }

    return {
      rango,
      pagina,
      por_pagina: POR_PAGINA,
      res: estadoFuente(res),
      usuarios,
      total: res.ok ? Number(res.datos?.meta?.total) || 0 : 0,
    };
  },
};
