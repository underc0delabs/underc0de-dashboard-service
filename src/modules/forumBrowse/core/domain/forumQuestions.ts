/**
 * Configuración de la sección de dudas y de los bots del foro (por env).
 *
 *  - FORUM_QUESTIONS_BOARD_IDS (default "121"): secciones de dudas. "Sin respuesta"
 *    del inicio lista solo temas de acá; "Para vos" las excluye.
 *  - FORUM_BOT_MEMBER_IDS (default "180758", "Underc0de IA"): miembros cuyas
 *    respuestas NO cuentan como respuesta (un tema respondido solo por el bot sigue
 *    "sin respuesta").
 *
 * Los ids se parsean a enteros positivos; cualquier otra cosa se ignora (nunca se
 * concatenan al SQL: van como parámetros).
 */

export const DEFAULT_QUESTIONS_BOARD_IDS = [121];
export const DEFAULT_BOT_MEMBER_IDS = [180758];
const MAX_IDS = 50;

/**
 * "121, 122" → [121, 122]. Vacío o sin ningún id válido → el default (así un env mal
 * escrito no deja el listado vacío ni abre todas las secciones).
 */
export const parseIdList = (raw: unknown, fallback: number[]): number[] => {
  if (typeof raw !== "string" || raw.trim() === "") return [...fallback];
  const out: number[] = [];
  for (const part of raw.split(",")) {
    const s = part.trim();
    if (!/^[0-9]{1,9}$/.test(s)) continue;
    const n = Number(s);
    if (Number.isSafeInteger(n) && n > 0 && !out.includes(n)) out.push(n);
    if (out.length >= MAX_IDS) break;
  }
  return out.length ? out : [...fallback];
};

export const questionsBoardIds = (env: NodeJS.ProcessEnv = process.env): number[] =>
  parseIdList(env.FORUM_QUESTIONS_BOARD_IDS, DEFAULT_QUESTIONS_BOARD_IDS);

export const botMemberIds = (env: NodeJS.ProcessEnv = process.env): number[] =>
  parseIdList(env.FORUM_BOT_MEMBER_IDS, DEFAULT_BOT_MEMBER_IDS);
