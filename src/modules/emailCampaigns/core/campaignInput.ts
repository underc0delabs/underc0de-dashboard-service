/**
 * Validación de lo que carga el panel para una campaña de mail.
 *
 * Seguridad: el contenido es texto plano (nunca HTML del panel). La plantilla lo escapa,
 * así que un admin comprometido no puede meter scripts, formularios ni imágenes de
 * rastreo. Los enlaces del botón solo pueden ir a dominios propios o a las tiendas.
 */

export const AUDIENCES = ["all", "not_pro", "no_push", "inactive_30", "inactive_90"] as const;
export type Audience = (typeof AUDIENCES)[number];

export const AUDIENCE_LABELS: Record<Audience, string> = {
  all: "Todos los registrados",
  not_pro: "Registrados que no son PRO",
  no_push: "Registrados sin notificaciones push",
  inactive_30: "Sin abrir la app en 30 días (necesita 30 días de historial)",
  inactive_90: "Sin abrir la app en 90 días (necesita 90 días de historial)",
};

export const isAudience = (value: unknown): value is Audience =>
  typeof value === "string" && (AUDIENCES as readonly string[]).includes(value);

// Hosts exactos (sin comodines: un subdominio con contenido de usuarios o una redirección abierta no entra).
const ALLOWED_CTA_HOSTS = [
  "underc0de.org",
  "www.underc0de.org",
  "underc0de.net",
  "www.underc0de.net",
  "api.underc0de.net",
  "play.google.com",
  "apps.apple.com",
];

/** URL normalizada (url.href) si es un destino permitido; si no, null. */
export const normalizeCtaUrl = (value: string): string | null => {
  if (value.length > 500 || /[\\\s<>"'`]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (!ALLOWED_CTA_HOSTS.includes(url.hostname.toLowerCase())) return null;
  return url.href.length <= 500 ? url.href : null;
};

export const isAllowedCtaUrl = (value: string): boolean => normalizeCtaUrl(value) !== null;

export type CampaignInput = {
  name: string;
  subject: string;
  preheader: string | null;
  heading: string;
  body: string;
  ctaLabel: string | null;
  ctaUrl: string | null;
  audience: Audience;
};

export type ValidationResult =
  | { ok: true; value: CampaignInput }
  | { ok: false; errors: string[] };

// Controles invisibles y saltos de línea raros; en el cuerpo se permiten \n.
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g;

const cleanLine = (value: unknown): string =>
  typeof value === "string" ? value.replace(CONTROL_RE, "").replace(/[\r\n\t]+/g, " ").trim() : "";

const cleanBody = (value: unknown): string =>
  typeof value === "string"
    ? value.replace(/\r\n?/g, "\n").replace(CONTROL_RE, "").replace(/\t/g, " ").replace(/\n{3,}/g, "\n\n").trim()
    : "";

const LIMITS = { name: 120, subject: 160, preheader: 200, heading: 160, body: 5000, ctaLabel: 60 };

export const validateCampaignInput = (raw: any): ValidationResult => {
  const errors: string[] = [];
  const name = cleanLine(raw?.name);
  const subject = cleanLine(raw?.subject);
  const preheader = cleanLine(raw?.preheader);
  const heading = cleanLine(raw?.heading);
  const body = cleanBody(raw?.body);
  const ctaLabel = cleanLine(raw?.ctaLabel);
  const ctaUrl = cleanLine(raw?.ctaUrl);
  const audience = raw?.audience;

  const required = (label: string, value: string, max: number) => {
    if (!value) errors.push(`Falta ${label}`);
    else if (value.length > max) errors.push(`${label} supera ${max} caracteres`);
  };
  required("el nombre interno", name, LIMITS.name);
  required("el asunto", subject, LIMITS.subject);
  required("el título", heading, LIMITS.heading);
  required("el texto", body, LIMITS.body);
  if (preheader.length > LIMITS.preheader) errors.push(`El preencabezado supera ${LIMITS.preheader} caracteres`);
  if (ctaLabel.length > LIMITS.ctaLabel) errors.push(`El texto del botón supera ${LIMITS.ctaLabel} caracteres`);
  if (Boolean(ctaLabel) !== Boolean(ctaUrl)) errors.push("El botón necesita texto y enlace (o ninguno de los dos)");
  const ctaHref = ctaUrl ? normalizeCtaUrl(ctaUrl) : null;
  if (ctaUrl && !ctaHref) {
    errors.push("El enlace del botón tiene que ser https a underc0de.org, underc0de.net o las tiendas de apps");
  }
  if (!isAudience(audience)) errors.push("Audiencia inválida");

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      subject,
      preheader: preheader || null,
      heading,
      body,
      ctaLabel: ctaLabel || null,
      ctaUrl: ctaHref,
      audience: audience as Audience,
    },
  };
};

/** Email "simple" (sin comentarios, comillas ni grupos): lo único que se manda. */
const SIMPLE_EMAIL_RE = /^[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*\.[a-z]{2,24}$/;

export const normalizeEmail = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !SIMPLE_EMAIL_RE.test(email)) return null;
  return email;
};

/** Para el SQL: la misma regla, en sintaxis de Postgres (~*). */
export const SQL_SIMPLE_EMAIL_RE = "^[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(\\.[a-z0-9-]{1,63})*\\.[a-z]{2,24}$";
