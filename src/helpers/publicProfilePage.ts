import {
  hasProfessionalContent,
  PublicProfessionalProfile,
} from "../modules/users/core/domain/professionalProfile.js";

export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** Usernames del foro: letras, números, espacios y algunos signos. Nada de "/" ni "<". */
export const PUBLIC_USERNAME_PATTERN = /^[\p{L}\p{N} ._\-]{1,80}$/u;

export interface PublicProfilePageData {
  username: string;
  displayName: string;
  avatarUrl: string | null;
  isPro: boolean;
  memberSince: Date | string | null;
  professional: PublicProfessionalProfile;
}

export interface PublicProfilePageOptions {
  /** URL canónica de la página (og:url). */
  pageUrl: string;
  /** Deep link que abre el perfil en la app. */
  deepLink: string;
  appStoreUrl?: string | null;
  playStoreUrl?: string | null;
}

/** Solo http/https llegan a un href (las URLs ya se validaron al guardar; esto es por las dudas). */
const safeHref = (url: string | null | undefined): string | null => {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
};

const truncate = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

export const buildPublicProfileDescription = (data: PublicProfilePageData): string => {
  const p = data.professional;
  const parts: string[] = [];
  if (p.headline) parts.push(p.headline);
  if (p.bio) parts.push(p.bio);
  if (!p.bio && p.skills.length) parts.push(`Skills: ${p.skills.slice(0, 6).join(", ")}`);
  if (parts.length === 0) parts.push("Miembro de la comunidad Underc0de.");
  return truncate(parts.join(" · ").replace(/\s+/g, " "), 200);
};

const storeButtons = (opts: PublicProfilePageOptions): string => {
  const buttons: string[] = [];
  const ios = safeHref(opts.appStoreUrl);
  const android = safeHref(opts.playStoreUrl);
  if (ios) buttons.push(`<a class="btn store" href="${escapeHtml(ios)}">Descargar para iPhone</a>`);
  if (android) buttons.push(`<a class="btn store" href="${escapeHtml(android)}">Descargar para Android</a>`);
  return buttons.join("\n        ");
};

/** HTML liviano (sin JS de terceros) para compartir el perfil público. */
export const renderPublicProfilePage = (
  data: PublicProfilePageData,
  opts: PublicProfilePageOptions,
): string => {
  const p = data.professional;
  const name = data.displayName.trim() || data.username;
  const title = `${name} (@${data.username}) · Underc0de`;
  const description = buildPublicProfileDescription(data);
  const avatar = safeHref(data.avatarUrl);
  const pageUrl = safeHref(opts.pageUrl);

  const links = [
    { label: "GitHub", url: safeHref(p.githubUrl) },
    { label: "LinkedIn", url: safeHref(p.linkedinUrl) },
    { label: "Sitio / portfolio", url: safeHref(p.websiteUrl) },
  ]
    .filter((l) => l.url)
    .map(
      (l) =>
        `<a class="chip link" rel="nofollow noopener noreferrer" target="_blank" href="${escapeHtml(l.url!)}">${escapeHtml(l.label)}</a>`,
    )
    .join("");

  const skills = p.skills
    .map((s) => `<span class="chip">${escapeHtml(s)}</span>`)
    .join("");

  const certifications = p.certifications
    .map((c) => {
      const meta = [c.issuer, c.year ? String(c.year) : null].filter(Boolean).join(" · ");
      const href = safeHref(c.url);
      const nameHtml = href
        ? `<a rel="nofollow noopener noreferrer" target="_blank" href="${escapeHtml(href)}">${escapeHtml(c.name)}</a>`
        : escapeHtml(c.name);
      return `<li>${nameHtml}${meta ? `<span class="muted"> — ${escapeHtml(meta)}</span>` : ""}</li>`;
    })
    .join("");

  const since = data.memberSince ? new Date(data.memberSince) : null;
  const sinceLabel =
    since && !Number.isNaN(since.getTime())
      ? `Miembro desde ${since.getUTCFullYear()}`
      : "";

  const stores = storeButtons(opts);

  return `<!DOCTYPE html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    <meta name="description" content="${escapeHtml(description)}" />
    <meta property="og:type" content="profile" />
    <meta property="og:site_name" content="Underc0de" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    ${pageUrl ? `<meta property="og:url" content="${escapeHtml(pageUrl)}" />` : ""}
    ${avatar ? `<meta property="og:image" content="${escapeHtml(avatar)}" />` : ""}
    <meta property="profile:username" content="${escapeHtml(data.username)}" />
    <meta name="twitter:card" content="summary" />
    <meta name="twitter:title" content="${escapeHtml(title)}" />
    <meta name="twitter:description" content="${escapeHtml(description)}" />
    <style>
      body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #07090f; color: #e8edf5; }
      main { max-width: 560px; margin: 0 auto; padding: 32px 20px 48px; }
      .card { background: #111622; border: 1px solid #1f2838; border-radius: 16px; padding: 24px; }
      .head { display: flex; gap: 16px; align-items: center; }
      .avatar { width: 72px; height: 72px; border-radius: 50%; object-fit: cover; background: #1f2838; flex-shrink: 0; }
      h1 { font-size: 1.35rem; margin: 0; }
      .user { color: #8a96ab; margin: 2px 0 0; }
      .pro { display: inline-block; font-size: .7rem; font-weight: 700; color: #ff8a00; border: 1px solid #ff8a00; border-radius: 6px; padding: 1px 6px; margin-left: 6px; vertical-align: middle; }
      .headline { font-size: 1.05rem; margin: 18px 0 6px; color: #3ee0ff; }
      .bio { white-space: pre-line; line-height: 1.45; margin: 0 0 12px; }
      h2 { font-size: .75rem; letter-spacing: .12em; text-transform: uppercase; color: #8a96ab; margin: 20px 0 8px; }
      .chips { display: flex; flex-wrap: wrap; gap: 8px; }
      .chip { background: #1a2131; border-radius: 999px; padding: 5px 12px; font-size: .85rem; color: #e8edf5; text-decoration: none; }
      .chip.link { border: 1px solid #3ee0ff; color: #3ee0ff; }
      ul { padding-left: 18px; margin: 0; } li { margin: 4px 0; } li a { color: #3ee0ff; }
      .muted { color: #8a96ab; }
      .cta { margin-top: 24px; text-align: center; }
      .btn { display: block; margin: 10px 0; padding: 13px; border-radius: 12px; font-weight: 600; text-decoration: none; }
      .btn.primary { background: #3ee0ff; color: #07090f; }
      .btn.store { border: 1px solid #3ee0ff; color: #3ee0ff; }
      footer { text-align: center; color: #8a96ab; font-size: .8rem; margin-top: 24px; }
    </style>
  </head>
  <body>
    <main>
      <div class="card">
        <div class="head">
          ${avatar ? `<img class="avatar" src="${escapeHtml(avatar)}" alt="" />` : `<div class="avatar"></div>`}
          <div>
            <h1>${escapeHtml(name)}${data.isPro ? `<span class="pro">PRO</span>` : ""}</h1>
            <p class="user">@${escapeHtml(data.username)}${sinceLabel ? ` · ${escapeHtml(sinceLabel)}` : ""}</p>
          </div>
        </div>
        ${p.headline ? `<p class="headline">${escapeHtml(p.headline)}</p>` : ""}
        ${p.bio ? `<p class="bio">${escapeHtml(p.bio)}</p>` : ""}
        ${links ? `<div class="chips">${links}</div>` : ""}
        ${skills ? `<h2>Skills</h2><div class="chips">${skills}</div>` : ""}
        ${certifications ? `<h2>Certificaciones</h2><ul>${certifications}</ul>` : ""}
        ${hasProfessionalContent(p) ? "" : `<p class="muted">Todavía no completó su perfil profesional.</p>`}
      </div>
      <div class="cta">
        <p>Conectá con ${escapeHtml(name)} y con toda la comunidad desde la app de Underc0de.</p>
        <a class="btn primary" href="${escapeHtml(opts.deepLink)}">Ver en la app</a>
        ${stores}
      </div>
      <footer>Underc0de · Comunidad de informática y seguridad</footer>
    </main>
  </body>
</html>`;
};

export const renderPublicProfileNotFoundPage = (opts: {
  appStoreUrl?: string | null;
  playStoreUrl?: string | null;
}): string => `<!DOCTYPE html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>Perfil no encontrado · Underc0de</title>
  </head>
  <body style="font-family: system-ui, sans-serif; text-align: center; padding: 2rem; background: #07090f; color: #e8edf5;">
    <p>Este perfil no existe o no está disponible.</p>
    ${storeButtons({ pageUrl: "", deepLink: "", ...opts }).replace(/class="btn store"/g, 'style="display:block;margin:10px auto;color:#3ee0ff"')}
  </body>
</html>`;
