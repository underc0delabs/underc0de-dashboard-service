import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

/**
 * Perfil profesional del miembro: título, bio corta, skills, links y certificaciones.
 * Es público (sale en el perfil de terceros y en /u/<username>), así que solo se
 * aceptan datos que el miembro quiere mostrar y se validan largos, URLs e items.
 */
export const PROFESSIONAL_LIMITS = {
  headline: 120,
  bio: 300,
  url: 255,
  skills: 20,
  skillLength: 40,
  certifications: 15,
  certificationName: 120,
  certificationIssuer: 120,
  minYear: 1970,
} as const;

export const PROFESSIONAL_KEYS = [
  "headline",
  "bio",
  "skills",
  "githubUrl",
  "linkedinUrl",
  "websiteUrl",
  "certifications",
] as const;

export type ProfessionalKey = (typeof PROFESSIONAL_KEYS)[number];

export interface Certification {
  name: string;
  issuer: string | null;
  year: number | null;
  url: string | null;
}

export interface PublicProfessionalProfile {
  headline: string | null;
  bio: string | null;
  skills: string[];
  githubUrl: string | null;
  linkedinUrl: string | null;
  websiteUrl: string | null;
  certifications: Certification[];
}

export interface ProfessionalFieldError {
  field: string;
  message: string;
}

// Caracteres de control (salvo salto de línea y tab) no tienen sentido en un perfil.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const cleanText = (value: unknown): string =>
  typeof value === "string" ? value.replace(CONTROL_CHARS, "").trim() : "";

/** Una sola línea: los saltos se vuelven espacios. */
const cleanLine = (value: unknown): string =>
  cleanText(value).replace(/\s+/g, " ");

const URL_HOSTS: Partial<Record<ProfessionalKey, string>> = {
  githubUrl: "github.com",
  linkedinUrl: "linkedin.com",
};

const hostMatches = (hostname: string, expected: string): boolean => {
  const host = hostname.toLowerCase();
  return host === expected || host.endsWith(`.${expected}`);
};

/** Devuelve la URL normalizada o un mensaje de error. "" significa borrar. */
export const validatePublicUrl = (
  raw: unknown,
  expectedHost?: string,
): { value: string } | { error: string } => {
  if (raw === null || raw === undefined) return { value: "" };
  if (typeof raw !== "string") return { error: "debe ser un texto" };
  const value = cleanLine(raw);
  if (!value) return { value: "" };
  if (value.length > PROFESSIONAL_LIMITS.url) {
    return { error: `máximo ${PROFESSIONAL_LIMITS.url} caracteres` };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { error: "no es una URL válida (tiene que empezar con http:// o https://)" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { error: "solo se aceptan URLs http o https" };
  }
  if (parsed.username || parsed.password) {
    return { error: "la URL no puede incluir usuario o contraseña" };
  }
  if (!parsed.hostname.includes(".")) {
    return { error: "no es una URL válida" };
  }
  if (expectedHost && !hostMatches(parsed.hostname, expectedHost)) {
    return { error: `tiene que ser un link de ${expectedHost}` };
  }
  return { value: parsed.toString() };
};

const parseSkills = (
  raw: unknown,
  errors: ProfessionalFieldError[],
): string[] | undefined => {
  if (raw === null) return [];
  const list =
    typeof raw === "string"
      ? raw.split(",")
      : Array.isArray(raw)
        ? raw
        : undefined;
  if (!list) {
    errors.push({ field: "skills", message: "debe ser una lista" });
    return undefined;
  }
  const seen = new Set<string>();
  const skills: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") {
      errors.push({ field: "skills", message: "cada skill debe ser un texto" });
      return undefined;
    }
    const skill = cleanLine(item);
    if (!skill) continue;
    if (skill.length > PROFESSIONAL_LIMITS.skillLength) {
      errors.push({
        field: "skills",
        message: `cada skill puede tener hasta ${PROFESSIONAL_LIMITS.skillLength} caracteres`,
      });
      return undefined;
    }
    const key = skill.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    skills.push(skill);
  }
  if (skills.length > PROFESSIONAL_LIMITS.skills) {
    errors.push({
      field: "skills",
      message: `máximo ${PROFESSIONAL_LIMITS.skills} skills`,
    });
    return undefined;
  }
  return skills;
};

const parseYear = (raw: unknown): number | null | "invalid" => {
  if (raw === null || raw === undefined || raw === "") return null;
  const year = typeof raw === "number" ? raw : Number(String(raw).trim());
  const maxYear = new Date().getFullYear() + 1;
  if (!Number.isInteger(year) || year < PROFESSIONAL_LIMITS.minYear || year > maxYear) {
    return "invalid";
  }
  return year;
};

const parseCertifications = (
  raw: unknown,
  errors: ProfessionalFieldError[],
): Certification[] | undefined => {
  if (raw === null) return [];
  if (!Array.isArray(raw)) {
    errors.push({ field: "certifications", message: "debe ser una lista" });
    return undefined;
  }
  if (raw.length > PROFESSIONAL_LIMITS.certifications) {
    errors.push({
      field: "certifications",
      message: `máximo ${PROFESSIONAL_LIMITS.certifications} certificaciones`,
    });
    return undefined;
  }
  const result: Certification[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const field = `certifications[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push({ field, message: "formato inválido" });
      return undefined;
    }
    const entry = item as Record<string, unknown>;
    const name = cleanLine(entry.name);
    const issuer = cleanLine(entry.issuer);
    if (!name) {
      // Una fila vacía del formulario se ignora; una con datos pero sin nombre es error.
      if (!issuer && !entry.year && !cleanLine(entry.url)) continue;
      errors.push({ field: `${field}.name`, message: "el nombre es obligatorio" });
      return undefined;
    }
    if (name.length > PROFESSIONAL_LIMITS.certificationName) {
      errors.push({
        field: `${field}.name`,
        message: `máximo ${PROFESSIONAL_LIMITS.certificationName} caracteres`,
      });
      return undefined;
    }
    if (issuer.length > PROFESSIONAL_LIMITS.certificationIssuer) {
      errors.push({
        field: `${field}.issuer`,
        message: `máximo ${PROFESSIONAL_LIMITS.certificationIssuer} caracteres`,
      });
      return undefined;
    }
    const year = parseYear(entry.year);
    if (year === "invalid") {
      errors.push({ field: `${field}.year`, message: "año inválido" });
      return undefined;
    }
    const url = validatePublicUrl(entry.url);
    if ("error" in url) {
      errors.push({ field: `${field}.url`, message: url.error });
      return undefined;
    }
    result.push({ name, issuer: issuer || null, year, url: url.value || null });
  }
  return result;
};

/**
 * Toma del body solo las claves profesionales presentes (también acepta el objeto
 * anidado `professionalProfile`). Para borrar un campo se manda "" / [] / null:
 * se guarda "" o [] porque el repositorio descarta los null al editar.
 */
export const parseProfessionalProfileInput = (
  body: unknown,
): { values: Record<string, unknown>; errors: ProfessionalFieldError[] } => {
  const values: Record<string, unknown> = {};
  const errors: ProfessionalFieldError[] = [];
  if (!body || typeof body !== "object") return { values, errors };

  const raw = body as Record<string, unknown>;
  const nested =
    raw.professionalProfile && typeof raw.professionalProfile === "object"
      ? (raw.professionalProfile as Record<string, unknown>)
      : {};
  const source: Record<string, unknown> = { ...nested, ...raw };
  const has = (key: string) => Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined;

  for (const key of ["headline", "bio"] as const) {
    if (!has(key)) continue;
    const value = source[key];
    if (value !== null && typeof value !== "string") {
      errors.push({ field: key, message: "debe ser un texto" });
      continue;
    }
    const text = key === "headline" ? cleanLine(value) : cleanText(value);
    if (text.length > PROFESSIONAL_LIMITS[key]) {
      errors.push({ field: key, message: `máximo ${PROFESSIONAL_LIMITS[key]} caracteres` });
      continue;
    }
    values[key] = text;
  }

  for (const key of ["githubUrl", "linkedinUrl", "websiteUrl"] as const) {
    if (!has(key)) continue;
    const result = validatePublicUrl(source[key], URL_HOSTS[key]);
    if ("error" in result) {
      errors.push({ field: key, message: result.error });
      continue;
    }
    values[key] = result.value;
  }

  if (has("skills")) {
    const skills = parseSkills(source.skills, errors);
    if (skills) values.skills = skills;
  }

  if (has("certifications")) {
    const certifications = parseCertifications(source.certifications, errors);
    if (certifications) values.certifications = certifications;
  }

  return { values, errors };
};

export class ProfessionalProfileValidationError extends CodedError {
  constructor(public readonly fieldErrors: ProfessionalFieldError[]) {
    const first = fieldErrors[0];
    super(
      ERROR_CODES.PRO_INVALID,
      first
        ? `Perfil profesional inválido (${first.field}: ${first.message})`
        : "Perfil profesional inválido",
      400,
      "ProfessionalProfileValidationError",
    );
  }
}

/** Valida y devuelve las columnas a guardar; tira error 400 si algo no cierra. */
export const buildProfessionalUpdate = (body: unknown): Record<string, unknown> => {
  const { values, errors } = parseProfessionalProfileInput(body);
  if (errors.length > 0) throw new ProfessionalProfileValidationError(errors);
  return values;
};

const parseStoredJson = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const nonEmpty = (value: unknown): string | null => {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text : null;
};

/** Lo que se muestra a cualquiera. Tolera filas viejas (null) y JSON guardado como texto. */
export const toPublicProfessionalProfile = (user: any): PublicProfessionalProfile => {
  const skillsRaw = parseStoredJson(user?.skills);
  const certsRaw = parseStoredJson(user?.certifications);
  return {
    headline: nonEmpty(user?.headline),
    bio: nonEmpty(user?.bio),
    skills: Array.isArray(skillsRaw)
      ? skillsRaw.filter((s): s is string => typeof s === "string" && s.trim() !== "")
      : [],
    githubUrl: nonEmpty(user?.githubUrl),
    linkedinUrl: nonEmpty(user?.linkedinUrl),
    websiteUrl: nonEmpty(user?.websiteUrl),
    certifications: Array.isArray(certsRaw)
      ? certsRaw
          .filter((c: any) => c && typeof c === "object" && nonEmpty(c.name))
          .map((c: any) => ({
            name: String(c.name).trim(),
            issuer: nonEmpty(c.issuer),
            year: Number.isInteger(c.year) ? c.year : null,
            url: nonEmpty(c.url),
          }))
      : [],
  };
};

export const hasProfessionalContent = (p: PublicProfessionalProfile): boolean =>
  Boolean(
    p.headline ||
      p.bio ||
      p.githubUrl ||
      p.linkedinUrl ||
      p.websiteUrl ||
      p.skills.length ||
      p.certifications.length,
  );
