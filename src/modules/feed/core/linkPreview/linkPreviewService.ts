import { extractPreviewMeta, type PreviewMeta } from "./htmlMeta.js";
import { safeFetchHtml, type SafeFetchOptions } from "./safeFetch.js";
import { previewImageProxyUrl } from "./previewImage.js";
import { normalizePreviewUrl, urlHash } from "./urlPolicy.js";

export type LinkPreview = {
  url: string;
  title: string | null;
  description: string | null;
  imageUrl: string | null;
  siteName: string | null;
};

export type StoredPreview = LinkPreview & { id: number; ok: boolean; fetchedAt: Date };

export interface LinkPreviewStore {
  findByHash(hash: string): Promise<StoredPreview | null>;
  /** Inserta o actualiza por urlHash (sin ON CONFLICT: insert y, si choca el único, update). */
  save(input: { url: string; hash: string; meta: PreviewMeta; ok: boolean; fetchedAt: Date }): Promise<StoredPreview>;
}

export const PREVIEW_CACHE_MS = 24 * 60 * 60 * 1000;

/**
 * Lo que ve la app. imageUrl NUNCA es la del sitio linkeado: es la de nuestro proxy
 * (previewImage.ts), así el dueño del sitio no ve la IP de cada lector.
 */
export const toPublicPreview = (p: StoredPreview | null): LinkPreview | null =>
  p && p.ok
    ? {
        url: p.url,
        title: p.title,
        description: p.description,
        imageUrl: p.imageUrl ? previewImageProxyUrl(p.id) : null,
        siteName: p.siteName,
      }
    : null;

/**
 * Vista previa con caché de 24 h (también se cachean los fallos, para no golpear un sitio
 * caído ni dejar que alguien use el servidor para escanear). Pedidos simultáneos por la
 * misma URL comparten una sola descarga.
 */
export const LinkPreviewService = (
  store: LinkPreviewStore,
  deps: { fetchHtml?: typeof safeFetchHtml; fetchOptions?: SafeFetchOptions; now?: () => Date } = {},
) => {
  const fetchHtml = deps.fetchHtml ?? safeFetchHtml;
  const now = deps.now ?? (() => new Date());
  const inflight = new Map<string, Promise<StoredPreview | null>>();

  const load = async (url: URL, hash: string): Promise<StoredPreview | null> => {
    const cached = await store.findByHash(hash);
    if (cached && now().getTime() - cached.fetchedAt.getTime() < PREVIEW_CACHE_MS) return cached;
    let meta: PreviewMeta = { title: null, description: null, imageUrl: null, siteName: null };
    let ok = false;
    try {
      const { html, finalUrl } = await fetchHtml(url.href, deps.fetchOptions);
      meta = extractPreviewMeta(html, finalUrl);
      ok = Boolean(meta.title || meta.description);
    } catch {
      ok = false;
    }
    return store.save({ url: url.href, hash, meta, ok, fetchedAt: now() });
  };

  return {
    /** La vista previa guardada (ok o no) o null si la URL no es aceptable. */
    async getStored(rawUrl: unknown): Promise<StoredPreview | null> {
      const url = normalizePreviewUrl(rawUrl);
      if (!url) return null;
      const hash = urlHash(url);
      let pending = inflight.get(hash);
      if (!pending) {
        pending = load(url, hash).finally(() => inflight.delete(hash));
        inflight.set(hash, pending);
      }
      return pending;
    },
  };
};

export type ILinkPreviewService = ReturnType<typeof LinkPreviewService>;
