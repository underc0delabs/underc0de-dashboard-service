import { sniffImage, type ImageKind } from "../images/imageSniff.js";
import { DEFAULT_MAX_IMAGE_BYTES, safeFetchImage, type SafeFetchOptions } from "./safeFetch.js";

/**
 * Proxy del og:image de las vistas previas de links.
 *
 * Si el teléfono de cada lector cargara la imagen del sitio linkeado, el dueño de ese
 * sitio vería la IP de todos los que miran la publicación (un "IP grabber" clásico).
 * Por eso la API baja la imagen UNA vez (fetch a prueba de SSRF), valida los bytes
 * (solo jpeg/png/gif/webp por magic bytes, nunca SVG), la guarda en FeedPreviewImages
 * y la sirve ella misma en GET /api/v1/feed/link-previews/:id/image.
 *
 * - Solo se sirve la imagen de una fila existente de FeedLinkPreviews: no es un proxy
 *   abierto (la URL nunca viene del pedido).
 * - Bien guardada: se refresca a los 7 días. Fallida: se recuerda 1 día (un sitio caído
 *   o malicioso no nos hace ir a buscarla en cada pedido).
 * - Si la vista previa cambia de og:image (se refrescó), se vuelve a bajar.
 */
export const PREVIEW_IMAGE_OK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const PREVIEW_IMAGE_FAIL_TTL_MS = 24 * 60 * 60 * 1000;
export const PREVIEW_IMAGE_MAX_BYTES = DEFAULT_MAX_IMAGE_BYTES;

export const IMAGE_CONTENT_TYPES: Record<ImageKind, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

export const DEFAULT_PUBLIC_BASE_URL = "https://api.underc0de.net";

/** Origen público de la API (sin /api/v1): PUBLIC_WEB_BASE_URL, como las páginas públicas. */
export const publicApiOrigin = (env: Record<string, string | undefined> = process.env): string => {
  const raw = (env.PUBLIC_WEB_BASE_URL ?? "").trim().replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  return /^https?:\/\/[^\s/]+/.test(raw) ? raw : DEFAULT_PUBLIC_BASE_URL;
};

/** URL absoluta del proxy para una vista previa. */
export const previewImageProxyUrl = (previewId: number, origin: string = publicApiOrigin()): string =>
  `${origin}/api/v1/feed/link-previews/${previewId}/image`;

export type CachedPreviewImage = {
  previewId: number;
  ok: boolean;
  contentType: string | null;
  bytes: Buffer | null;
  sourceUrl: string | null;
  fetchedAt: Date;
};

export type PreviewImageSource = { previewId: number; imageUrl: string | null; ok: boolean };

export interface PreviewImageStore {
  /** La vista previa (para saber qué og:image tiene) o null si no existe. */
  findPreview(previewId: number): Promise<PreviewImageSource | null>;
  findCached(previewId: number): Promise<CachedPreviewImage | null>;
  /** Inserta o actualiza por previewId (sin ON CONFLICT). */
  saveCached(entry: CachedPreviewImage): Promise<void>;
}

export type ServedImage = { contentType: string; bytes: Buffer };

export const isCacheFresh = (cached: CachedPreviewImage, sourceUrl: string, now: Date): boolean => {
  if (cached.sourceUrl !== sourceUrl) return false;
  const age = now.getTime() - cached.fetchedAt.getTime();
  return age >= 0 && age < (cached.ok ? PREVIEW_IMAGE_OK_TTL_MS : PREVIEW_IMAGE_FAIL_TTL_MS);
};

/** Valida los bytes bajados: tipo por magic bytes y medidas razonables. */
export const validateImageBytes = (bytes: Buffer): ServedImage | null => {
  if (!bytes.length || bytes.length > PREVIEW_IMAGE_MAX_BYTES) return null;
  const sniffed = sniffImage(bytes);
  if (!sniffed) return null;
  return { contentType: IMAGE_CONTENT_TYPES[sniffed.kind], bytes };
};

export const parsePreviewId = (raw: unknown): number | null => {
  if (typeof raw !== "string" || !/^[1-9][0-9]{0,9}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n <= 2147483647 ? n : null;
};

export const PreviewImageService = (
  store: PreviewImageStore,
  deps: {
    fetchImage?: typeof safeFetchImage;
    fetchOptions?: SafeFetchOptions;
    now?: () => Date;
    logger?: Pick<Console, "warn">;
  } = {},
) => {
  const fetchImage = deps.fetchImage ?? safeFetchImage;
  const now = deps.now ?? (() => new Date());
  const logger = deps.logger ?? console;
  const inflight = new Map<number, Promise<ServedImage | null>>();

  const toServed = (c: CachedPreviewImage | null): ServedImage | null =>
    c && c.ok && c.bytes && c.contentType ? { contentType: c.contentType, bytes: c.bytes } : null;

  const load = async (previewId: number): Promise<ServedImage | null> => {
    const preview = await store.findPreview(previewId);
    if (!preview || !preview.ok || !preview.imageUrl) return null;
    const cached = await store.findCached(previewId);
    if (cached && isCacheFresh(cached, preview.imageUrl, now())) return toServed(cached);

    let served: ServedImage | null = null;
    try {
      const { body } = await fetchImage(preview.imageUrl, { maxBytes: PREVIEW_IMAGE_MAX_BYTES, ...deps.fetchOptions });
      served = validateImageBytes(body);
    } catch {
      served = null;
    }
    const entry: CachedPreviewImage = {
      previewId,
      ok: served !== null,
      contentType: served?.contentType ?? null,
      bytes: served?.bytes ?? null,
      sourceUrl: preview.imageUrl,
      fetchedAt: now(),
    };
    try {
      await store.saveCached(entry);
    } catch (error) {
      logger.warn("[feed-preview-image] no se pudo guardar la caché:", error instanceof Error ? error.name : "error");
    }
    return served;
  };

  return {
    /** La imagen lista para servir, o null (no existe, no tiene imagen o falló). */
    async get(previewId: number): Promise<ServedImage | null> {
      let pending = inflight.get(previewId);
      if (!pending) {
        pending = load(previewId).finally(() => inflight.delete(previewId));
        inflight.set(previewId, pending);
      }
      return pending;
    },
  };
};

export type IPreviewImageService = ReturnType<typeof PreviewImageService>;
