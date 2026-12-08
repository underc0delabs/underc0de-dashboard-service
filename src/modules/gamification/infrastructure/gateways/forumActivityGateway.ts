import axios from "axios";
import jwt from "jsonwebtoken";
import configs from "../../../../configs.js";
import { forumLevelFromProgress } from "../../core/domain/leaderboardPoints.js";

/**
 * Datos del foro con la sesión del propio usuario (su JWT del foro, que la app
 * manda en X-Forum-Token). Usa `?action=activity` de la API del foro, que cuenta
 * los mensajes del dueño del token desde hace `days` días:
 * - con days=10000 (~27 años) da el total histórico de mensajes → insignias del foro;
 * - con los valores por defecto (30 días / 50 mensajes) da el % que la app usa
 *   para el nivel 1–4.
 *
 * Limitación: la API no distingue temas de respuestas; "10 respuestas" se toma
 * como 10 mensajes en total. No usa la DB del foro (no configurada en prod).
 */
export interface ForumIdentity {
  email: string | null;
  memberName: string | null;
}

export interface ForumActivitySnapshot {
  totalPosts: number | null;
  level: number | null;
}

export interface IForumActivityGateway {
  /** Identidad declarada en el token (verificada con FORUM_JWT_SECRET si está configurado). */
  readIdentity(forumToken: string): ForumIdentity | null;
  fetchSnapshot(
    forumToken: string,
    options: { includeTotal: boolean; includeLevel: boolean },
  ): Promise<ForumActivitySnapshot>;
}

const ALL_TIME_DAYS = 10000;
const TIMEOUT_MS = 8000;

const decodeIdentity = (forumToken: string): ForumIdentity | null => {
  const secret = (configs as { forum_jwt_secret?: string }).forum_jwt_secret?.trim();
  try {
    const decoded = (secret
      ? jwt.verify(forumToken, secret)
      : jwt.decode(forumToken)) as {
      data?: { email?: string; member_name?: string };
      email?: string;
    } | null;
    if (!decoded || typeof decoded !== "object") return null;
    const email = String(decoded.data?.email ?? decoded.email ?? "").trim() || null;
    const memberName = String(decoded.data?.member_name ?? "").trim() || null;
    if (!email && !memberName) return null;
    return { email, memberName };
  } catch {
    return null;
  }
};

const fetchActivity = async (
  forumToken: string,
  params: Record<string, number>,
): Promise<{ progressPercent: number; newMessages: number } | null> => {
  const baseUrl = (configs as { forum_api_url?: string }).forum_api_url?.trim();
  if (!baseUrl) return null;
  const query = new URLSearchParams({ action: "activity" });
  for (const [key, value] of Object.entries(params)) {
    query.set(key, String(value));
  }
  const separator = baseUrl.includes("?") ? "&" : "?";
  const response = await axios.get(`${baseUrl}${separator}${query.toString()}`, {
    timeout: TIMEOUT_MS,
    validateStatus: () => true,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${forumToken}`,
    },
  });
  if (response.status < 200 || response.status >= 300) return null;
  const data = response.data as Record<string, unknown> | null;
  if (!data || typeof data !== "object" || data.error === true) return null;
  const newMessages = Number(data.newMessages);
  const progressPercent = Number(data.progressPercent);
  if (!Number.isFinite(newMessages) || !Number.isFinite(progressPercent)) return null;
  return { newMessages, progressPercent };
};

export const ForumActivityGateway = (): IForumActivityGateway => ({
  readIdentity: decodeIdentity,

  async fetchSnapshot(forumToken, { includeTotal, includeLevel }) {
    const [total, recent] = await Promise.all([
      includeTotal
        ? fetchActivity(forumToken, { days: ALL_TIME_DAYS, maxPost: 1 }).catch(() => null)
        : Promise.resolve(null),
      includeLevel ? fetchActivity(forumToken, {}).catch(() => null) : Promise.resolve(null),
    ]);
    return {
      totalPosts: total ? Math.max(0, Math.floor(total.newMessages)) : null,
      level: recent ? forumLevelFromProgress(recent.progressPercent) : null,
    };
  },
});
