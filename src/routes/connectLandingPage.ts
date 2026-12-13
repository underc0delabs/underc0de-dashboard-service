/**
 * Página de https://api.underc0de.net/connect/<código> (el QR de la credencial).
 *
 * Con la app instalada y los App Links / Universal Links verificados, el link
 * abre la app directo y esta página no se ve. Se ve cuando la app no está (o
 * el sistema no verificó el dominio): botón grande para abrir la app y los de
 * las tiendas para instalarla.
 */
import {
  buildAndroidIntentUrl,
  escapeHtml,
  jsonForScript,
  truncate,
  type StoreLinks,
} from "./publicSharePages.js";

/** Misma regla que la app y que el backend al generar los códigos. */
export const CONNECT_SHARE_CODE_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** Logo chico: solo el pulpo (public/brand). */
export const CONNECT_PAGE_LOGO_PATH = "/brand/underc0de-mark.png";

export type ConnectPageMember = {
  username: string;
  displayName: string;
  avatarUrl: string | null;
};

/** Solo http/https llegan a un src/href. */
const safeHttpUrl = (url: string | null | undefined): string | null => {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
};

export const renderConnectPage = (input: {
  shareCode: string;
  /** null si el código no existe o no se pudo resolver: página genérica. */
  member: ConnectPageMember | null;
  canonicalUrl: string;
  stores: StoreLinks;
}): string => {
  const deepLinkPath = `connect/${encodeURIComponent(input.shareCode)}`;
  const deepLink = `underc0de://${deepLinkPath}`;
  const intentUrl = buildAndroidIntentUrl(deepLinkPath, input.stores.playStoreUrl);
  const playUrl = safeHttpUrl(input.stores.playStoreUrl);
  const appStoreUrl = safeHttpUrl(input.stores.appStoreUrl);

  const member = input.member;
  const username = member ? truncate(member.username, 40) : "";
  const name = member ? truncate(member.displayName.trim() || member.username, 60) : "";
  const avatar = member ? safeHttpUrl(member.avatarUrl) : null;
  const initial = (name || "?").charAt(0).toUpperCase();

  const title = member
    ? `Agregá a ${name} como amigo en Underc0de`
    : "Conectá con un miembro de Underc0de";
  const description =
    "Underc0de es la comunidad hispana de hacking y seguridad informática. Instalá la app para sumar amigos, chatear y participar.";

  const memberCard = member
    ? `<div class="member">
        ${
          avatar
            ? `<img class="avatar" src="${escapeHtml(avatar)}" alt="" referrerpolicy="no-referrer" />`
            : `<div class="avatar initial" aria-hidden="true">${escapeHtml(initial)}</div>`
        }
        <div class="who">
          <div class="name">${escapeHtml(name)}</div>
          <div class="user">@${escapeHtml(username)}</div>
        </div>
      </div>`
    : "";

  const storeLinks = [
    playUrl
      ? `<a class="store" id="store-android" href="${escapeHtml(playUrl)}"><span class="small">Disponible en</span><span class="big">Google Play</span></a>`
      : "",
    appStoreUrl
      ? `<a class="store" id="store-ios" href="${escapeHtml(appStoreUrl)}"><span class="small">Descargalo en el</span><span class="big">App Store</span></a>`
      : "",
  ].join("");

  return `<!DOCTYPE html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <meta name="referrer" content="no-referrer" />
    <meta name="theme-color" content="#07090f" />
    <title>${escapeHtml(title)}</title>
    <meta name="description" content="${escapeHtml(description)}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Underc0de" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:url" content="${escapeHtml(input.canonicalUrl)}" />
    <link rel="icon" href="${CONNECT_PAGE_LOGO_PATH}" />
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; min-height: 100vh; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #e8edf5;
        background: radial-gradient(circle at 50% -10%, #12324a 0%, #07090f 55%) fixed; }
      main { max-width: 440px; margin: 0 auto; padding: 36px 20px 40px; text-align: center; }
      .logo { width: 64px; height: 64px; border-radius: 50%; display: block; margin: 0 auto 10px; }
      .brand { font-weight: 800; letter-spacing: 3px; font-size: 0.8rem; color: #22d3ee; margin-bottom: 24px; }
      .card { background: rgba(17, 22, 34, 0.92); border: 1px solid #1f2838; border-radius: 20px; padding: 24px 20px; }
      .member { display: flex; align-items: center; gap: 14px; text-align: left; background: #0b0f19; border: 1px solid #1f2838; border-radius: 14px; padding: 12px 14px; margin-bottom: 18px; }
      .avatar { width: 56px; height: 56px; border-radius: 50%; object-fit: cover; flex-shrink: 0; background: #1f2838; }
      .avatar.initial { display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 1.4rem; color: #22d3ee; }
      .who { min-width: 0; }
      .name { font-weight: 700; font-size: 1.05rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .user { color: #8f98b8; font-size: 0.9rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      h1 { font-size: 1.35rem; line-height: 1.3; margin: 0 0 8px; }
      p { color: #c5cbe0; line-height: 1.5; margin: 0 0 12px; }
      a.open { display: block; background: #22d3ee; color: #07090f; font-weight: 800; font-size: 1.1rem; padding: 16px; border-radius: 14px; text-decoration: none; margin: 18px 0 8px; }
      .install { margin-top: 22px; padding-top: 18px; border-top: 1px solid #1f2838; }
      .install strong { color: #f5f7fb; }
      .stores { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; margin-top: 12px; }
      a.store { flex: 1 1 150px; display: flex; flex-direction: column; align-items: center; background: #000; border: 1px solid #3b4260; color: #fff; padding: 9px 12px; border-radius: 12px; text-decoration: none; }
      a.store .small { font-size: 0.7rem; color: #c5cbe0; }
      a.store .big { font-size: 1.1rem; font-weight: 700; }
      .hint { font-size: 0.85rem; color: #8f98b8; margin-top: 18px; }
    </style>
  </head>
  <body>
    <main>
      <img class="logo" src="${CONNECT_PAGE_LOGO_PATH}" alt="Underc0de" width="64" height="64" />
      <div class="brand">UNDERC0DE</div>
      <div class="card">
        ${memberCard}
        <h1>${escapeHtml(member ? `Sumá a ${name} como amigo` : "Conectá en Underc0de")}</h1>
        <p>${
          member
            ? "Abrí su perfil en la app de Underc0de y mandale la solicitud de amistad."
            : "Abrí este link en la app de Underc0de para ver el perfil y agregarlo de amigo."
        }</p>
        <a class="open" id="open-app" href="${escapeHtml(deepLink)}">Abrir en la app</a>
        <div class="install">
          <p><strong>¿No tenés la app?</strong> Instalá Underc0de para agregarlo de amigo: es gratis y es la comunidad hispana de hacking y seguridad informática.</p>
          <div class="stores">${storeLinks}</div>
        </div>
      </div>
      <p class="hint">Después de instalarla, volvé a escanear el QR.</p>
    </main>
    <script>
      (function () {
        var ua = navigator.userAgent || "";
        var isAndroid = /android/i.test(ua);
        var isIos = /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && "ontouchend" in document);
        var open = document.getElementById("open-app");
        if (isAndroid) {
          open.setAttribute("href", ${jsonForScript(intentUrl)});
          var ios = document.getElementById("store-ios");
          if (ios) ios.style.display = "none";
        } else if (isIos) {
          var android = document.getElementById("store-android");
          if (android) android.style.display = "none";
          var appStore = ${jsonForScript(appStoreUrl)};
          // iOS no avisa si el esquema no tiene app: si seguimos acá, a la tienda.
          open.addEventListener("click", function () {
            if (!appStore) return;
            setTimeout(function () {
              if (!document.hidden) window.location.href = appStore;
            }, 1500);
          });
        }
      })();
    </script>
  </body>
</html>`;
};
