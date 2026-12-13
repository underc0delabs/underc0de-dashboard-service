import { toPublicProfile } from "../../connections/core/helpers/publicProfile.js";

type WinnerUserFields = {
  name?: string | null;
  lastname?: string | null;
  username?: string | null;
};

export const formatWinnerDisplayName = (user: WinnerUserFields): string => {
  const name = user.name?.trim() ?? "";
  const lastname = user.lastname?.trim() ?? "";
  const username = user.username?.trim() ?? "";
  const fullName = [name, lastname].filter(Boolean).join(" ");

  if (fullName && username) {
    return `${fullName} (${username})`;
  }
  if (fullName) {
    return fullName;
  }
  if (username) {
    return username;
  }
  return "Participante";
};


/** Ganador como usuario, para abrir su perfil desde la app. Sin email, teléfono ni DNI. */
export type RaffleWinnerView = {
  userId: number;
  username: string;
  displayName: string;
  avatar: string | null;
};

type WinnerUser = WinnerUserFields & { id?: number | string; avatar?: string | null; status?: boolean | null };

/** null si la cuenta ya no existe o está desactivada (no hay perfil para abrir). */
export const toRaffleWinner = (user: WinnerUser | null | undefined): RaffleWinnerView | null => {
  if (!user || user.status === false) return null;
  const profile = toPublicProfile(user);
  if (!Number.isSafeInteger(profile.id) || profile.id <= 0) return null;
  return {
    userId: profile.id,
    username: profile.username,
    displayName: profile.displayName || profile.username,
    avatar: profile.avatarUrl,
  };
};
