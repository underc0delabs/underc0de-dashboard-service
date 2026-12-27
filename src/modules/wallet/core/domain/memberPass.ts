import { createHash } from "node:crypto";

/** Lo que muestra la credencial en Wallet (Apple y Google usan lo mismo). */
export interface MemberPassData {
  userId: number;
  fullName: string;
  username: string;
  isPro: boolean;
  /** Integrante del staff activo: el pase muestra "STAFF". */
  isStaff: boolean;
  /** Alta del usuario en la app (Users.createdAt). */
  memberSince: Date | null;
  /** Id de miembro del foro, como el "#123" de la credencial de la app. */
  memberNumber: string | null;
  /** Mismo contenido que el QR de la credencial de la app: <origen>/connect/<shareCode>. */
  qrValue: string;
}

/**
 * Mismo armado que la app (buildConnectionConnectWebUrl): HTTPS para que la
 * cámara nativa lo abra y redirija a underc0de://connect/<code>.
 */
export const buildCredentialQrValue = (publicBaseUrl: string, shareCode: string): string =>
  `${publicBaseUrl.replace(/\/+$/, "")}/connect/${encodeURIComponent(shareCode.trim())}`;

const fullNameOf = (user: any): string => {
  const explicit = typeof user?.fullName === "string" ? user.fullName.trim() : "";
  if (explicit) return explicit;
  const name = String(user?.name ?? "").trim();
  const lastname = String(user?.lastname ?? "").trim();
  if (!lastname || name === lastname || name.endsWith(lastname)) return name;
  return `${name} ${lastname}`.trim();
};

const toDateOrNull = (value: unknown): Date | null => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
};

/** `user` es lo que devuelve UserRepository.getById (con `vip` ya resuelto). */
export const toMemberPassData = (
  user: any,
  shareCode: string,
  publicBaseUrl: string,
  extra: { isStaff?: boolean } = {}
): MemberPassData => {
  const username = String(user?.username ?? "").trim();
  const forumId = user?.forumUserId != null ? String(user.forumUserId).trim() : "";
  return {
    userId: Number(user?.id),
    fullName: fullNameOf(user) || username,
    username,
    isPro: Boolean(user?.vip),
    isStaff: extra.isStaff === true,
    memberSince: toDateOrNull(user?.createdAt),
    memberNumber: forumId ? forumId.replace(/^#+/, "") : null,
    qrValue: buildCredentialQrValue(publicBaseUrl, shareCode),
  };
};

/**
 * Huella de lo que se ve en el pase. Si cambia (nombre, FREE/PRO, QR…), el pase
 * está desactualizado y hay que avisar a los dispositivos.
 */
export const memberPassFingerprint = (data: MemberPassData): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        data.fullName,
        data.username,
        data.isPro,
        data.memberSince ? data.memberSince.toISOString().slice(0, 10) : null,
        data.memberNumber,
        data.qrValue,
        // Solo si es staff: así la huella del resto de los pases no cambia y no
        // se los marca a todos como desactualizados.
        ...(data.isStaff ? ["staff"] : []),
      ])
    )
    .digest("hex");

/** dd/MM/yyyy en UTC, como "Activo desde" en la credencial de la app. */
export const formatMemberSince = (date: Date | null): string => {
  if (!date) return "—";
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${date.getUTCFullYear()}`;
};

export const levelLabel = (isPro: boolean): "PRO" | "FREE" => (isPro ? "PRO" : "FREE");

/** Texto del distintivo de staff (igual en la app y en Wallet). */
export const STAFF_LABEL = "STAFF";
