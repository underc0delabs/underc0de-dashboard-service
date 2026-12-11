/**
 * Carga o actualiza el banco del reto del día desde un JSON FUERA del repo (tiene los
 * flags en texto plano). En la base solo queda el HMAC del flag.
 *
 *   node build/jobs/challengesSeed.cli.js --file=/ruta/retos-flags.json           → valida (no cambia nada)
 *   node build/jobs/challengesSeed.cli.js --file=/ruta/retos-flags.json --apply   → crea/actualiza por slug
 *
 * Requiere CHALLENGE_FLAG_SECRET (mín. 32 caracteres) y las variables de la base. Si se
 * cambia el secreto, hay que volver a correr el seed (los hashes viejos dejan de servir).
 * Formato: array de retos o { "challenges": [...] } con slug, title, statement (markdown),
 * category, difficulty, hint, explanation, flag ("UC{...}") y opcional caseInsensitive /
 * active. El orden del array es el orden de rotación. Nunca imprime flags.
 */
import "dotenv/config";
import "../polyfills.js";
import { readFileSync } from "node:fs";
import { prepareBank } from "../modules/challenges/core/domain/challengeBank.js";
import { readFlagSecret } from "../modules/challenges/core/domain/flag.js";

const apply = process.argv.includes("--apply");
const fileArg = process.argv.find((a) => a.startsWith("--file="));

const main = async () => {
  if (!fileArg) throw new Error("Falta --file=/ruta/al/json");
  const secret = readFlagSecret();
  if (!secret) throw new Error("Falta CHALLENGE_FLAG_SECRET (mínimo 32 caracteres).");
  let parsed: any;
  try {
    parsed = JSON.parse(readFileSync(fileArg.slice("--file=".length), "utf8"));
  } catch {
    // Sin el detalle: el mensaje de JSON.parse puede citar un pedazo del archivo (con flags).
    throw new Error("No se pudo leer el JSON (¿ruta o formato inválido?).");
  }
  const bank = prepareBank(Array.isArray(parsed) ? parsed : parsed?.challenges, secret);
  const byDifficulty = bank.reduce<Record<string, number>>((acc, c) => {
    acc[c.difficulty] = (acc[c.difficulty] ?? 0) + 1;
    return acc;
  }, {});
  console.log(`Banco válido: ${bank.length} retos (${JSON.stringify(byDifficulty)}).`);
  if (!apply) {
    console.log("Simulación: no se cambió nada. Agregá --apply para cargarlo.");
    return;
  }
  // Import dinámico: validar no abre la conexión a la base.
  const { upsertChallenges } = await import("../modules/challenges/infrastructure/ChallengeRepository.js");
  const { sequelize } = await import("../server/DbConnection.js");
  try {
    const { created, updated } = await upsertChallenges(bank);
    console.log(`Listo: ${created} creados, ${updated} actualizados.`);
  } finally {
    await sequelize.close();
  }
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
