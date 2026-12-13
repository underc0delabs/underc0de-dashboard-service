import type { ForumViewer, IForumBrowseService, TopicPage } from "./forumBrowseService.js";
import { LIST_MAX_PAGE, parsePage } from "./domain/browseInput.js";
import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";

/**
 * "Mis temas" (GET /forum/my-topics): temas que abrió el usuario autenticado.
 *
 * Seguridad: la identidad sale SOLO del token ya validado (req.auth) y del vínculo
 * ForumAccountLinks de esa cuenta. No se acepta ningún parámetro de usuario (ni id
 * de miembro, ni email, ni nombre): así no hay forma de pedir los temas de otro.
 * Tokens del panel (sus ids se superponen con los de la app) y altas a medio hacer
 * no cuentan.
 */

export interface MyTopicsAuth {
  id?: unknown;
  isDashboardUser?: boolean;
  isNewUser?: boolean;
}

export interface MyTopicsPage extends TopicPage {
  /** false si la cuenta no tiene miembro del foro vinculado (la app lo explica). */
  linked: boolean;
}

export type ForumMemberOf = (appUserId: number) => Promise<number | null>;

export const appUserIdOf = (auth: MyTopicsAuth | undefined): number | null => {
  if (!auth || auth.isDashboardUser || auth.isNewUser) return null;
  const raw = auth.id;
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const s = String(raw).trim();
  if (!/^[0-9]{1,12}$/.test(s)) return null;
  const id = Number(s);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

export const MyTopics = (deps: { service: IForumBrowseService; forumMemberOf: ForumMemberOf }) =>
  async (
    auth: MyTopicsAuth | undefined,
    query: Record<string, unknown>,
    viewer?: ForumViewer,
  ): Promise<MyTopicsPage> => {
    const appUserId = appUserIdOf(auth);
    if (appUserId === null) throw new CodedError(ERROR_CODES.AUTH_INVALID_TOKEN, "No autorizado", 401);
    // Solo `page` (validado); cualquier otro parámetro se ignora a propósito.
    const page = parsePage(query.page, LIST_MAX_PAGE);
    const memberId = await deps.forumMemberOf(appUserId);
    if (memberId === null || !Number.isSafeInteger(memberId) || memberId <= 0) {
      return { items: [], page, hasMore: false, linked: false };
    }
    const result = await deps.service.memberTopics(memberId, { page: String(page) }, viewer);
    return { ...result, linked: true };
  };
