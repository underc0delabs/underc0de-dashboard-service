import axios from "axios";

/**
 * Subida y borrado en Imgur con "Authorization: Client-ID <id>". Los ids vienen de
 * IMGUR_CLIENT_IDS (separados por coma) y se rotan: se arranca por uno distinto en cada
 * subida y, si Imgur responde 429/403/5xx o no responde, se prueba el siguiente.
 * Nunca se loguean los ids ni los deletehash (los errores salen solo con el status).
 */
export type ImgurHttpResponse = { status: number; data: unknown };
export type ImgurHttp = {
  post(url: string, body: string, headers: Record<string, string>): Promise<ImgurHttpResponse>;
  delete(url: string, headers: Record<string, string>): Promise<ImgurHttpResponse>;
};

export type ImgurUploadResult = { url: string; deleteHash: string; width: number | null; height: number | null };

export const IMGUR_UPLOAD_URL = "https://api.imgur.com/3/image";
const IMGUR_LINK_RE = /^https:\/\/i\.imgur\.com\/[A-Za-z0-9]{5,20}\.(?:jpe?g|png|gif|webp)$/;
const DELETE_HASH_RE = /^[A-Za-z0-9]{5,64}$/;

export class ImgurError extends Error {
  constructor(public readonly kind: "not-configured" | "failed") {
    super(kind === "not-configured" ? "Imgur no configurado" : "Imgur no aceptó la imagen");
    this.name = "ImgurError";
  }
}

export const parseClientIds = (raw: string | undefined): string[] =>
  (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z0-9]{6,64}$/.test(s));

/** 429, 403 y 5xx (o sin respuesta) justifican probar con otro client id. */
export const isRotatableStatus = (status: number): boolean => status === 0 || status === 429 || status === 403 || status >= 500;

const axiosHttp: ImgurHttp = {
  async post(url, body, headers) {
    try {
      const res = await axios.post(url, body, {
        headers,
        timeout: 30_000,
        maxBodyLength: 20 * 1024 * 1024,
        maxContentLength: 1024 * 1024,
        validateStatus: () => true,
        maxRedirects: 0,
      });
      return { status: res.status, data: res.data };
    } catch {
      return { status: 0, data: null };
    }
  },
  async delete(url, headers) {
    try {
      const res = await axios.delete(url, { headers, timeout: 15_000, validateStatus: () => true, maxRedirects: 0 });
      return { status: res.status, data: res.data };
    } catch {
      return { status: 0, data: null };
    }
  },
};

export const ImgurClient = (opts: { clientIds?: () => string[]; http?: ImgurHttp; logger?: Pick<Console, "warn"> } = {}) => {
  const getIds = opts.clientIds ?? (() => parseClientIds(process.env.IMGUR_CLIENT_IDS));
  const http = opts.http ?? axiosHttp;
  const logger = opts.logger ?? console;
  let cursor = 0;

  const orderedIds = (): string[] => {
    const ids = getIds();
    if (!ids.length) return [];
    const start = cursor % ids.length;
    cursor = (cursor + 1) % 1_000_000;
    return [...ids.slice(start), ...ids.slice(0, start)];
  };

  return {
    isConfigured: () => getIds().length > 0,

    async upload(image: Buffer): Promise<ImgurUploadResult> {
      const ids = orderedIds();
      if (!ids.length) throw new ImgurError("not-configured");
      const body = new URLSearchParams({ image: image.toString("base64"), type: "base64" }).toString();
      for (let i = 0; i < ids.length; i += 1) {
        const res = await http.post(IMGUR_UPLOAD_URL, body, {
          Authorization: `Client-ID ${ids[i]}`,
          "Content-Type": "application/x-www-form-urlencoded",
        });
        if (res.status >= 200 && res.status < 300) {
          const data = (res.data as { data?: Record<string, unknown> } | null)?.data ?? {};
          const link = typeof data.link === "string" ? data.link.replace(/^http:/, "https:") : "";
          const deleteHash = typeof data.deletehash === "string" ? data.deletehash : "";
          if (!IMGUR_LINK_RE.test(link) || !DELETE_HASH_RE.test(deleteHash)) {
            logger.warn("[feed-imgur] respuesta inesperada de Imgur");
            throw new ImgurError("failed");
          }
          const width = Number(data.width);
          const height = Number(data.height);
          return {
            url: link,
            deleteHash,
            width: Number.isInteger(width) && width > 0 ? width : null,
            height: Number.isInteger(height) && height > 0 ? height : null,
          };
        }
        logger.warn(`[feed-imgur] subida rechazada (status ${res.status}, intento ${i + 1}/${ids.length})`);
        if (!isRotatableStatus(res.status)) break;
      }
      throw new ImgurError("failed");
    },

    /** Borra con el deletehash. false si falló (se loguea sin datos sensibles). */
    async remove(deleteHash: string): Promise<boolean> {
      if (!DELETE_HASH_RE.test(deleteHash)) return false;
      const ids = orderedIds();
      for (let i = 0; i < ids.length; i += 1) {
        const res = await http.delete(`${IMGUR_UPLOAD_URL}/${deleteHash}`, { Authorization: `Client-ID ${ids[i]}` });
        if (res.status >= 200 && res.status < 300) return true;
        if (res.status === 404) return true;
        if (!isRotatableStatus(res.status)) break;
      }
      logger.warn("[feed-imgur] no se pudo borrar una imagen de Imgur");
      return false;
    },
  };
};

export type IImgurClient = ReturnType<typeof ImgurClient>;
