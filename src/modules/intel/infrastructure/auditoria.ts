import { mbSub } from "../core/validar.js";
import { dbExec } from "./db.js";

/**
 * Quién hace algo en Intelligence. Reemplaza a usuario_actual() / $GLOBALS['intel_actor'] del PHP:
 * se pasa explícito en cada llamada (sin estado global, varios pedidos pueden correr a la vez).
 *   - admin del panel: { id: AdminUsers.id, usuario: username o email }
 *   - token MCP:       { id: null, usuario: "mcp:<id del token>:<nombre>" }
 *   - agentes:         { id: null, usuario: "agentes:<tarea>" }
 *   - cron:            { id: null, usuario: "cron" }
 */
export type IntelActor = { id: number | null; usuario: string; ip?: string };

export const ACTOR_CRON: IntelActor = { id: null, usuario: "cron" };

/** Registra una acción. Nunca falla hacia afuera (igual que el PHP). */
export const auditar = async (actor: IntelActor, accion: string, detalle = ""): Promise<void> => {
  try {
    await dbExec(
      `INSERT INTO intel_auditoria (usuario_id, usuario, accion, detalle, ip, creado_en)
       VALUES (:id, :usuario, :accion, :detalle, :ip, now())`,
      {
        id: actor.id,
        usuario: mbSub(String(actor.usuario ?? ""), 0, 50),
        accion: mbSub(accion, 0, 60),
        detalle: mbSub(detalle, 0, 500),
        ip: mbSub(String(actor.ip ?? ""), 0, 45),
      },
    );
  } catch (e) {
    console.error("[intel] auditoría no disponible:", e instanceof Error ? e.message : e);
  }
};
