import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";

/**
 * Cliente HTTP mínimo para Intelligence (Node 16): sin seguir redirecciones, con timeouts,
 * límite de tamaño de respuesta y, opcionalmente, solo IPv4 (por IPv6 Cloudflare reemplaza la IP
 * de origen y el puente la rechaza). Solo https salvo que `permitirHttp` sea true.
 */
export type HttpResultado = {
  /** 0 = no hubo respuesta (red, DNS, TLS, timeout). */
  status: number;
  headers: Record<string, string>;
  body: string;
  /** true si se cortó por superar maxBytes. */
  cortado: boolean;
  error: string | null;
  ms: number;
};

export type HttpOpciones = {
  method?: "GET" | "POST" | "HEAD";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  ipv4?: boolean;
  permitirHttp?: boolean;
  /** Descomprime gzip/deflate/br (el inspector lo pide como un navegador). */
  descomprimir?: boolean;
};

export type HttpCliente = (url: string, opciones?: HttpOpciones) => Promise<HttpResultado>;

export const httpPedir: HttpCliente = (url, o = {}) =>
  new Promise((resolve) => {
    const inicio = Date.now();
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      resolve({ status: 0, headers: {}, body: "", cortado: false, error: "URL inválida", ms: 0 });
      return;
    }
    const esHttps = u.protocol === "https:";
    if (!esHttps && !(o.permitirHttp && u.protocol === "http:")) {
      resolve({ status: 0, headers: {}, body: "", cortado: false, error: "Protocolo no permitido", ms: 0 });
      return;
    }
    const maxBytes = o.maxBytes ?? 8 * 1024 * 1024;
    const lib = esHttps ? https : http;
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    if (o.body !== undefined) headers["Content-Length"] = String(Buffer.byteLength(o.body));
    if (o.descomprimir) headers["Accept-Encoding"] = "gzip, deflate, br";

    let terminado = false;
    let timer: NodeJS.Timeout | undefined;
    const fin = (r: Omit<HttpResultado, "ms">) => {
      if (terminado) return;
      terminado = true;
      if (timer) clearTimeout(timer);
      resolve({ ...r, ms: Date.now() - inicio });
    };
    const timeoutMs = o.timeoutMs ?? 20_000;

    const req = lib.request(
      u,
      {
        method: o.method ?? "GET",
        headers,
        family: o.ipv4 ? 4 : undefined,
        timeout: timeoutMs,
      },
      (res) => {
        const resHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (v !== undefined) resHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v);
        }
        let stream: NodeJS.ReadableStream = res;
        const enc = (resHeaders["content-encoding"] ?? "").toLowerCase();
        if (o.descomprimir && (enc === "gzip" || enc === "deflate" || enc === "br")) {
          const dec = enc === "br" ? zlib.createBrotliDecompress() : enc === "gzip" ? zlib.createGunzip() : zlib.createInflate();
          dec.on("error", () => fin({ status: res.statusCode ?? 0, headers: resHeaders, body: "", cortado: false, error: "Respuesta comprimida inválida" }));
          stream = res.pipe(dec);
        }
        const partes: Buffer[] = [];
        let total = 0;
        let cortado = false;
        stream.on("data", (chunk: Buffer) => {
          if (cortado) return;
          total += chunk.length;
          if (total > maxBytes) {
            cortado = true;
            const resto = chunk.length - (total - maxBytes);
            if (resto > 0) partes.push(chunk.subarray(0, resto));
            fin({ status: res.statusCode ?? 0, headers: resHeaders, body: Buffer.concat(partes).toString("utf8"), cortado: true, error: null });
            res.destroy();
            return;
          }
          partes.push(chunk);
        });
        stream.on("end", () =>
          fin({ status: res.statusCode ?? 0, headers: resHeaders, body: Buffer.concat(partes).toString("utf8"), cortado, error: null }),
        );
        stream.on("error", (e: Error) =>
          fin({ status: res.statusCode ?? 0, headers: resHeaders, body: Buffer.concat(partes).toString("utf8"), cortado, error: e.message }),
        );
      },
    );
    // Inactividad del socket y, además, tope total del pedido (como CURLOPT_TIMEOUT).
    req.on("timeout", () => req.destroy(new Error("timeout")));
    timer = setTimeout(() => req.destroy(new Error("timeout")), timeoutMs);
    req.on("error", (e) => fin({ status: 0, headers: {}, body: "", cortado: false, error: e.message }));
    if (o.body !== undefined) req.write(o.body);
    req.end();
  });

/** Cliente inyectable (los tests lo reemplazan para no salir a la red). */
let cliente: HttpCliente = httpPedir;
export const http_ = {
  pedir: (url: string, o?: HttpOpciones) => cliente(url, o),
  /** Solo tests. */
  usar(c: HttpCliente | null) {
    cliente = c ?? httpPedir;
  },
};
