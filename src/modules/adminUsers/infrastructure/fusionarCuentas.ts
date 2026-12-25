import { QueryTypes, type Sequelize, type Transaction } from "sequelize";
import { planFusion, posiblesRepetidas, type CuentaFila } from "../core/domain/fusionCuentas.js";

/**
 * Fusiona cuentas del panel repetidas (ver core/domain/fusionCuentas.ts). Todo en una transacción;
 * sin `apply` se deshace al final (simulación). Re-ejecutable: si la cuenta a borrar ya no está,
 * esa fusión ya se hizo y se saltea.
 *
 * Referencias a AdminUsers.id que se pasan a la cuenta que queda:
 * - todas las claves foráneas a AdminUsers(id) (se leen de pg_constraint, así entra cualquier tabla nueva);
 * - las columnas con ids de admin SIN clave foránea (SIN_FK). Además se buscan columnas con nombre de
 *   "id de admin" que no estén en ninguna lista: si aparece una, se aborta (hay que decidir a mano).
 * La cuenta repetida se borra solo si ya no la referencia nada; si no, se desactiva y se avisa.
 */
export type ParFusion = { keepId: number; keepEmail: string; removeId: number; removeEmail: string; persona: string };

/** Columnas con ids de AdminUsers sin clave foránea. `where`: condición extra (texto SQL fijo). */
const SIN_FK: Array<{ tabla: string; columna: string; texto?: boolean; where?: string }> = [
  { tabla: "EmailCampaigns", columna: "createdBy" },
  { tabla: "FeedBans", columna: "createdBy" },
  { tabla: "FeedModerators", columna: "createdBy" },
  { tabla: "FeedReports", columna: "resolvedBy" },
  { tabla: "intel_auditoria", columna: "usuario_id" },
  { tabla: "intel_mcp_tokens", columna: "creado_por_admin_id" },
  { tabla: "ucday_asistente_consultas", columna: "admin_id" },
  { tabla: "ucday_tarea_comentarios", columna: "autor_admin_id" },
  { tabla: "RaffleEvents", columna: "actorId", texto: true, where: `"actorType" = 'admin'` },
];
/** Columnas que parecen ids de admin pero no lo son (o no son de AdminUsers). */
const NO_SON_ADMIN = new Set([
  "FeedModerationLogs.moderatorUserId", // moderadores de la app (Users.id)
  "FeedModerationLogs.authorUserId",
]);
const PARECE_ADMIN = /admin|^createdBy$|^modifiedBy$|^resolvedBy$|^usuario_id$|^moderatorUserId$/i;

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;

type Ref = { tabla: string; columna: string; texto?: boolean; where?: string; fk: boolean };

export type ResultadoFusion = {
  persona: string;
  estado: "fusionada" | "ya fusionada" | "desactivada (quedan referencias)" | "error";
  keepId: number;
  removeId: number;
  rol?: string;
  permisos?: string;
  username?: string | null;
  usernameMovido?: string | null;
  password?: string;
  referencias?: Record<string, number>;
  avisos: string[];
};

const leerCuenta = async (sequelize: Sequelize, id: number, t: Transaction): Promise<CuentaFila | null> => {
  const rows = await sequelize.query<any>(
    `SELECT id, name, email, username, rol::text AS rol, status, permisos, "accesoUcday", "gestionLegacyId", "ucdayLegacyId"
       FROM "AdminUsers" WHERE id = :id FOR UPDATE`,
    { replacements: { id }, type: QueryTypes.SELECT, transaction: t },
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: Number(r.id),
    name: String(r.name ?? ""),
    email: String(r.email ?? ""),
    username: r.username ?? null,
    rol: String(r.rol),
    status: r.status !== false,
    permisos: r.permisos ?? null,
    accesoUcday: r.accesoUcday === true,
    gestionLegacyId: r.gestionLegacyId === null ? null : Number(r.gestionLegacyId),
    ucdayLegacyId: r.ucdayLegacyId === null ? null : Number(r.ucdayLegacyId),
  };
};

/** Todas las columnas que referencian AdminUsers.id. Aborta si hay una "sospechosa" sin decidir. */
export const referenciasAdmin = async (sequelize: Sequelize, t?: Transaction): Promise<Ref[]> => {
  const fks = await sequelize.query<{ tabla: string; columna: string }>(
    `SELECT cl.relname AS tabla, a.attname AS columna
       FROM pg_constraint c
       JOIN pg_class cl ON cl.oid = c.conrelid
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
      WHERE c.contype = 'f' AND c.confrelid = '"AdminUsers"'::regclass`,
    { type: QueryTypes.SELECT, transaction: t },
  );
  const refs: Ref[] = fks.map((f) => ({ tabla: f.tabla, columna: f.columna, fk: true }));
  const cols = await sequelize.query<{ tabla: string; columna: string }>(
    `SELECT table_name AS tabla, column_name AS columna FROM information_schema.columns
      WHERE table_schema = 'public' AND data_type IN ('integer', 'bigint', 'character varying', 'text')`,
    { type: QueryTypes.SELECT, transaction: t },
  );
  const existe = new Set(cols.map((c) => `${c.tabla}.${c.columna}`));
  for (const s of SIN_FK) {
    if (existe.has(`${s.tabla}.${s.columna}`) && !refs.some((r) => r.tabla === s.tabla && r.columna === s.columna)) {
      refs.push({ ...s, fk: false });
    }
  }
  const conocidas = new Set(refs.map((r) => `${r.tabla}.${r.columna}`));
  const sospechosas = cols
    .filter((c) => c.tabla !== "AdminUsers" && PARECE_ADMIN.test(c.columna))
    .map((c) => `${c.tabla}.${c.columna}`)
    .filter((k) => !conocidas.has(k) && !NO_SON_ADMIN.has(k));
  if (sospechosas.length) {
    throw new Error(`Columnas que podrían guardar ids de AdminUsers y no están contempladas: ${sospechosas.join(", ")}`);
  }
  return refs;
};

const contar = async (sequelize: Sequelize, r: Ref, id: number, t: Transaction): Promise<number> => {
  const cond = `${q(r.columna)} = ${r.texto ? ":idTexto" : ":id"}${r.where ? ` AND ${r.where}` : ""}`;
  const rows = await sequelize.query<{ n: string }>(`SELECT COUNT(*) AS n FROM ${q(r.tabla)} WHERE ${cond}`, {
    replacements: { id, idTexto: String(id) },
    type: QueryTypes.SELECT,
    transaction: t,
  });
  return Number(rows[0]?.n ?? 0);
};

const repuntar = async (sequelize: Sequelize, r: Ref, from: number, to: number, t: Transaction): Promise<void> => {
  const cond = `${q(r.columna)} = ${r.texto ? ":fromTexto" : ":from"}${r.where ? ` AND ${r.where}` : ""}`;
  await sequelize.query(`UPDATE ${q(r.tabla)} SET ${q(r.columna)} = ${r.texto ? ":toTexto" : ":to"} WHERE ${cond}`, {
    replacements: { from, to, fromTexto: String(from), toTexto: String(to) },
    transaction: t,
  });
};

class Simulacion extends Error {}

export const fusionarCuentas = async (
  sequelize: Sequelize,
  pares: ParFusion[],
  opts: { apply: boolean },
): Promise<{ resultados: ResultadoFusion[]; repetidas: Array<Array<{ id: number; name: string; email: string; rol: string }>> }> => {
  const resultados: ResultadoFusion[] = [];
  let repetidas: Array<Array<{ id: number; name: string; email: string; rol: string }>> = [];
  try {
    await sequelize.transaction(async (t) => {
      const refs = await referenciasAdmin(sequelize, t);
      for (const par of pares) {
        const base: ResultadoFusion = { persona: par.persona, estado: "error", keepId: par.keepId, removeId: par.removeId, avisos: [] };
        const keep = await leerCuenta(sequelize, par.keepId, t);
        const remove = await leerCuenta(sequelize, par.removeId, t);
        if (!keep || keep.email.toLowerCase() !== par.keepEmail.toLowerCase()) {
          resultados.push({ ...base, avisos: [`la cuenta #${par.keepId} no existe o no tiene el email ${par.keepEmail}`] });
          continue;
        }
        if (!remove) {
          resultados.push({ ...base, estado: "ya fusionada", rol: keep.rol, permisos: keep.permisos ?? "", username: keep.username });
          continue;
        }
        if (remove.email.toLowerCase() !== par.removeEmail.toLowerCase()) {
          resultados.push({ ...base, avisos: [`la cuenta #${par.removeId} no tiene el email ${par.removeEmail}: no se toca`] });
          continue;
        }
        const otros = await sequelize.query<{ id: number }>(
          `SELECT id FROM "AdminUsers" WHERE lower(username) = lower(:u) AND id NOT IN (:keep, :remove)`,
          { replacements: { u: remove.username ?? "", keep: keep.id, remove: remove.id }, type: QueryTypes.SELECT, transaction: t },
        );
        const plan = planFusion(keep, remove, () => otros.length > 0);

        // 1. Liberar en la cuenta repetida lo que pasa a la otra (índices únicos).
        await sequelize.query(
          `UPDATE "AdminUsers" SET username = CASE WHEN :mueve THEN NULL ELSE username END,
                  "gestionLegacyId" = CASE WHEN :g THEN NULL ELSE "gestionLegacyId" END,
                  "ucdayLegacyId" = CASE WHEN :u THEN NULL ELSE "ucdayLegacyId" END
            WHERE id = :id`,
          {
            replacements: { mueve: plan.username !== null, g: plan.gestionLegacyId !== null, u: plan.ucdayLegacyId !== null, id: remove.id },
            transaction: t,
          },
        );
        // 2. La cuenta que queda: unión de permisos, usuario e ids de los sistemas viejos.
        await sequelize.query(
          `UPDATE "AdminUsers" SET permisos = :permisos, "accesoUcday" = :acceso,
                  username = COALESCE(:username, username),
                  "gestionLegacyId" = COALESCE(:g, "gestionLegacyId"),
                  "ucdayLegacyId" = COALESCE(:u, "ucdayLegacyId"),
                  "updatedAt" = now()
            WHERE id = :id`,
          {
            replacements: {
              permisos: plan.permisos,
              acceso: plan.accesoUcday,
              username: plan.username,
              g: plan.gestionLegacyId,
              u: plan.ucdayLegacyId,
              id: keep.id,
            },
            transaction: t,
          },
        );
        // 3a. Los tokens del MCP actúan con los permisos de su cuenta: los de la repetida se revocan
        //     (si pasaran a la que queda, podrían ganar sus permisos). La fila se mueve igual (historial).
        await sequelize.query(`UPDATE intel_mcp_tokens SET revocado_en = now() WHERE creado_por_admin_id = :id AND revocado_en IS NULL`, {
          replacements: { id: remove.id },
          transaction: t,
        });
        // 3. Referencias a la cuenta repetida → la que queda.
        const referencias: Record<string, number> = {};
        for (const r of refs) {
          const n = await contar(sequelize, r, remove.id, t);
          if (n) {
            referencias[`${r.tabla}.${r.columna}`] = n;
            await repuntar(sequelize, r, remove.id, keep.id, t);
          }
        }
        let quedan = 0;
        for (const r of refs) quedan += await contar(sequelize, r, remove.id, t);
        // 4. Borrar (o desactivar si algo la sigue referenciando).
        let estado: ResultadoFusion["estado"] = "fusionada";
        if (quedan === 0) {
          await sequelize.query(`SAVEPOINT fusion_borrar`, { transaction: t });
          try {
            await sequelize.query(`DELETE FROM "AdminUsers" WHERE id = :id`, { replacements: { id: remove.id }, transaction: t });
            await sequelize.query(`RELEASE SAVEPOINT fusion_borrar`, { transaction: t });
          } catch (e: any) {
            await sequelize.query(`ROLLBACK TO SAVEPOINT fusion_borrar`, { transaction: t });
            quedan = 1;
            plan.avisos.push(`no se pudo borrar: ${String(e?.message ?? e).slice(0, 200)}`);
          }
        }
        if (quedan > 0) {
          estado = "desactivada (quedan referencias)";
          await sequelize.query(`UPDATE "AdminUsers" SET status = false, "updatedAt" = now() WHERE id = :id`, {
            replacements: { id: remove.id },
            transaction: t,
          });
        }
        const after = await leerCuenta(sequelize, keep.id, t);
        resultados.push({
          ...base,
          estado,
          rol: after?.rol,
          permisos: after?.permisos ?? "",
          username: after?.username ?? null,
          usernameMovido: plan.username,
          password: `la de #${keep.id} (${keep.email}); no hay registro de último ingreso`,
          referencias,
          avisos: plan.avisos,
        });
      }

      // Otras posibles repetidas (mismo nombre o misma parte local del email), solo para revisar.
      const todas = await sequelize.query<any>(`SELECT id, name, email, rol::text AS rol FROM "AdminUsers" ORDER BY id`, {
        type: QueryTypes.SELECT,
        transaction: t,
      });
      const porId = new Map(todas.map((c: any) => [Number(c.id), c]));
      repetidas = posiblesRepetidas(todas.map((c: any) => ({ id: Number(c.id), name: c.name, email: c.email }))).map((g) =>
        g.map((id) => {
          const c: any = porId.get(id);
          return { id, name: c.name, email: c.email, rol: c.rol };
        }),
      );
      if (!opts.apply) throw new Simulacion();
    });
  } catch (e) {
    if (!(e instanceof Simulacion)) throw e;
  }
  return { resultados, repetidas };
};
