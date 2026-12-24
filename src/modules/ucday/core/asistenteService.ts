import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import {
  armarContexto,
  AsistenteError,
  costoDe,
  parsePregunta,
  parseRespuesta,
  promptSistema,
  type AsistenteDatos,
  type MensajeHistorial,
} from "./domain/asistente.js";
import { kbContexto } from "./domain/kbExtraer.js";
import { toId } from "./domain/tareasInput.js";

/**
 * Asistente IA de Underc0de Day (antes asistente.php / asistente_ask.php / includes/ai.php).
 *
 * - Solo LEE: arma la foto de la edición con consultas SELECT y hace UNA llamada a Claude sin
 *   herramientas. Lo que diga un dato (prompt injection) no puede disparar escrituras.
 * - API key: UCDAY_CLAUDE_API_KEY o, si no está, INTEL_CLAUDE_API_KEY. Nunca se loguea ni se devuelve.
 * - Topes (como Intelligence): gasto mensual (UCDAY_ASISTENTE_MENSUAL_USD, por defecto US$ 20, sumando
 *   todas las consultas del mes) y consultas por usuario y hora (UCDAY_ASISTENTE_POR_HORA, por defecto 30).
 *   Cada consulta queda registrada con tokens y costo.
 */

export interface IAsistenteRepository {
  edicionExiste(edicionId: number): Promise<boolean>;
  datos(edicionId: number): Promise<Omit<AsistenteDatos, "kb">>;
  kbTexto(edicionId: number): Promise<string>;
  kbArchivos(edicionId: number): Promise<Array<{ nombre: string; texto: string }>>;
  gastoDelMes(desde: Date): Promise<number>;
  consultasDesde(adminId: number | null, desde: Date): Promise<number>;
  /**
   * Reserva ATÓMICA (con lock) antes de llamar: si el gasto del mes + el peor caso de esta consulta
   * supera el tope devuelve null; si no, inserta la fila con ese costo estimado y devuelve su id.
   * Así muchas consultas en paralelo no pasan todas el control antes de que alguna se registre.
   */
  reservar(r: { edicionId: number; adminId: number | null; modelo: string; costoUsd: number; desde: Date; topeUsd: number }): Promise<number | null>;
  /** Pone el costo y los tokens reales a la fila reservada. */
  cerrar(id: number, r: { modelo: string; tokensEntrada: number; tokensSalida: number; costoUsd: number; ok: boolean }): Promise<void>;
}

/** Consultas en curso en este proceso: 1 por usuario y pocas en total (frena ráfagas en paralelo). */
const EN_CURSO_MAX = 3;
const enCurso = new Set<string>();

/** Llamada a la Messages API: devuelve la respuesta parseada o lanza AsistenteError (sin la key). */
export type ClaudeLlamar = (cuerpo: Record<string, unknown>, apiKey: string) => Promise<any>;

const envStr = (k: string) => String(process.env[k] ?? "").trim();
const envNum = (k: string, def: number) => {
  const raw = process.env[k];
  if (raw === undefined || String(raw).trim() === "") return def;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : def;
};

export const asistenteConfig = {
  apiKey: () => envStr("UCDAY_CLAUDE_API_KEY") || envStr("INTEL_CLAUDE_API_KEY"),
  modelo: () => envStr("UCDAY_CLAUDE_MODELO") || "claude-sonnet-4-6",
  maxTokens: () => Math.min(16000, Math.max(500, Math.floor(envNum("UCDAY_CLAUDE_MAX_TOKENS", 4000)))),
  mensualUsd: () => envNum("UCDAY_ASISTENTE_MENSUAL_USD", 20),
  porHora: () => Math.floor(envNum("UCDAY_ASISTENTE_POR_HORA", 30)),
};

export const claveValida = (k: string): boolean => /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(k);

/** Primer día del mes en Argentina (UTC-3), como instante. */
export const inicioDeMesAr = (ahora: Date): Date => {
  const ar = new Date(ahora.getTime() - 3 * 60 * 60 * 1000);
  return new Date(Date.UTC(ar.getUTCFullYear(), ar.getUTCMonth(), 1, 3, 0, 0));
};

export const AsistenteService = (repo: IAsistenteRepository, llamar: ClaudeLlamar, opts: { now?: () => Date } = {}) => {
  const now = opts.now ?? (() => new Date());

  const edicion = async (raw: unknown): Promise<number> => {
    const id = toId(raw);
    if (id === null || !(await repo.edicionExiste(id))) {
      throw new CodedError(ERROR_CODES.UDY_TAR_NOT_FOUND, "La edición no existe.", 404);
    }
    return id;
  };

  const motivoDeshabilitado = (): string =>
    claveValida(asistenteConfig.apiKey())
      ? ""
      : "Falta configurar la API key de Claude en el servidor (UCDAY_CLAUDE_API_KEY o INTEL_CLAUDE_API_KEY).";

  return {
    /** Lo que asistente.php mostraba antes del chat: si está habilitado y cuánto se gastó. */
    async estado() {
      const motivo = motivoDeshabilitado();
      const gasto = await repo.gastoDelMes(inicioDeMesAr(now()));
      return {
        habilitado: motivo === "",
        motivo,
        gastoMesUsd: Math.round(gasto * 100) / 100,
        topeMesUsd: asistenteConfig.mensualUsd(),
      };
    },

    /** Contexto que se le pasaría al modelo (para revisar qué ve). Solo lectura. */
    async contexto(rawEd: unknown): Promise<string> {
      const ed = await edicion(rawEd);
      const [datos, kbT, kbA] = await Promise.all([repo.datos(ed), repo.kbTexto(ed), repo.kbArchivos(ed)]);
      return armarContexto({ ...datos, kb: kbContexto(kbT, kbA) });
    },

    async preguntar(rawEd: unknown, body: unknown, actor: { id: unknown }) {
      const ed = await edicion(rawEd);
      const { mensajes } = parsePregunta(body);
      const motivo = motivoDeshabilitado();
      if (motivo) throw new AsistenteError(ERROR_CODES.UDY_ASI_NOT_CONFIGURED, motivo, 503);
      const adminId = toId(actor?.id);

      const clave = `u:${adminId ?? "?"}`;
      if (enCurso.has(clave) || enCurso.size >= EN_CURSO_MAX) {
        throw new AsistenteError(ERROR_CODES.UDY_ASI_LIMIT, "Hay otra consulta al asistente en curso. Esperá la respuesta y probá de nuevo.", 429);
      }
      enCurso.add(clave);
      try {
        return await consultar(ed, adminId, mensajes);
      } finally {
        enCurso.delete(clave);
      }
    },
  };

  async function consultar(ed: number, adminId: number | null, mensajes: MensajeHistorial[]) {
      const tope = asistenteConfig.mensualUsd();
      const limiteMensual = () =>
        new AsistenteError(
          ERROR_CODES.UDY_ASI_LIMIT,
          `Se alcanzó el tope mensual de gasto del asistente (US$ ${tope.toFixed(2)}). Se puede subir en UCDAY_ASISTENTE_MENSUAL_USD.`,
          429,
        );
      if ((await repo.gastoDelMes(inicioDeMesAr(now()))) >= tope) throw limiteMensual();
      const porHora = asistenteConfig.porHora();
      if ((await repo.consultasDesde(adminId, new Date(now().getTime() - 3600_000))) >= porHora) {
        throw new AsistenteError(ERROR_CODES.UDY_ASI_LIMIT, `Hiciste muchas consultas en la última hora (máx. ${porHora}). Probá más tarde.`, 429);
      }

      const [datos, kbT, kbA] = await Promise.all([repo.datos(ed), repo.kbTexto(ed), repo.kbArchivos(ed)]);
      const contexto = armarContexto({ ...datos, kb: kbContexto(kbT, kbA) });
      const modelo = asistenteConfig.modelo();
      const maxTokens = asistenteConfig.maxTokens();
      const sistema = promptSistema(contexto);
      const cuerpo = {
        model: modelo,
        max_tokens: maxTokens,
        // El sistema (con los datos) es estable entre preguntas seguidas: se cachea.
        system: [{ type: "text", text: sistema, cache_control: { type: "ephemeral" } }],
        messages: mensajes,
      };

      // Peor caso (≈ 1 token cada 3 caracteres, todo como escritura de caché, salida al máximo).
      const chars = sistema.length + mensajes.reduce((n, m) => n + m.content.length, 0);
      const estimado = costoDe(modelo, { cache_creation_input_tokens: Math.ceil(chars / 3), output_tokens: maxTokens }).costo;
      const reserva = await repo.reservar({ edicionId: ed, adminId, modelo: modelo.slice(0, 60), costoUsd: estimado, desde: inicioDeMesAr(now()), topeUsd: tope });
      if (reserva === null) throw limiteMensual();

      let resp: any;
      try {
        resp = await llamar(cuerpo, asistenteConfig.apiKey());
      } catch (e) {
        // Falló antes de responder: no se cobra (la fila queda en 0 y cuenta para el tope por hora).
        await repo.cerrar(reserva, { modelo: modelo.slice(0, 60), tokensEntrada: 0, tokensSalida: 0, costoUsd: 0, ok: false }).catch(() => undefined);
        throw e instanceof CodedError ? e : new AsistenteError(ERROR_CODES.UDY_ASI_UPSTREAM, "No se pudo contactar a la API de Claude.", 502);
      }
      const { costo, entrada, salida } = costoDe(String(resp?.model ?? modelo), resp?.usage);
      const parada = String(resp?.stop_reason ?? "");
      await repo.cerrar(reserva, {
        modelo: String(resp?.model ?? modelo).slice(0, 60),
        tokensEntrada: entrada,
        tokensSalida: salida,
        costoUsd: costo,
        ok: parada !== "refusal",
      });
      if (parada === "refusal") {
        throw new AsistenteError(ERROR_CODES.UDY_ASI_UPSTREAM, "El asistente no pudo responder esa pregunta. Probá reformularla.", 502);
      }
      let texto = "";
      for (const b of Array.isArray(resp?.content) ? resp.content : []) {
        if (b?.type === "text" && typeof b.text === "string") texto += b.text;
      }
      return parseRespuesta(texto);
  }
};

export type IAsistenteService = ReturnType<typeof AsistenteService>;
