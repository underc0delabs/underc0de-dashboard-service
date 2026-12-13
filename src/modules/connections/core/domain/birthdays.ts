import { createHash } from "node:crypto";
import type { DispatchRequest } from "../../../notifications/core/NotificationDispatcher.js";

/**
 * Cumpleaños: solo día y mes (el año nunca sale del servidor).
 *
 * Users.birthday es timestamp: según cómo se cargó puede ser la medianoche UTC o la
 * medianoche de la zona del usuario (p. ej. 03:00Z para Argentina, 22:00Z del día
 * anterior para UTC+2). Se redondea al día UTC más cercano, que es el correcto para
 * cualquier zona entre UTC-12 y UTC+12.
 */
export interface DayMonth {
  day: number;
  month: number;
}

const HALF_DAY_MS = 12 * 60 * 60 * 1000;

const valid = (day: number, month: number): DayMonth | null =>
  Number.isInteger(day) && Number.isInteger(month) && month >= 1 && month <= 12 && day >= 1 && day <= 31
    ? { day, month }
    : null;

export const birthdayParts = (value: unknown): DayMonth | null => {
  if (value == null || value === "") return null;
  if (typeof value === "string") {
    const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (plain) return valid(Number(plain[3]), Number(plain[2]));
  }
  const date = value instanceof Date ? value : new Date(String(value));
  const t = date.getTime();
  if (!Number.isFinite(t)) return null;
  const rounded = new Date(t + HALF_DAY_MS);
  return valid(rounded.getUTCDate(), rounded.getUTCMonth() + 1);
};

const isLeapYear = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** ¿Cumple hoy? Quien nació un 29/2 lo festeja el 28/2 en los años no bisiestos. */
export const isBirthdayToday = (birthday: DayMonth | null, today: DayMonth & { year: number }): boolean => {
  if (!birthday) return false;
  if (birthday.day === today.day && birthday.month === today.month) return true;
  return (
    birthday.month === 2 &&
    birthday.day === 29 &&
    today.month === 2 &&
    today.day === 28 &&
    !isLeapYear(today.year)
  );
};

/** Fecha de hoy en Argentina (UTC-3, sin horario de verano). */
export const argentinaToday = (now: Date): DayMonth & { year: number; iso: string } => {
  const ar = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  return {
    day: ar.getUTCDate(),
    month: ar.getUTCMonth() + 1,
    year: ar.getUTCFullYear(),
    iso: ar.toISOString().slice(0, 10),
  };
};

export interface BirthdayFriend {
  userId: number;
  displayName: string;
}

const oneLine = (text: string, max: number) => {
  const clean = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length <= max ? clean : `${chars.slice(0, max - 1).join("")}…`;
};

/** Texto de la push: un amigo → "Hoy cumple X 🎂"; varios → "Hoy cumplen X y N más 🎂". */
export const birthdayPushText = (friends: BirthdayFriend[]): { title: string; body: string } => {
  const first = oneLine(friends[0]?.displayName || "un amigo", 60) || "un amigo";
  if (friends.length <= 1) return { title: `Hoy cumple ${first} 🎂`, body: "Mandale un saludo" };
  return { title: `Hoy cumplen ${first} y ${friends.length - 1} más 🎂`, body: "Mandales un saludo" };
};

/** Una push por usuario con todos los amigos que cumplen hoy (ordenados por nombre). */
export const buildFriendBirthdayPush = (
  recipientUserId: number,
  friends: BirthdayFriend[],
  todayIso: string,
): DispatchRequest => {
  const sorted = [...friends].sort(
    (a, b) => a.displayName.localeCompare(b.displayName, "es") || a.userId - b.userId,
  );
  const { title, body } = birthdayPushText(sorted);
  const ids = sorted.map((f) => f.userId);
  const digest = createHash("sha1").update(ids.join(",")).digest("hex").slice(0, 16);
  return {
    type: "friend_birthday",
    title,
    body,
    targetId: String(ids[0]),
    audience: { kind: "users", userIds: [recipientUserId] },
    data: { friendUserIds: ids.map(String) },
    pushData: { userId: String(ids[0]) },
    source: "auto",
    dedupeKey: `friend_birthday:${recipientUserId}:${todayIso}:${digest}`,
  };
};

/**
 * Agrupa por destinatario los amigos que cumplen hoy, sin los pares ya avisados este
 * año (dedupe por usuario, amigo y año) ni uno mismo.
 */
export const planFriendBirthdayPushes = (input: {
  /** Pares de amistad aceptada (en cualquier sentido) donde al menos uno cumple hoy. */
  friendships: Array<{ a: number; b: number }>;
  birthdayUserIds: Set<number>;
  names: Map<number, string>;
  /** "recipient:friend" ya avisados este año. */
  alreadySent: Set<string>;
  /** Destinatarios válidos (activos). */
  activeUserIds: Set<number>;
}): Map<number, BirthdayFriend[]> => {
  const plan = new Map<number, BirthdayFriend[]>();
  const add = (recipient: number, friend: number) => {
    if (recipient === friend) return;
    if (!input.birthdayUserIds.has(friend) || !input.activeUserIds.has(recipient) || !input.activeUserIds.has(friend)) return;
    if (input.alreadySent.has(`${recipient}:${friend}`)) return;
    const list = plan.get(recipient) ?? [];
    if (list.some((f) => f.userId === friend)) return;
    list.push({ userId: friend, displayName: input.names.get(friend) ?? "" });
    plan.set(recipient, list);
  };
  for (const { a, b } of input.friendships) {
    add(a, b);
    add(b, a);
  }
  return plan;
};
