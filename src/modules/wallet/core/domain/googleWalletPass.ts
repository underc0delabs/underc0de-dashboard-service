import jwt from "jsonwebtoken";
import { formatMemberSince, levelLabel, MemberPassData, STAFF_LABEL } from "./memberPass.js";

export const GOOGLE_WALLET_SAVE_URL = "https://pay.google.com/gp/v/save/";

export interface GoogleServiceAccount {
  client_email: string;
  private_key: string;
  private_key_id?: string;
}

export interface GoogleWalletIds {
  issuerId: string;
  classSuffix: string;
}

const localized = (es: string, en?: string) => ({
  defaultValue: { language: "es-419", value: es },
  ...(en && en !== es ? { translatedValues: [{ language: "en-US", value: en }] } : {}),
});

export const googleClassId = (ids: GoogleWalletIds): string =>
  `${ids.issuerId}.${ids.classSuffix}`;

/** Un objeto por usuario: guardarlo de nuevo actualiza el mismo pase. */
export const googleObjectId = (ids: GoogleWalletIds, userId: number): string =>
  `${ids.issuerId}.${ids.classSuffix}-u${userId}`;

const textModule = (fieldId: string) => ({
  firstValue: { fields: [{ fieldPath: `object.textModulesData['${fieldId}']` }] },
});

/** Clase genérica: define qué datos del objeto van en el frente de la tarjeta. */
export const buildGenericClass = (ids: GoogleWalletIds) => ({
  id: googleClassId(ids),
  multipleDevicesAndHoldersAllowedStatus: "ONE_USER_ALL_DEVICES",
  classTemplateInfo: {
    cardTemplateOverride: {
      cardRowTemplateInfos: [
        { twoItems: { startItem: textModule("level"), endItem: textModule("member_since") } },
        { twoItems: { startItem: textModule("username"), endItem: textModule("member_number") } },
      ],
    },
  },
});

export const buildGenericObject = (
  data: MemberPassData,
  ids: GoogleWalletIds,
  logoUrl: string
) => ({
  id: googleObjectId(ids, data.userId),
  classId: googleClassId(ids),
  state: "ACTIVE",
  cardTitle: localized("Underc0de"),
  subheader: localized(
    `${data.isStaff ? `${STAFF_LABEL} · ` : ""}${data.isPro ? "Miembro PRO" : "Miembro"}`,
    `${data.isStaff ? `${STAFF_LABEL} · ` : ""}${data.isPro ? "PRO member" : "Member"}`
  ),
  header: localized(data.fullName),
  logo: {
    sourceUri: { uri: logoUrl },
    contentDescription: localized("Logo de Underc0de", "Underc0de logo"),
  },
  hexBackgroundColor: data.isPro ? "#12100e" : "#081018",
  barcode: {
    type: "QR_CODE",
    value: data.qrValue,
    alternateText: data.username ? `@${data.username}` : undefined,
  },
  textModulesData: [
    ...(data.isStaff
      ? [{ id: "staff", header: "Equipo", body: STAFF_LABEL,
          localizedHeader: localized("Equipo", "Team") }]
      : []),
    { id: "level", header: "Nivel", body: levelLabel(data.isPro),
      localizedHeader: localized("Nivel", "Level") },
    { id: "member_since", header: "Miembro desde", body: formatMemberSince(data.memberSince),
      localizedHeader: localized("Miembro desde", "Member since") },
    { id: "username", header: "Usuario", body: data.username ? `@${data.username}` : "—",
      localizedHeader: localized("Usuario", "Username") },
    { id: "member_number", header: "N.º de miembro",
      body: data.memberNumber ? `#${data.memberNumber}` : "—",
      localizedHeader: localized("N.º de miembro", "Member no.") },
  ],
});

export interface SaveJwtInput {
  serviceAccount: GoogleServiceAccount;
  object: ReturnType<typeof buildGenericObject>;
  /** Se incluye si no se pudo crear la clase por API (Google la crea al guardar). */
  genericClass?: ReturnType<typeof buildGenericClass> | null;
  origins?: string[];
  now?: Date;
}

/** Claims del JWT "Save to Google Wallet" (puro, sin firmar). */
export const buildSaveJwtClaims = (input: SaveJwtInput) => ({
  iss: input.serviceAccount.client_email,
  aud: "google",
  typ: "savetowallet",
  iat: Math.floor((input.now ?? new Date()).getTime() / 1000),
  origins: input.origins ?? [],
  payload: {
    ...(input.genericClass ? { genericClasses: [input.genericClass] } : {}),
    genericObjects: [input.object],
  },
});

/** Firma RS256 con la clave de la service account y arma la URL de guardado. */
export const signSaveToWalletUrl = (input: SaveJwtInput): string => {
  const token = jwt.sign(buildSaveJwtClaims(input), input.serviceAccount.private_key, {
    algorithm: "RS256",
    ...(input.serviceAccount.private_key_id
      ? { keyid: input.serviceAccount.private_key_id }
      : {}),
  });
  return `${GOOGLE_WALLET_SAVE_URL}${token}`;
};

export const parseServiceAccount = (raw: string): GoogleServiceAccount => {
  const parsed = JSON.parse(raw);
  if (
    typeof parsed?.client_email !== "string" ||
    typeof parsed?.private_key !== "string" ||
    !parsed.private_key.includes("PRIVATE KEY")
  ) {
    throw new Error("La service account no tiene client_email/private_key");
  }
  return {
    client_email: parsed.client_email,
    private_key: parsed.private_key,
    private_key_id: typeof parsed.private_key_id === "string" ? parsed.private_key_id : undefined,
  };
};
