import { toPublicProfessionalProfile } from "./professionalProfile.js";

const sameText = (a: unknown, b: unknown) =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.trim() !== "" &&
  a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * get-by-username era público y devolvía email, teléfono, DNI, pagos y el
 * token de push de cualquier usuario. Los datos privados solo van al dueño de
 * la cuenta (por su token de la app o del foro) o al panel.
 */
export const canSeePrivateProfile = (auth: any, user: any): boolean => {
  if (!auth || !user) return false;
  if (auth.isDashboardUser) return true;
  if (auth.id != null && String(auth.id) === String(user.id)) return true;
  return (
    sameText(auth.forumMemberName, user.username) ||
    sameText(auth.forumEmail, user.email)
  );
};

/**
 * Lo que ve un tercero. Lista blanca: cualquier campo nuevo del usuario queda
 * privado salvo que se agregue acá a propósito. El perfil profesional es público.
 */
export const toPublicUserProfile = (user: any) => ({
  id: user.id,
  username: user.username,
  name: user.name,
  lastname: user.lastname,
  fullName: user.fullName,
  vip: user.vip,
  avatar: user.avatar,
  status: user.status,
  createdAt: user.createdAt,
  professionalProfile:
    user.professionalProfile ?? toPublicProfessionalProfile(user),
});
