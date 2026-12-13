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
  | { kind: "html"; body: Buffer; charset: string | null };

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
        Accept: "text/html,application/xhtml+xml;q=0.9",
        "Accept-Encoding": "gzip, deflate, br",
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
      if (!/^\s*text\/html\s*(;|$)/i.test(contentType)) {
        res.resume();
        return fail("not-html");
      }
      const encoding = String(res.headers["content-encoding"] ?? "identity").trim().toLowerCase();
      let stream: NodeJS.ReadableStream = res;
      if (encoding === "gzip" || encoding === "x-gzip") stream = res.pipe(zlib.createGunzip());
      else if (encoding === "deflate") stream = res.pipe(zlib.createInflate());
      else if (encoding === "br") stream = res.pipe(zlib.createBrotliDecompress());
      else if (encoding !== "identity" && encoding !== "") {
        res.resume();
        return fail("unsupported-encoding");
      }

      let rawBytes = 0;
      res.on("data", (chunk: Buffer) => {
        rawBytes += chunk.length;
        // Comprimido también cuenta: no se baja más de maxBytes de la red.
        if (rawBytes > maxBytes) finish();
      });
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () => {
        if (settled) return;
        settled = true;
        req.destroy();
        resolvePromise({ kind: "html", body: Buffer.concat(chunks, size), charset: charsetOf(contentType) });
      };
      stream.on("data", (chunk: Buffer) => {
        if (settled) return;
        const room = maxBytes - size;
        if (chunk.length >= room) {
          chunks.push(chunk.subarray(0, room));
          size += room;
          // Se corta el stream: con el principio del HTML alcanza para el <head>.
          return finish();
        }
        chunks.push(chunk);
        size += chunk.length;
      });
      stream.on("end", finish);
      stream.on("error", () => (size > 0 ? finish() : fail("decode-error")));
      res.on("error", () => (size > 0 ? finish() : fail("response-error")));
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
 * Baja el HTML de la URL siguiendo hasta maxRedirects redirecciones validadas.
 * Devuelve { html, finalUrl } o lanza SafeFetchError.
 */
export const safeFetchHtml = async (
  rawUrl: string,
  opts: SafeFetchOptions = {},
): Promise<{ html: string; finalUrl: string }> => {
  const resolve = opts.resolve ?? defaultResolver;
  const isAllowedIp = opts.isAllowedIp ?? isPublicIp;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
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
        requestHop(current, addr, isAllowedIp, maxBytes, (abort) => {
          abortCurrent = abort;
        }),
        deadline,
      ]);
      abortCurrent = null;
      if (result.kind === "html") {
        return { html: decodeBody(result.body, result.charset), finalUrl: current.href };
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
