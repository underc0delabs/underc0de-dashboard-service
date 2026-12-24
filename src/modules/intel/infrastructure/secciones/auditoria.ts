import { dbRows, dbValue } from "../db.js";
import { paginaDe, type IntelSeccion } from "./tipos.js";

const POR_PAGINA = 50;

/**
 * Sección "auditoria" (antes intel/vistas/auditoria.php): historial de acciones del módulo
 * (actualizaciones, exportaciones, pruebas de conexión, aprobaciones, publicaciones…), 50 por página.
 */
export const seccion: IntelSeccion = {
  cargar: async ({ query }) => {
    const pagina = paginaDe(query.pag);
    try {
      const total = Number(await dbValue(`SELECT COUNT(*) FROM intel_auditoria`)) || 0;
      const filas = await dbRows(
        `SELECT id, usuario, accion, detalle, ip, creado_en FROM intel_auditoria
          ORDER BY id DESC LIMIT ${POR_PAGINA} OFFSET ${(pagina - 1) * POR_PAGINA}`,
      );
      return { error: false, pagina, por_pagina: POR_PAGINA, total, filas };
    } catch (e) {
      console.error("[intel] auditoría no disponible:", e instanceof Error ? e.message : e);
      return { error: true, pagina, por_pagina: POR_PAGINA, total: 0, filas: [] };
    }
  },
};
