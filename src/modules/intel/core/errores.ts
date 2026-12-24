import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";

/**
 * Error con mensaje para mostrar tal cual (al admin en el panel o al agente/cliente MCP como
 * resultado con isError). Equivale a InvalidArgumentException / RuntimeException del PHP.
 * Cualquier otro error es interno: se loguea y se responde un mensaje genérico.
 */
export class IntelError extends CodedError {
  constructor(message: string, status = 400, code: string = ERROR_CODES.INT_ACTION_REJECTED) {
    super(code, message, status, "IntelError");
  }
}

export const esErrorMostrable = (e: unknown): e is Error =>
  e instanceof IntelError || e instanceof RangeError;

/** Mensaje legible para un código de error del puente o de Google. Igual que intel_texto_error(). */
const MAPA: Record<string, string> = {
  no_configurado: "La conexión con el foro todavía no está configurada.",
  conexion: "No se pudo conectar con el puente del foro (red, DNS o certificado).",
  no_autorizado: "El puente rechazó la firma. Revisá que el secreto sea el mismo en ambos lados.",
  reloj_desfasado: "El reloj de este servidor y el del foro difieren más de 5 minutos.",
  pedido_repetido: "El puente detectó un pedido repetido. Volvé a cargar la página.",
  prohibido: "El puente no acepta pedidos desde la IP de este servidor.",
  demasiados_pedidos: "Se alcanzó el límite de consultas por minuto. Esperá un momento.",
  bd_no_disponible: "El puente no pudo conectarse a la base de datos del foro.",
  https_requerido: "El puente solo acepta conexiones HTTPS.",
  error_interno: "El puente tuvo un error interno (ver su log).",
  rango_demasiado_largo: "El rango de fechas es demasiado largo.",
  ga4_no_configurado: "Google Analytics 4 todavía no está configurado.",
  gsc_no_configurado: "Search Console todavía no está configurado.",
  google_token: "Google rechazó la cuenta de servicio (revisá el archivo JSON de credenciales).",
  google_sin_permiso: "La cuenta de servicio no tiene acceso a la propiedad. Agregala como Lector/Usuario.",
  google_cuota: "Se alcanzó la cuota de la API de Google. Probá más tarde.",
  google_conexion: "No se pudo conectar con Google.",
};

export const textoError = (error: string): string => MAPA[error] ?? `El puente respondió con un error (${error}).`;

/** Errores que significan "falta configurar" (el panel los muestra como aviso, no como falla). */
export const esErrorDeConfiguracion = (error: string | null | undefined): boolean =>
  error === "no_configurado" || error === "ga4_no_configurado" || error === "gsc_no_configurado";
