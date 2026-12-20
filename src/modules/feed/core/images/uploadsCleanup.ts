/**
 * Limpieza de imágenes del feed que ya no usa nadie (job feedUploadsCleanup, cada hora).
 *
 * Candidatas (ver isCleanupCandidate; el SQL de FeedUploadsCleanupStore hace lo mismo):
 * - subida con POST /feed/images y nunca usada: postId y commentId null y más de 24 h;
 * - de una publicación borrada (por el autor o por un admin): status deleted;
 * - de un comentario borrado, o de un comentario de una publicación borrada;
 * - sacada de una publicación al editarla: ya viene marcada (discardedAt) desde el edit.
 *
 * Dos pasos por corrida, en lotes chicos:
 * 1. markDiscardable: marca discardedAt (y suelta postId/commentId) de forma atómica. Una
 *    fila marcada ya no se puede asociar a una publicación ni a un comentario, así que
 *    no hay carrera entre "la borro de Imgur" y "alguien la publica justo ahora".
 * 2. Por cada marcada: imgurClient.remove(deleteHash) y, solo si Imgur dijo que sí (o ya
 *    no tenía deleteHash), se borra la fila. Si Imgur falla queda para la próxima corrida
 *    (se actualiza discardedAt para que vaya al final de la cola y no tape a las demás).
 */
export const ORPHAN_UPLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const CLEANUP_BATCH_SIZE = 50;

export type CleanupCandidateInput = {
  postId: number | null;
  createdAt: Date;
  discardedAt: Date | null;
  /** status de la publicación de postId (null si no hay publicación). */
  postStatus: string | null;
  commentId?: number | null;
  /** status del comentario de commentId y de su publicación (null si no hay comentario). */
  commentStatus?: string | null;
  commentPostStatus?: string | null;
};

/** ¿Hay que marcar esta fila para borrarla? (las ya marcadas no se vuelven a marcar). */
export const isCleanupCandidate = (u: CleanupCandidateInput, now: Date): boolean => {
  if (u.discardedAt) return false;
  const commentId = u.commentId ?? null;
  if (commentId !== null) return u.commentStatus === "deleted" || u.commentPostStatus === "deleted";
  if (u.postId === null) return now.getTime() - u.createdAt.getTime() > ORPHAN_UPLOAD_MAX_AGE_MS;
  return u.postStatus === "deleted";
};

export const orphanCutoff = (now: Date): Date => new Date(now.getTime() - ORPHAN_UPLOAD_MAX_AGE_MS);

export type DiscardedUpload = { id: number; imgurDeleteHash: string | null };

export interface UploadsCleanupStore {
  /** Marca hasta `limit` candidatas (isCleanupCandidate) y devuelve cuántas marcó. */
  markDiscardable(cutoff: Date, now: Date, limit: number): Promise<number>;
  /** Hasta `limit` filas marcadas, las más viejas primero. */
  listDiscarded(limit: number): Promise<DiscardedUpload[]>;
  deleteUpload(id: number): Promise<void>;
  /** Imgur falló: se reintenta en otra corrida (va al final de la cola). */
  postpone(id: number, now: Date): Promise<void>;
}

export type CleanupResult = { marked: number; processed: number; removed: number; failed: number };

export const runUploadsCleanup = async (deps: {
  store: UploadsCleanupStore;
  imgur: { remove(deleteHash: string): Promise<boolean> };
  now?: () => Date;
  batchSize?: number;
  logger?: Pick<Console, "warn">;
}): Promise<CleanupResult> => {
  const now = deps.now ?? (() => new Date());
  const batch = deps.batchSize ?? CLEANUP_BATCH_SIZE;
  const logger = deps.logger ?? console;
  const at = now();
  const marked = await deps.store.markDiscardable(orphanCutoff(at), at, batch);
  const rows = await deps.store.listDiscarded(batch);
  let removed = 0;
  let failed = 0;
  for (const row of rows) {
    let ok = false;
    try {
      ok = row.imgurDeleteHash ? await deps.imgur.remove(row.imgurDeleteHash) : true;
    } catch {
      ok = false;
    }
    if (ok) {
      await deps.store.deleteUpload(row.id);
      removed += 1;
    } else {
      failed += 1;
      await deps.store.postpone(row.id, now()).catch(() => logger.warn("[feed-cleanup] no se pudo posponer una fila"));
    }
  }
  return { marked, processed: rows.length, removed, failed };
};
