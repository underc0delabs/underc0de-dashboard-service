import { ERROR_CODES } from "../../../helpers/errorCodes.js";
import { http_ } from "../../intel/infrastructure/http.js";
import { AsistenteError } from "../core/domain/asistente.js";
import type { ClaudeLlamar } from "../core/asistenteService.js";

/**
 * Messages API por HTTP directo (sin SDK, como Intelligence: Node 16). Un solo pedido, sin
 * herramientas. Reintenta 408/409/429/5xx/529 un par de veces. Nunca se loguea la API key ni el
 * cuerpo (lleva datos personales del evento), ni el mensaje crudo de la API al usuario.
 */
const URL_API = "https://api.anthropic.com/v1/messages";
const VERSION_API = "2026-10-21";
const REINTENTABLES = [408, 409, 429, 500, 502, 503, 504, 529];

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const claudeLlamar: ClaudeLlamar = async (cuerpo, apiKey) => {
  const json = JSON.stringify(cuerpo);
  let ultimo = "";
  for (let intento = 0; intento < 3; intento++) {
    const r = await http_.pedir(URL_API, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": VERSION_API },
      body: json,
      timeoutMs: 120_000,
      maxBytes: 4 * 1024 * 1024,
    });
    if (r.status === 0) {
      ultimo = "sin conexión";
    } else {
      let datos: any = null;
      try {
        datos = JSON.parse(r.body);
      } catch {
        datos = null;
      }
      if (r.status === 200 && datos && typeof datos === "object" && !r.cortado) return datos;
      ultimo = `HTTP ${r.status}`;
      if (!REINTENTABLES.includes(r.status)) {
        const msg =
          ({
            401: "la API key de Claude no es válida",
            403: "la API key de Claude no tiene permiso para este modelo",
            404: "el modelo configurado no existe",
          } as Record<number, string>)[r.status] ?? "la API de Claude rechazó el pedido";
        const tipo = datos && datos.error && typeof datos.error.type === "string" ? datos.error.type : "";
        console.error(`[ucday-asistente] Claude respondió ${ultimo} ${tipo}`);
        throw new AsistenteError(ERROR_CODES.UDY_ASI_UPSTREAM, `No se pudo consultar al asistente: ${msg} (${ultimo}).`, 502);
      }
    }
    if (intento < 2) await dormir(2000 * 2 ** intento);
  }
  console.error(`[ucday-asistente] Claude no respondió: ${ultimo}`);
  throw new AsistenteError(ERROR_CODES.UDY_ASI_UPSTREAM, `La API de Claude no respondió (${ultimo}). Probá de nuevo en un rato.`, 502);
};
