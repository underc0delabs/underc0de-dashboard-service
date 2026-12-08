/**
 * La app busca la cuenta del usuario por su nombre del foro
 * (GET /users/get-by-username/:memberName). Si la cuenta de la app se creó con
 * otro username pero tiene el mismo email del foro, esa búsqueda daba 404, la
 * app mostraba el alta, el POST editaba la cuenta existente (auth.id) y la
 * búsqueda volvía a dar 404: el usuario quedaba en el formulario para siempre.
 *
 * Devuelve el id de la cuenta propia cuando la búsqueda es por el nombre del
 * foro de quien pregunta y el token ya la resolvió por email.
 */
export const ownAccountIdForForumLookup = (
  auth: any,
  requestedUsername: unknown,
): string | null => {
  if (!auth || auth.isDashboardUser || auth.isNewUser) return null;
  if (auth.id == null || String(auth.id).trim() === "") return null;
  const requested = typeof requestedUsername === "string" ? requestedUsername.trim().toLowerCase() : "";
  const forumName = typeof auth.forumMemberName === "string" ? auth.forumMemberName.trim().toLowerCase() : "";
  if (!requested || !forumName || requested !== forumName) return null;
  return String(auth.id);
};
