import { escapeHtml } from "../../../helpers/publicProfilePage.js";

/**
 * Plantilla fija del mail de reactivación (HTML con tablas y estilos en línea, más una
 * versión en texto). Todo lo variable se escapa; el cuerpo es texto plano: líneas en
 * blanco separan párrafos y un salto simple es un <br>.
 *
 * Personalización: {{nombre}} se reemplaza por el nombre del usuario (o "" si no hay).
 */

export type TemplateContent = {
  subject: string;
  preheader: string | null;
  heading: string;
  body: string;
  ctaLabel: string | null;
  ctaUrl: string | null;
};

export type TemplateContext = {
  firstName: string | null;
  unsubscribeUrl: string;
  footerAddress?: string | null;
  appStoreUrl?: string | null;
  playStoreUrl?: string | null;
};

export type RenderedEmail = { subject: string; html: string; text: string };

const NAME_RE = /\{\{\s*nombre\s*\}\}/gi;

const cleanName = (value: string | null): string => {
  if (!value) return "";
  const first = value
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069<>$]/g, "")
    .trim()
    .split(/\s+/)[0] ?? "";
  return first.slice(0, 40);
};

const personalize = (value: string, firstName: string): string => {
  // Función, no string: así "$&", "$`" o "$'" en el nombre no se interpretan como patrones.
  if (firstName) return value.replace(NAME_RE, () => firstName);
  // Sin nombre: "Te extrañamos, {{nombre}}" -> "Te extrañamos"; "{{nombre}}, volvé" -> "Volvé".
  const out = value
    .replace(/[ \t]*,[ \t]*\{\{\s*nombre\s*\}\}/gi, "")
    .replace(/\{\{\s*nombre\s*\}\}[ \t]*,[ \t]*/gi, "")
    .replace(NAME_RE, "")
    .replace(/[ \t]+([,.!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return out.charAt(0).toUpperCase() + out.slice(1);
};

const paragraphsHtml = (body: string): string =>
  body
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map(
      (p) =>
        `<p style="margin:0 0 16px;font-size:16px;line-height:24px;color:#d7dee8;">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");

export const renderCampaignEmail = (content: TemplateContent, ctx: TemplateContext): RenderedEmail => {
  const firstName = cleanName(ctx.firstName);
  const subject = personalize(content.subject, firstName).replace(/[\r\n]+/g, " ").trim();
  const heading = personalize(content.heading, firstName);
  const body = personalize(content.body, firstName);
  const preheader = content.preheader ? personalize(content.preheader, firstName) : "";

  const cta =
    content.ctaLabel && content.ctaUrl
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;"><tr><td style="border-radius:10px;background:#ff7a18;">
<a href="${escapeHtml(content.ctaUrl)}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 28px;font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(content.ctaLabel)}</a>
</td></tr></table>`
      : "";

  const stores = [
    ctx.playStoreUrl ? `<a href="${escapeHtml(ctx.playStoreUrl)}" style="color:#7fb8e6;text-decoration:underline;">Google Play</a>` : "",
    ctx.appStoreUrl ? `<a href="${escapeHtml(ctx.appStoreUrl)}" style="color:#7fb8e6;text-decoration:underline;">App Store</a>` : "",
  ].filter(Boolean);

  const html = `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#0b1220;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#0b1220;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#121c2e;border-radius:16px;font-family:Arial,Helvetica,sans-serif;">
<tr><td style="padding:28px 32px 8px;font-size:22px;font-weight:bold;letter-spacing:1px;color:#1488cc;">UNDERC0DE</td></tr>
<tr><td style="padding:8px 32px 0;">
<h1 style="margin:0 0 20px;font-size:24px;line-height:32px;color:#ffffff;">${escapeHtml(heading)}</h1>
${paragraphsHtml(body)}
${cta}
</td></tr>
<tr><td style="padding:16px 32px 28px;border-top:1px solid #23314a;font-size:12px;line-height:18px;color:#8a97ab;">
${stores.length ? `Descargá la app: ${stores.join(" · ")}<br><br>` : ""}Recibís este mail porque te registraste en la app de Underc0de.
Si no querés recibir más, <a href="${escapeHtml(ctx.unsubscribeUrl)}" style="color:#8a97ab;text-decoration:underline;">date de baja acá</a>.
${ctx.footerAddress ? `<br>${escapeHtml(ctx.footerAddress)}` : ""}
</td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    heading,
    "",
    body,
    "",
    content.ctaLabel && content.ctaUrl ? `${content.ctaLabel}: ${content.ctaUrl}` : "",
    stores.length ? `Descargá la app: ${[ctx.playStoreUrl, ctx.appStoreUrl].filter(Boolean).join(" | ")}` : "",
    "",
    "--",
    "Recibís este mail porque te registraste en la app de Underc0de.",
    `Para darte de baja: ${ctx.unsubscribeUrl}`,
    ctx.footerAddress ?? "",
  ]
    .filter((line, i, all) => !(line === "" && all[i - 1] === ""))
    .join("\n")
    .trim();

  return { subject, html, text };
};
