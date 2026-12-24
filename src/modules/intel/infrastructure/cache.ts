import { dbExec, dbOne } from "./db.js";

/**
 * Caché en la base (tabla intel_cache) de las respuestas del puente y de Google, y de los
 * access tokens de Google. Si la base falla se sigue sin caché (igual que el PHP).
 */
export type CacheFila = { respuesta: string; creado_en: Date };

export const cacheLeer = async (clave: string): Promise<CacheFila | null> => {
  try {
    return await dbOne<CacheFila>(`SELECT respuesta, creado_en FROM intel_cache WHERE clave = :clave AND expira_en > now()`, { clave });
  } catch (e) {
    console.error("[intel] caché no disponible:", e instanceof Error ? e.message : e);
    return null;
  }
};

/** REPLACE INTO de MySQL → DELETE + INSERT (Postgres 9.2 no tiene ON CONFLICT). */
export const cacheGuardar = async (clave: string, endpoint: string, respuesta: string, minutos: number): Promise<void> => {
  try {
    await dbExec(`DELETE FROM intel_cache WHERE clave = :clave`, { clave });
    await dbExec(
      `INSERT INTO intel_cache (clave, endpoint, respuesta, creado_en, expira_en)
       VALUES (:clave, :endpoint, :respuesta, now(), now() + (:minutos || ' minutes')::interval)`,
      { clave, endpoint: endpoint.slice(0, 40), respuesta, minutos: String(Math.max(1, Math.floor(minutos))) },
    );
    if (Math.floor(Math.random() * 30) === 0) {
      await dbExec(`DELETE FROM intel_cache WHERE expira_en < now() - interval '1 day'`);
    }
  } catch (e) {
    // Dos pedidos simultáneos pueden chocar en la clave: se usa igual, sin cachear.
    console.error("[intel] no se pudo guardar en caché:", e instanceof Error ? e.message : e);
  }
};

/** Vacía la caché (todo, o un endpoint). Los tokens de Google se conservan salvo que se pida. */
export const cacheVaciar = async (opts: { endpoint?: string; conservarTokens?: boolean } = {}): Promise<number> => {
  try {
    if (opts.endpoint) return await dbExec(`DELETE FROM intel_cache WHERE endpoint = :e`, { e: opts.endpoint });
    if (opts.conservarTokens) return await dbExec(`DELETE FROM intel_cache WHERE endpoint <> 'google_token'`);
    return await dbExec(`DELETE FROM intel_cache`);
  } catch (e) {
    console.error("[intel] no se pudo vaciar la caché:", e instanceof Error ? e.message : e);
    return 0;
  }
};
