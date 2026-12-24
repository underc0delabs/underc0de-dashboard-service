import pg from "pg";
import { sequelize } from "../../../../server/DbConnection.js";

/**
 * Bloqueos de Postgres (advisory locks de sesión, existen en 9.2) para Intelligence. Reemplazan los
 * flock() de archivos del PHP y valen entre procesos y servidores que usen la misma base:
 *   7310,1      → instancia única del worker (src/jobs/intelWorker.ts), tomado durante toda su vida
 *   7310,2      → alta de trabajos (pg_advisory_xact_lock en trabajos.ts)
 *   7310,10+i   → un informe programado de cada tipo a la vez (cron del worker y CLI manual)
 * Cada bloqueo de sesión va en una conexión `pg` propia (no del pool de Sequelize): si se cae la
 * conexión, Postgres lo libera solo.
 */
export const BLOQUEO_GRUPO = 7310;
export const BLOQUEO_WORKER = 1;
export const BLOQUEO_INFORME: Record<string, number> = { diario: 10, semanal: 11, mensual: 12 };

/** Conexión nueva con los mismos datos que Sequelize (host, base, usuario, SSL). */
export const clientePg = (): pg.Client => {
  const c = (sequelize as any).config ?? {};
  const ssl = (sequelize as any).options?.dialectOptions?.ssl;
  const cliente = new pg.Client({
    host: c.host,
    port: Number(c.port) || 5432,
    database: c.database,
    user: c.username,
    password: c.password ?? undefined,
    ssl: ssl || undefined,
    connectionTimeoutMillis: 15_000,
    application_name: "underc0de-intel-lock",
  });
  return cliente;
};

const intentar = async (cliente: pg.Client, clave: number): Promise<boolean> => {
  const r = await cliente.query("SELECT pg_try_advisory_lock($1, $2) AS ok", [BLOQUEO_GRUPO, clave]);
  return r.rows[0]?.ok === true;
};

/** Corre fn con el bloqueo `clave`; si otro lo tiene, no corre y devuelve {tomado: false}. */
export const conBloqueo = async <T>(clave: number, fn: () => Promise<T>): Promise<{ tomado: boolean; valor?: T }> => {
  const cliente = clientePg();
  cliente.on("error", (e) => console.error("[intel-lock] conexión del bloqueo:", e.message));
  await cliente.connect();
  try {
    if (!(await intentar(cliente, clave))) return { tomado: false };
    try {
      return { tomado: true, valor: await fn() };
    } finally {
      await cliente.query("SELECT pg_advisory_unlock($1, $2)", [BLOQUEO_GRUPO, clave]).catch(() => undefined);
    }
  } finally {
    await cliente.end().catch(() => undefined);
  }
};

/**
 * Bloqueo de instancia única que se mantiene tomado mientras viva el proceso. Si se pierde la
 * conexión, `tomado` vuelve a false y el próximo `asegurar()` intenta de nuevo.
 */
export class BloqueoInstancia {
  private cliente: pg.Client | null = null;
  tomado = false;

  constructor(private readonly clave: number = BLOQUEO_WORKER) {}

  private enCurso: Promise<boolean> | null = null;

  /** true si este proceso tiene (o acaba de tomar) el bloqueo. Llamadas simultáneas comparten el intento. */
  asegurar(): Promise<boolean> {
    if (this.tomado && this.cliente) return Promise.resolve(true);
    if (!this.enCurso) {
      this.enCurso = this.intentarTomar().finally(() => {
        this.enCurso = null;
      });
    }
    return this.enCurso;
  }

  private async intentarTomar(): Promise<boolean> {
    try {
      if (!this.cliente) {
        const c = clientePg();
        c.on("error", (e) => {
          console.error("[intel-worker] se perdió la conexión del bloqueo:", e.message);
          this.tomado = false;
          if (this.cliente === c) this.cliente = null;
          c.end().catch(() => undefined);
        });
        await c.connect();
        this.cliente = c;
      }
      this.tomado = await intentar(this.cliente, this.clave);
    } catch (e) {
      console.error("[intel-worker] no se pudo tomar el bloqueo:", e instanceof Error ? e.message : e);
      this.tomado = false;
      const c = this.cliente;
      this.cliente = null;
      await c?.end().catch(() => undefined);
    }
    return this.tomado;
  }

  async liberar(): Promise<void> {
    const c = this.cliente;
    this.cliente = null;
    if (!c) return;
    if (this.tomado) await c.query("SELECT pg_advisory_unlock($1, $2)", [BLOQUEO_GRUPO, this.clave]).catch(() => undefined);
    this.tomado = false;
    await c.end().catch(() => undefined);
  }
}
