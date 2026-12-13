import http from "node:http";
import https from "node:https";
import { promises as dns } from "node:dns";
import { isIP } from "node:net";
import zlib from "node:zlib";
import type { LookupFunction } from "node:net";
import { isPublicIp } from "./ipPolicy.js";
import { bareHostname, effectivePort, normalizePreviewUrl } from "./urlPolicy.js";

/**
 * Descarga de HTML a prueba de SSRF para la vista previa de links:
 * - Solo URLs que pasan normalizePreviewUrl (http/https, puerto 80/443, sin credenciales).
 * - Se resuelve el DNS y se rechaza si CUALQUIERA de las IPs no es pública (ipPolicy).
 * - Se conecta a la IP ya validada (lookup fijo): un DNS que cambia entre la validación y
 *   la conexión (rebinding) no sirve. Además se vuelve a revisar la IP del socket.
 * - Redirecciones: como máximo 3, y cada salto pasa por todo lo anterior otra vez.
 * - 5 s en total, 1 MB como máximo (comprimido y descomprimido), solo text/html.
 * safeFetchImage usa exactamente lo mismo para el og:image (proxy de imágenes de la vista
 * previa): solo tipos de imagen, sin compresión, y si pasa del límite falla (no se corta).
 * Ante cualquier problema devuelve null: el que llama no distingue por qué (sin oráculo
 * para mapear la red interna).
 */
export type ResolvedAddress = { address: string; family: number };
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export type SafeFetchOptions = {
  resolve?: Resolver;
  isAllowedIp?: (ip: string) => boolean;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
};

export const USER_AGENT = "Underc0deBot/1.0 (+https://underc0de.org)";
export const DEFAULT_TIMEOUT_MS = 5000;
export const DEFAULT_MAX_BYTES = 1024 * 1024;
export const DEFAULT_MAX_REDIRECTS = 3;

export class SafeFetchError extends Error {
  constructor(public readonly reason: string) {
    super(`safe-fetch: ${reason}`);
    this.name = "SafeFetchError";
  }
}

const defaultResolver: Resolver = async (hostname) => {
  const rows = await dns.lookup(hostname, { all: true, verbatim: true });
  return rows.map((r) => ({ address: r.address, family: r.family }));
};

/** Resuelve el host de la URL y devuelve la IP a usar, o lanza si alguna no es pública. */
export const resolveSafeAddress = async (
  url: URL,
  resolve: Resolver,
  isAllowedIp: (ip: string) => boolean,
): Promise<ResolvedAddress> => {
  const host = bareHostname(url);
  const literal = isIP(host);
  const addresses = literal ? [{ address: host, family: literal }] : await resolve(host);
  if (!addresses.length) throw new SafeFetchError("no-address");
  for (const a of addresses) {
    if (!isAllowedIp(a.address)) throw new SafeFetchError("blocked-ip");
  }
  return addresses[0];
};

/** lookup que siempre devuelve la IP validada (soporta la forma `all: true` de Node 18+). */
export const pinnedLookup = (addr: ResolvedAddress): LookupFunction =>
  ((_hostname: string, options: unknown, callback?: unknown) => {
    const cb = (typeof options === "function" ? options : callback) as (...args: unknown[]) => void;
    const opts = (typeof options === "object" && options ? options : {}) as { all?: boolean };
    if (opts.all) cb(null, [{ address: addr.address, family: addr.family }]);
    else cb(null, addr.address, addr.family);
  }) as unknown as LookupFunction;

type HopResult =
  | { kind: "redirect"; location: string }
  | { kind: "body"; body: Buffer; contentType: string };

/** Qué se pide y qué se acepta en cada tipo de descarga. */
type FetchProfile = {
  accept: string;
  acceptEncoding: string;
  isAllowedContentType: (contentType: string) => boolean;
  /** html: se corta en maxBytes (alcanza con el <head>). image: pasarse es un error. */
  overflow: "truncate" | "fail";
  /** Solo html acepta gzip/deflate/br; image pide y exige identity. */
  decompress: boolean;
};

const HTML_PROFILE: FetchProfile = {
  accept: "text/html,application/xhtml+xml;q=0.9",
  acceptEncoding: "gzip, deflate, br",
  isAllowedContentType: (ct) => /^\s*text\/html\s*(;|$)/i.test(ct),
  overflow: "truncate",
  decompress: true,
};

/**
 * Tipos de imagen aceptables en el header. Igual se decide por los magic bytes (el que
 * llama usa sniffImage): el header solo descarta de entrada lo que seguro no sirve
 * (HTML, SVG, etc.). octet-stream se tolera porque muchos CDNs lo mandan así.
 */
export const isAllowedImageContentType = (ct: string): boolean =>
  /^\s*(image\/(jpeg|jpg|pjpeg|png|gif|webp)|application\/octet-stream|binary\/octet-stream)\s*(;|$)/i.test(ct);

const IMAGE_PROFILE: FetchProfile = {
  accept: "image/webp,image/png,image/jpeg,image/gif;q=0.9",
  acceptEncoding: "identity",
  isAllowedContentType: isAllowedImageContentType,
  overflow: "fail",
  decompress: false,
};

export const DEFAULT_MAX_IMAGE_BYTES = 2 * 1024 * 1024;

const charsetOf = (contentType: string): string | null => {
  const m = /charset\s*=\s*"?([A-Za-z0-9._:-]{1,40})"?/i.exec(contentType);
  return m ? m[1].toLowerCase() : null;
};

export const decodeBody = (body: Buffer, charset: string | null): string => {
  try {
    return new TextDecoder(charset ?? "utf-8", { fatal: false }).decode(body);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(body);
  }
};

const requestHop = (
  url: URL,
  addr: ResolvedAddress,
  isAllowedIp: (ip: string) => boolean,
  maxBytes: number,
  profile: FetchProfile,
  track: (destroy: () => void) => void,
): Promise<HopResult> =>
  new Promise<HopResult>((resolvePromise, reject) => {
    const host = bareHostname(url);
    const isHttps = url.protocol === "https:";
    const options: https.RequestOptions = {
      protocol: url.protocol,
      hostname: host,
      port: effectivePort(url),
      path: `${url.pathname}${url.search}`,
      method: "GET",
      agent: false,
      lookup: pinnedLookup(addr),
      headers: {
        "User-Agent": USER_AGENT,
        Accept: profile.accept,
        "Accept-Encoding": profile.acceptEncoding,
        "Accept-Language": "es,en;q=0.8",
      },
      ...(isHttps && !isIP(host) ? { servername: host } : {}),
    };
    let settled = false;
    const fail = (reason: string) => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(new SafeFetchError(reason));
    };
    const req = (isHttps ? https : http).request(options, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && status !== 304) {
        const location = res.headers.location;
        res.resume();
        if (!location || typeof location !== "string") return fail("redirect-without-location");
        settled = true;
        req.destroy();
        return resolvePromise({ kind: "redirect", location });
      }
      if (status < 200 || status >= 300) {
        res.resume();
        return fail(`status-${status}`);
      }
      const contentType = String(res.headers["content-type"] ?? "");
      if (!profile.isAllowedContentType(contentType)) {
        res.resume();
        return fail(profile.overflow === "truncate" ? "not-html" : "bad-content-type");
      }
      const truncate = profile.overflow === "truncate";
      const declared = Number(res.headers["content-length"]);
      if (!truncate && Number.isFinite(declared) && declared > maxBytes) {
        res.resume();
        return fail("too-large");
      }
      const encoding = String(res.headers["content-encoding"] ?? "identity").trim().toLowerCase();
      let stream: NodeJS.ReadableStream = res;
      if (encoding === "identity" || encoding === "") stream = res;
      else if (!profile.decompress) {
        res.resume();
        return fail("unsupported-encoding");
      } else if (encoding === "gzip" || encoding === "x-gzip") stream = res.pipe(zlib.createGunzip());
      else if (encoding === "deflate") stream = res.pipe(zlib.createInflate());
      else if (encoding === "br") stream = res.pipe(zlib.createBrotliDecompress());
      else {
        res.resume();
        return fail("unsupported-encoding");
      }

      let rawBytes = 0;
      res.on("data", (chunk: Buffer) => {
        rawBytes += chunk.length;
        // Comprimido también cuenta: no se baja más de maxBytes de la red.
        if (rawBytes > maxBytes) {
          if (truncate) finish();
          else fail("too-large");
        }
      });
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () => {
        if (settled) return;
        settled = true;
        req.destroy();
        resolvePromise({ kind: "body", body: Buffer.concat(chunks, size), contentType });
      };
      stream.on("data", (chunk: Buffer) => {
        if (settled) return;
        const room = maxBytes - size;
        if (truncate ? chunk.length >= room : chunk.length > room) {
          if (!truncate) return fail("too-large");
          chunks.push(chunk.subarray(0, room));
          size += room;
          // Se corta el stream: con el principio del HTML alcanza para el <head>.
          return finish();
        }
        chunks.push(chunk);
        size += chunk.length;
      });
      stream.on("end", finish);
      // Una imagen a medias no sirve: solo el HTML se acepta incompleto.
      stream.on("error", () => (truncate && size > 0 ? finish() : fail("decode-error")));
      res.on("error", () => (truncate && size > 0 ? finish() : fail("response-error")));
    });
    req.on("socket", (socket) => {
      // Defensa extra: la IP real del socket también tiene que ser pública.
      socket.once("connect", () => {
        const remote = socket.remoteAddress;
        if (!remote || !isAllowedIp(remote)) fail("blocked-remote");
      });
    });
    req.on("error", () => fail("request-error"));
    track(() => fail("timeout"));
    req.end();
  });

/**
 * Descarga genérica: sigue hasta maxRedirects redirecciones validadas y devuelve los bytes,
 * el Content-Type recibido y la URL final. Lanza SafeFetchError ante cualquier problema.
 */
const safeFetchBytes = async (
  rawUrl: string,
  profile: FetchProfile,
  opts: SafeFetchOptions,
  defaultMaxBytes: number,
): Promise<{ body: Buffer; contentType: string; finalUrl: string }> => {
  const resolve = opts.resolve ?? defaultResolver;
  const isAllowedIp = opts.isAllowedIp ?? isPublicIp;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? defaultMaxBytes;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;

  let abortCurrent: (() => void) | null = null;
  let timedOut = false;
  let rejectDeadline: (e: Error) => void = () => undefined;
  // Todo (DNS incluido) compite contra el mismo plazo total.
  const deadline = new Promise<never>((_, reject) => {
    rejectDeadline = reject;
  });
  deadline.catch(() => undefined);
  const timer = setTimeout(() => {
    timedOut = true;
    abortCurrent?.();
    rejectDeadline(new SafeFetchError("timeout"));
  }, timeoutMs);
  try {
    let current = normalizePreviewUrl(rawUrl);
    if (!current) throw new SafeFetchError("invalid-url");
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      if (timedOut) throw new SafeFetchError("timeout");
      const addr = await Promise.race([resolveSafeAddress(current, resolve, isAllowedIp), deadline]);
      if (timedOut) throw new SafeFetchError("timeout");
      const result = await Promise.race([
        requestHop(current, addr, isAllowedIp, maxBytes, profile, (abort) => {
          abortCurrent = abort;
        }),
        deadline,
      ]);
      abortCurrent = null;
      if (result.kind === "body") {
        return { body: result.body, contentType: result.contentType, finalUrl: current.href };
      }
      let next: URL | null = null;
      try {
        next = normalizePreviewUrl(new URL(result.location, current).href);
      } catch {
        next = null;
      }
      if (!next) throw new SafeFetchError("bad-redirect");
      current = next;
    }
    throw new SafeFetchError("too-many-redirects");
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Baja el HTML de la URL siguiendo hasta maxRedirects redirecciones validadas.
 * Devuelve { html, finalUrl } o lanza SafeFetchError.
 */
export const safeFetchHtml = async (
  rawUrl: string,
  opts: SafeFetchOptions = {},
): Promise<{ html: string; finalUrl: string }> => {
  const { body, contentType, finalUrl } = await safeFetchBytes(rawUrl, HTML_PROFILE, opts, DEFAULT_MAX_BYTES);
  return { html: decodeBody(body, charsetOf(contentType)), finalUrl };
};

/**
 * Baja una imagen (el og:image de una vista previa) con las mismas protecciones; 2 MB por
 * defecto y, si pasa del límite, falla. Devuelve los bytes SIN validar: el que llama tiene
 * que mirarlos con sniffImage (el Content-Type del sitio no es confiable).
 */
export const safeFetchImage = (
  rawUrl: string,
  opts: SafeFetchOptions = {},
): Promise<{ body: Buffer; contentType: string; finalUrl: string }> =>
  safeFetchBytes(rawUrl, IMAGE_PROFILE, opts, DEFAULT_MAX_IMAGE_BYTES);
