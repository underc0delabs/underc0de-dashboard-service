import type { DispatchRequest } from "./NotificationDispatcher.js";

/**
 * Cumpleaños de Underc0de: fundada el 5 de enero de 2011. Ese día (hora de Argentina) sale una
 * push a toda la comunidad. Una sola por año: dedupeKey "underc0de-birthday-<año>".
 */
export const UNDERC0DE_FOUNDED = { year: 2011, month: 1, day: 5 } as const;

/** Fecha de hoy en Argentina (UTC-3, sin horario de verano). */
export const argentinaDate = (now: Date): { year: number; month: number; day: number } => {
  const ar = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  return { year: ar.getUTCFullYear(), month: ar.getUTCMonth() + 1, day: ar.getUTCDate() };
};

export const isUnderc0deBirthday = (now: Date): boolean => {
  const d = argentinaDate(now);
  return d.month === UNDERC0DE_FOUNDED.month && d.day === UNDERC0DE_FOUNDED.day;
};

export const underc0deAge = (year: number): number => year - UNDERC0DE_FOUNDED.year;

export const buildUnderc0deBirthdayPush = (year: number): DispatchRequest => {
  const age = underc0deAge(year);
  return {
    type: "generic",
    title: "🎂 ¡Feliz cumpleaños, Underc0de!",
    body: `Hoy Underc0de cumple ${age} años. Gracias por ser parte de la comunidad hispana de hacking. ¡A festejar! 🎉`,
    audience: { kind: "all" },
    data: { kind: "underc0de_birthday", age },
    source: "auto",
    dedupeKey: `underc0de-birthday-${year}`,
  };
};
