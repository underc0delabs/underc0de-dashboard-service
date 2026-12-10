import { toPublicProfessionalProfile } from "./professionalProfile.js";

/**
 * get-by-username era público y devolvía email, teléfono, DNI, pagos y el
 * token de push de cualquier usuario. Los datos privados solo van al dueño de
 * la cuenta (auth.id, que con el token del foro sale del vínculo por id_member)
 * o al panel. Nunca por nombre o email del foro: el foro no verifica el email y
 * cualquiera puede registrar un nombre libre.
 */
export const canSeePrivateProfile = (auth: any, user: any): boolean => {
  if (!auth || !user) return false;
  if (auth.isDashboardUser) return true;
  return auth.id != null && String(auth.id) === String(user.id);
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
