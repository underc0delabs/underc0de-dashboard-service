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

type PageInput = {
  title: string;
  description: string;
  canonicalUrl: string;
  imageUrl?: string | null;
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
        var target = isAndroid ? ${JSON.stringify(intentUrl)} : ${JSON.stringify(deepLink)};
        document.getElementById("open-app").setAttribute("href", target);
        window.location.href = target;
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

export const renderInvitePage = (input: {
  code: string;
  canonicalUrl: string;
  stores: StoreLinks;
}): string =>
  renderSharePage({
    title: "Te invitaron a Underc0de",
    description:
      "Sumate a la comunidad de Underc0de con este código de invitación y ganá chances extra en los sorteos.",
    canonicalUrl: input.canonicalUrl,
    deepLinkPath: `invite/${encodeURIComponent(input.code)}`,
    heading: "Te invitaron a Underc0de",
    bodyHtml: `<p>Tu código de invitación:</p><div class="code">${escapeHtml(input.code)}</div><p>Instalá la app y cargá este código al crear tu cuenta: vos y quien te invitó suman chances extra en los sorteos.</p>`,
    openAppLabel: "Abrir en la app",
    stores: input.stores,
  });
