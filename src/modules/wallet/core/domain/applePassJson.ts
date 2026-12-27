import { formatMemberSince, levelLabel, MemberPassData, STAFF_LABEL } from "./memberPass.js";

/** Colores de la credencial de la app (tema underc0de: cyan FREE, naranja PRO). */
export const PASS_COLORS = {
  free: {
    backgroundColor: "rgb(8, 16, 24)",
    foregroundColor: "rgb(255, 255, 255)",
    labelColor: "rgb(20, 136, 204)",
  },
  pro: {
    backgroundColor: "rgb(18, 16, 14)",
    foregroundColor: "rgb(255, 255, 255)",
    labelColor: "rgb(251, 140, 0)",
  },
} as const;

/**
 * Las etiquetas van en castellano (es lo que ve cualquier idioma sin traducción)
 * y se traducen con en.lproj/pass.strings: la clave es el texto en castellano.
 */
export const PASS_STRINGS_EN: Record<string, string> = {
  Nivel: "Level",
  Miembro: "Member",
  Usuario: "Username",
  "Miembro desde": "Member since",
  "N.º de miembro": "Member no.",
  "Credencial de miembro Underc0de": "Underc0de membership card",
  "Tu nivel ahora es %@": "Your level is now %@",
  "Sobre esta credencial": "About this card",
  "Credencial de miembro de la comunidad Underc0de. Mostrá el QR para que otros miembros te agreguen en Conexiones.":
    "Underc0de community membership card. Show the QR code so other members can add you in Connections.",
  Sitio: "Website",
  Equipo: "Team",
  "Integrante del staff de Underc0de. ¡Gracias por sumar a la comunidad!":
    "Underc0de staff member. Thanks for helping the community!",
};

export interface ApplePassIdentity {
  passTypeIdentifier: string;
  teamIdentifier: string;
  organizationName: string;
  serialNumber: string;
  /** Solo si el web service de actualizaciones está activo. */
  webServiceURL?: string | null;
  authenticationToken?: string | null;
}

/** pass.json completo de la credencial (tipo generic). Puro: se testea sin certificados. */
export const buildApplePassJson = (
  data: MemberPassData,
  identity: ApplePassIdentity
): Record<string, unknown> => {
  const colors = data.isPro ? PASS_COLORS.pro : PASS_COLORS.free;

  const secondaryFields: Record<string, unknown>[] = [
    { key: "username", label: "Usuario", value: data.username ? `@${data.username}` : "—" },
  ];
  if (data.memberSince) {
    secondaryFields.push({
      key: "memberSince",
      label: "Miembro desde",
      // Fecha ISO: Wallet la muestra en el formato del teléfono.
      value: data.memberSince.toISOString(),
      dateStyle: "PKDateStyleMedium",
      timeStyle: "PKDateStyleNone",
      ignoresTimeZone: true,
      textAlignment: "PKTextAlignmentRight",
    });
  } else {
    secondaryFields.push({
      key: "memberSince",
      label: "Miembro desde",
      value: formatMemberSince(null),
      textAlignment: "PKTextAlignmentRight",
    });
  }

  const auxiliaryFields = data.memberNumber
    ? [{ key: "memberNumber", label: "N.º de miembro", value: `#${data.memberNumber}` }]
    : [];

  const pass: Record<string, unknown> = {
    formatVersion: 1,
    passTypeIdentifier: identity.passTypeIdentifier,
    teamIdentifier: identity.teamIdentifier,
    organizationName: identity.organizationName,
    serialNumber: identity.serialNumber,
    description: "Credencial de miembro Underc0de",
    logoText: "Underc0de",
    sharingProhibited: true,
    ...colors,
    barcodes: [
      {
        format: "PKBarcodeFormatQR",
        message: data.qrValue,
        messageEncoding: "iso-8859-1",
      },
    ],
    generic: {
      headerFields: [
        ...(data.isStaff
          ? [{ key: "staff", label: "Equipo", value: STAFF_LABEL }]
          : []),
        {
          key: "level",
          label: "Nivel",
          value: levelLabel(data.isPro),
          changeMessage: "Tu nivel ahora es %@",
        },
      ],
      primaryFields: [{ key: "name", label: "Miembro", value: data.fullName }],
      secondaryFields,
      auxiliaryFields,
      backFields: [
        ...(data.isStaff
          ? [
              {
                key: "staff",
                label: "Equipo",
                value: "Integrante del staff de Underc0de. ¡Gracias por sumar a la comunidad!",
              },
            ]
          : []),
        {
          key: "about",
          label: "Sobre esta credencial",
          value:
            "Credencial de miembro de la comunidad Underc0de. Mostrá el QR para que otros miembros te agreguen en Conexiones.",
        },
        { key: "site", label: "Sitio", value: "https://underc0de.org" },
      ],
    },
  };

  if (identity.webServiceURL && identity.authenticationToken) {
    pass.webServiceURL = identity.webServiceURL;
    pass.authenticationToken = identity.authenticationToken;
  }

  return pass;
};

/**
 * Traducciones por idioma para pass.strings. Va también "es" (identidad): si el
 * pase solo trajera en.lproj, un iPhone en castellano caería en inglés.
 */
export const PASS_LOCALIZATIONS: Record<string, Record<string, string>> = {
  es: Object.fromEntries(Object.keys(PASS_STRINGS_EN).map((k) => [k, k])),
  en: PASS_STRINGS_EN,
};
