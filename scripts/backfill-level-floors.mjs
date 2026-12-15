/**
 * Llena "UserLevelFloors" una sola vez al subir los umbrales de XP (2026-12-15): para cada
 * usuario calcula el XP histórico (igual que la API) y, si con la tabla vieja tenía un nivel
 * mayor que con la nueva, guarda ese nivel como piso para que no baje.
 *
 * Por defecto NO escribe (muestra conteos). Con --apply inserta (idempotente: no pisa filas
 * existentes). No manda push ni emails. Imprime solo conteos (sin nombres ni emails).
 * Si la base del foro no está disponible, aborta (el XP del foro saldría en 0).
 *
 * Correr en el VPS, desde la carpeta de la API, con el build nuevo ya compilado:
 *   NODE_ENV=production node scripts/backfill-level-floors.mjs           # simulación
 *   NODE_ENV=production node scripts/backfill-level-floors.mjs --apply   # escribe
 */
import path from "path";
import { pathToFileURL } from "url";

const fromBuild = (rel) => import(pathToFileURL(path.resolve(process.cwd(), "build", rel)).href);
const apply = process.argv.includes("--apply");

const { sequelize } = await fromBuild("server/DbConnection.js");
const { QueryTypes } = await import("sequelize");
const { GamificationRepository } = await fromBuild("modules/gamification/infrastructure/repository/GamificationRepository.js");
const { ForumDbGateway } = await fromBuild("modules/gamification/infrastructure/gateways/forumDbGateway.js");
const { computeLifetimeXp, legacyLevelFromXp, levelFromXp } = await fromBuild("modules/gamification/core/domain/xpLevels.js");

const forum = ForumDbGateway();
if (!forum.isAvailable()) {
  console.error("La base del foro no está configurada: no se calcula nada.");
  process.exit(1);
}

const repo = GamificationRepository();
const users = await sequelize.query(`SELECT id, username, email FROM "Users" ORDER BY id`, { type: QueryTypes.SELECT });
const app = await repo.getMonthlyRawData({
  start: new Date(Date.UTC(2000, 0, 1)),
  end: new Date(Date.UTC(2100, 0, 1)),
  firstDay: "2000-01-01",
  nextMonthFirstDay: "2100-01-01",
});

const forumByUser = new Map();
for (let i = 0; i < users.length; i += 400) {
  const chunk = users.slice(i, i + 400).map((u) => ({ id: Number(u.id), username: u.username ?? "", email: u.email ?? "" }));
  const found = await forum.lifetimeFor(chunk); // si el foro falla, tira y el script corta sin escribir
  for (const [id, value] of found) forumByUser.set(id, value);
}

const floors = [];
const byLegacyLevel = {};
for (const u of users) {
  const id = Number(u.id);
  const f = forumByUser.get(id);
  const xp = computeLifetimeXp({
    forumPosts: f?.posts ?? 0,
    forumTopics: f?.topics ?? 0,
    raffleEntries: app.raffleEntries.get(id) ?? 0,
    connections: app.connections.get(id) ?? 0,
    eventCheckins: app.eventCheckins.get(id) ?? 0,
    badges: app.badges.get(id) ?? 0,
    activeDays: app.activeDays.get(id)?.length ?? 0,
    challengesSolved: app.challengesSolved?.get(id) ?? 0,
    challengeHintXp: app.challengeHintXp?.get(id) ?? 0,
  }).total;
  const legacy = legacyLevelFromXp(xp);
  if (legacy > levelFromXp(xp).level) {
    floors.push({ id, level: legacy });
    byLegacyLevel[legacy] = (byLegacyLevel[legacy] ?? 0) + 1;
  }
}

console.log(JSON.stringify({ users: users.length, forumMatched: forumByUser.size, floors: floors.length, byLegacyLevel }));

if (apply) {
  let inserted = 0;
  for (const row of floors) {
    const rows = await sequelize.query(
      `INSERT INTO "UserLevelFloors" ("userId", level, "createdAt")
       SELECT :id, :level, NOW()
        WHERE NOT EXISTS (SELECT 1 FROM "UserLevelFloors" WHERE "userId" = :id)
       RETURNING "userId"`,
      { replacements: row, type: QueryTypes.SELECT },
    );
    if (rows.length > 0) inserted++;
  }
  console.log(JSON.stringify({ inserted }));
}

await sequelize.close();
process.exit(0);
