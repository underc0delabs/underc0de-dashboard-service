/**
 * Páginas públicas de los links compartibles (sorteo e invitación).
 *
 * No hay universal links / app links configurados: el link https abre esta
 * página, que intenta abrir la app con el esquema propio (underc0de://) y si
 * no está instalada muestra los botones de las tiendas. Las metas OG hacen que
 * WhatsApp/Telegram/etc. muestren la vista previa del sorteo.
 */

export const ANDROID_PACKAGE = "org.underc0de";
export const APP_SCHEME = "underc0de";

export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export type StoreLinks = {
  playStoreUrl: string | null;
  appStoreUrl: string | null;
};

export const truncate = (value: string, max: number): string => {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
};

/** intent:// abre la app en Android o, si no está, la URL de fallback (Play Store). */
export const buildAndroidIntentUrl = (
  hostAndPath: string,
  fallbackUrl: string | null,
): string => {
  const fallback = fallbackUrl
    ? `S.browser_fallback_url=${encodeURIComponent(fallbackUrl)};`
    : "";
  return `intent://${hostAndPath}#Intent;scheme=${APP_SCHEME};package=${ANDROID_PACKAGE};${fallback}end`;
};

/** JSON para meter dentro de <script>: sin "<" literal (no se puede cerrar el tag). */
export const jsonForScript = (value: unknown): string =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

type PageInput = {
  title: string;
  description: string;
  canonicalUrl: string;
  imageUrl?: string | null;
  /** Tamaño de la imagen OG (WhatsApp/LinkedIn la muestran grande si lo saben). */
  imageSize?: { width: number; height: number } | null;
  /**
   * Abrir la app solo al cargar: "all" (comportamiento histórico), "android"
   * (en iOS un esquema propio sin la app instalada muestra un error) o "none".
   */
  autoOpen?: "all" | "android" | "none";
  /** Si viene, el botón #copy-code copia este texto al portapapeles. */
  copyText?: string | null;
  /** host + path del deep link, p. ej. "raffle/<id>" */
  deepLinkPath: string;
  heading: string;
  bodyHtml: string;
  openAppLabel: string;
  stores: StoreLinks;
};

export const renderSharePage = (input: PageInput): string => {
  const deepLink = `${APP_SCHEME}://${input.deepLinkPath}`;
  const intentUrl = buildAndroidIntentUrl(input.deepLinkPath, input.stores.playStoreUrl);
  const title = escapeHtml(input.title);
  const description = escapeHtml(input.description);
  const canonical = escapeHtml(input.canonicalUrl);
  const image = input.imageUrl ? escapeHtml(input.imageUrl) : null;
  const imageSizeMeta =
    image && input.imageSize
      ? `<meta property="og:image:width" content="${Math.round(input.imageSize.width)}" />
    <meta property="og:image:height" content="${Math.round(input.imageSize.height)}" />`
      : "";
  const autoOpen = input.autoOpen ?? "all";
  const copyText = input.copyText ?? null;
  const storeButtons = [
    input.stores.playStoreUrl
      ? `<a class="store" href="${escapeHtml(input.stores.playStoreUrl)}">Descargar en Google Play</a>`
      : "",
    input.stores.appStoreUrl
      ? `<a class="store" href="${escapeHtml(input.stores.appStoreUrl)}">Descargar en App Store</a>`
      : "",
  ].join("");

  return `<!DOCTYPE html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <meta name="description" content="${description}" />
    <link rel="canonical" href="${canonical}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Underc0de" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:url" content="${canonical}" />
    ${image ? `<meta property="og:image" content="${image}" />` : ""}
    ${imageSizeMeta}
    <meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    ${image ? `<meta name="twitter:image" content="${image}" />` : ""}
    <style>
      body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0b0f19; color: #f5f7fb; }
      main { max-width: 480px; margin: 0 auto; padding: 32px 20px; text-align: center; }
      img.hero { width: 100%; max-height: 260px; object-fit: cover; border-radius: 16px; }
      h1 { font-size: 1.4rem; margin: 20px 0 8px; }
      p { color: #c5cbe0; line-height: 1.5; }
      .code { display: inline-block; font-size: 1.6rem; letter-spacing: 4px; font-weight: 700; padding: 10px 18px; border: 1px dashed #22d3ee; border-radius: 12px; color: #22d3ee; margin: 8px 0 16px; }
      a.open { display: block; background: #22d3ee; color: #0b0f19; font-weight: 700; padding: 14px; border-radius: 12px; text-decoration: none; margin: 20px 0 12px; }
      a.store { display: block; border: 1px solid #3b4260; color: #f5f7fb; padding: 12px; border-radius: 12px; text-decoration: none; margin: 8px 0; }
      button.copy { background: transparent; border: 1px solid #22d3ee; color: #22d3ee; font-weight: 700; padding: 8px 14px; border-radius: 10px; font-size: 0.95rem; cursor: pointer; }
      .hint { font-size: 0.9rem; color: #8f98b8; }
      .inviter { color: #22d3ee; font-weight: 700; }
      a.profile { color: #c5cbe0; }
    </style>
  </head>
  <body>
    <main>
      ${image ? `<img class="hero" src="${image}" alt="" />` : ""}
      <h1>${escapeHtml(input.heading)}</h1>
      ${input.bodyHtml}
      <a class="open" id="open-app" href="${escapeHtml(deepLink)}">${escapeHtml(input.openAppLabel)}</a>
      ${storeButtons}
    </main>
    <script>
      (function () {
        var isAndroid = /android/i.test(navigator.userAgent);
        var target = isAndroid ? ${jsonForScript(intentUrl)} : ${jsonForScript(deepLink)};
        document.getElementById("open-app").setAttribute("href", target);
        var autoOpen = ${jsonForScript(autoOpen)};
        if (autoOpen === "all" || (autoOpen === "android" && isAndroid)) {
          window.location.href = target;
        }
        var copyText = ${jsonForScript(copyText)};
        var copyButton = document.getElementById("copy-code");
        if (copyText && copyButton) {
          copyButton.addEventListener("click", function () {
            var done = function () { copyButton.textContent = "¡Copiado!"; };
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(copyText).then(done, function () {});
            }
          });
        }
      })();
    </script>
  </body>
</html>`;
};

export const renderRaffleSharePage = (input: {
  raffleId: string;
  title: string;
  description: string;
  imageUrl: string | null;
  canonicalUrl: string;
  stores: StoreLinks;
}): string =>
  renderSharePage({
    title: `${truncate(input.title, 90)} · Sorteo Underc0de`,
    description: truncate(input.description, 200),
    canonicalUrl: input.canonicalUrl,
    imageUrl: input.imageUrl,
    deepLinkPath: `raffle/${encodeURIComponent(input.raffleId)}`,
    heading: truncate(input.title, 120),
    bodyHtml: `<p>${escapeHtml(truncate(input.description, 400))}</p><p>Participá desde la app de Underc0de.</p>`,
    openAppLabel: "Ver el sorteo en la app",
    stores: input.stores,
  });

export const renderUnavailableRafflePage = (input: {
  canonicalUrl: string;
  stores: StoreLinks;
}): string =>
  renderSharePage({
    title: "Sorteos Underc0de",
    description: "Sorteos para la comunidad de Underc0de.",
    canonicalUrl: input.canonicalUrl,
    deepLinkPath: "raffles",
    heading: "Este sorteo no está disponible",
    bodyHtml: "<p>Mirá los sorteos activos en la app de Underc0de.</p>",
    openAppLabel: "Abrir Underc0de",
    stores: input.stores,
  });

/** Textos de la vista previa según qué tarjeta se compartió. */
const INVITE_COPY: Record<string, { title: (who: string) => string; description: string }> = {
  credential: {
    title: who => `${who} te muestra su credencial de Underc0de`,
    description:
      "Sumate a Underc0de, la comunidad hispana de hacking y seguridad informática, y armá tu propia credencial de miembro.",
  },
  badge: {
    title: who => `${who} ganó una insignia en Underc0de`,
    description:
      "Insignias, niveles y rachas por participar en la comunidad hispana de hacking. Sumate con esta invitación.",
  },
  level: {
    title: who => `${who} subió de nivel en Underc0de`,
    description:
      "De script kiddie a leyenda: sumá XP participando en la comunidad hispana de hacking. Sumate con esta invitación.",
  },
  challenge: {
    title: who => `${who} resolvió el reto del día de Underc0de`,
    description:
      "Un mini-CTF por día para aprender seguridad informática en 5 minutos. ¿Te animás? Sumate con esta invitación.",
  },
  profile: {
    title: who => `Mirá el perfil de ${who} en Underc0de`,
    description:
      "Sumate a Underc0de, la comunidad hispana de hacking y seguridad informática.",
  },
};

const DEFAULT_INVITE_DESCRIPTION =
  "Sumate a la comunidad de Underc0de con este código de invitación y ganá chances extra en los sorteos.";

const inviteCopyFor = (channel: string | null) =>
  channel && Object.prototype.hasOwnProperty.call(INVITE_COPY, channel)
    ? INVITE_COPY[channel]
    : undefined;

export const OG_INVITE_IMAGE_SIZE = { width: 1200, height: 630 };

/** Imagen OG estática por canal (public/og/). El canal ya viene de una lista cerrada. */
export const inviteOgImagePath = (channel: string | null): string =>
  `/og/invite-${inviteCopyFor(channel) ? channel : "invite"}.png`;

/**
 * Link a Play Store con el referrer de instalación (ref=<code>&c=<canal>): la
 * app lo lee al primer arranque con getInstallReferrer, así el código no se
 * pierde cuando la persona instala desde la tienda.
 */
export const withPlayInstallReferrer = (
  playStoreUrl: string | null,
  code: string,
  channel: string | null,
): string | null => {
  if (!playStoreUrl) return null;
  try {
    const url = new URL(playStoreUrl);
    const referrer = `ref=${code}${channel ? `&c=${channel}` : ""}`;
    url.searchParams.set("referrer", referrer);
    return url.toString();
  } catch {
    return playStoreUrl;
  }
};

export const renderInvitePage = (input: {
  /** null si el código no existe: se muestra la invitación genérica sin código. */
  code: string | null;
  channel?: string | null;
  inviter?: { username: string } | null;
  canonicalUrl: string;
  imageUrl?: string | null;
  profileUrl?: string | null;
  stores: StoreLinks;
}): string => {
  const channel = input.channel ?? null;
  const code = input.code;
  const who = input.inviter ? `@${truncate(input.inviter.username, 40)}` : null;
  const copy = inviteCopyFor(channel);
  const title = who
    ? copy
      ? copy.title(who)
      : `${who} te invita a Underc0de`
    : "Te invitaron a Underc0de";
  const description = copy?.description ?? DEFAULT_INVITE_DESCRIPTION;
  const stores: StoreLinks = code
    ? {
        ...input.stores,
        playStoreUrl: withPlayInstallReferrer(input.stores.playStoreUrl, code, channel),
      }
    : input.stores;
  const deepLinkPath = code
    ? `invite/${encodeURIComponent(code)}${channel ? `?c=${encodeURIComponent(channel)}` : ""}`
    : "invite";

  const inviterLine = who
    ? `<p><span class="inviter">${escapeHtml(who)}</span> te invita a sumarte a la comunidad hispana de hacking y seguridad informática.</p>`
    : "<p>Sumate a la comunidad hispana de hacking y seguridad informática.</p>";
  const codeBlock = code
    ? `<p>Tu código de invitación:</p><div class="code">${escapeHtml(code)}</div><div><button type="button" class="copy" id="copy-code">Copiar código</button></div>
      <p>Instalá la app y cargá este código al crear tu cuenta: vos y quien te invitó suman chances extra en los sorteos.</p>
      <p class="hint">¿Ya instalaste la app? Volvé a este link y tocá «Abrir en la app»: el código se carga solo.</p>`
    : "";
  const profileLink =
    who && input.profileUrl
      ? `<p class="hint"><a class="profile" href="${escapeHtml(input.profileUrl)}">Ver el perfil de ${escapeHtml(who)}</a></p>`
      : "";

  return renderSharePage({
    title,
    description,
    canonicalUrl: input.canonicalUrl,
    imageUrl: input.imageUrl ?? null,
    imageSize: input.imageUrl ? OG_INVITE_IMAGE_SIZE : null,
    deepLinkPath,
    heading: title,
    bodyHtml: `${inviterLine}${codeBlock}${profileLink}`,
    openAppLabel: "Abrir en la app",
    stores,
    autoOpen: "android",
    copyText: code,
  });
};
