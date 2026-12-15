import assert from "node:assert/strict";
import test from "node:test";
import { hashFlag, normalizeFlag } from "../domain/flag.js";
import {
  AttemptRow,
  ChallengeRow,
  getChallengeActions,
  HistoryRow,
  IChallengeRepository,
  MAX_ATTEMPTS_PER_DAY,
} from "./challengeActions.js";

const SECRET = "z".repeat(40);

const challenge = (id: number): ChallengeRow & { flag: string } => ({
  id,
  slug: `reto-${id}`,
  title: `Reto ${id}`,
  statement: `Enunciado ${id}`,
  category: "encoding",
  difficulty: "easy",
  hint: "pista",
  hint2: "pista dos",
  explanation: `Explicación ${id}`,
  flag: `UC{flag_${id}}`,
});

/** Doble en memoria con la misma semántica atómica que el repositorio real. */
const fakeRepo = (challenges = [challenge(1), challenge(2), challenge(3)]) => {
  const schedule = new Map<string, number>();
  const attempts = new Map<string, AttemptRow & { userId: number; day: string }>();
  const unlocks = new Map<string, { hintIndex: number; cost: number }[]>();
  let nextId = 1;
  const byId = new Map(challenges.map((c) => [c.id, c]));
  const strip = ({ flag: _flag, ...rest }: ChallengeRow & { flag: string }): ChallengeRow => rest;
  const repo: IChallengeRepository = {
    async findScheduled(day) {
      const id = schedule.get(day);
      return id ? strip(byId.get(id)!) : null;
    },
    async listScheduleCandidates() {
      return challenges.map((c) => ({ id: c.id, rotationOrder: c.id }));
    },
    async lastUsedDays() {
      const m = new Map<number, string>();
      for (const [day, id] of schedule) if (!m.has(id) || m.get(id)! < day) m.set(id, day);
      return m;
    },
    async previousScheduledId(day) {
      const prev = [...schedule.keys()].filter((d) => d < day).sort().pop();
      return prev ? schedule.get(prev)! : null;
    },
    async insertSchedule(day, id) {
      if (!schedule.has(day)) schedule.set(day, id);
    },
    async findFlagData(id) {
      const c = byId.get(id);
      return c ? { flagHash: hashFlag(SECRET, normalizeFlag(c.flag)!), caseInsensitive: false } : null;
    },
    async findUserDay(userId, day) {
      return attempts.get(`${userId}|${day}`) ?? null;
    },
    async reserveAttempt(userId, challengeId, day, max) {
      const key = `${userId}|${day}`;
      let row = attempts.get(key);
      if (!row) {
        row = { id: nextId++, userId, day, challengeId, attempts: 0, correct: false, solvedAt: null };
        attempts.set(key, row);
      }
      if (row.correct || row.attempts >= max || row.challengeId !== challengeId) {
        return { reserved: false, row: { ...row } };
      }
      row.attempts += 1;
      return { reserved: true, row: { ...row } };
    },
    async markSolved(id, at) {
      for (const row of attempts.values()) {
        if (row.id === id && !row.correct) {
          row.correct = true;
          row.solvedAt = at;
          return true;
        }
      }
      return false;
    },
    async solvedBefore(userId, challengeId, beforeDay) {
      return [...attempts.values()].some(
        (r) => r.userId === userId && r.challengeId === challengeId && r.correct && r.day < beforeDay,
      );
    },
    async countSolved(day) {
      return [...attempts.values()].filter((r) => r.day === day && r.correct).length;
    },
    async userHistory(userId, from, to) {
      const out: HistoryRow[] = [];
      for (const [day, id] of schedule) {
        if (day < from || day > to) continue;
        const c = byId.get(id)!;
        const a = attempts.get(`${userId}|${day}`);
        out.push({
          day,
          challengeId: id,
          slug: c.slug,
          title: c.title,
          category: c.category,
          difficulty: c.difficulty,
          explanation: c.explanation,
          attempts: a?.attempts ?? 0,
          correct: a?.correct ?? false,
          solvedAt: a?.solvedAt ?? null,
        });
      }
      return out;
    },
    async isActiveUser(userId) {
      return userId !== 666;
    },
    async listHintUnlocks(userId, day) {
      return [...(unlocks.get(`${userId}|${day}`) ?? [])];
    },
    async unlockHint({ userId, day, hintIndex, cost }) {
      // Misma semántica que el INSERT condicional (atómico: sin await en el medio).
      const key = `${userId}|${day}`;
      const list = unlocks.get(key) ?? [];
      if (list.some((u) => u.hintIndex === hintIndex)) return "already";
      if (attempts.get(key)?.correct) return "solved";
      if (hintIndex > 1 && !list.some((u) => u.hintIndex === hintIndex - 1)) return "needsPrevious";
      list.push({ hintIndex, cost });
      unlocks.set(key, list);
      return "unlocked";
    },
  };
  return { repo, schedule, attempts, unlocks };
};

const setup = (startIso = "2026-12-12T15:00:00Z") => {
  const clock = { now: new Date(startIso) };
  const played: number[] = [];
  const { repo, schedule, unlocks } = fakeRepo();
  const actions = getChallengeActions({
    repository: repo,
    flagSecret: () => SECRET,
    onPlayed: (id) => {
      played.push(id);
    },
    now: () => clock.now,
  });
  return { actions, clock, played, schedule, unlocks };
};

const setupWithUnlocks = () => {
  const { repo, unlocks } = fakeRepo();
  const actions = getChallengeActions({
    repository: repo,
    flagSecret: () => SECRET,
    now: () => new Date("2026-12-12T15:00:00Z"),
  });
  return { actions, unlocks };
};

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (error) {
    return (error as { code?: string }).code;
  }
};

test("GET today: sin flag ni explicación antes de resolver", async () => {
  const { actions } = setup();
  const today = await actions.getToday(7);
  assert.equal(today.day, "2026-12-12");
  assert.equal(today.explanation, null);
  assert.equal(today.me.attemptsLeft, MAX_ATTEMPTS_PER_DAY);
  const json = JSON.stringify(today);
  assert.ok(!json.includes("flag_1"));
  assert.ok(!json.includes("flagHash"));
  assert.ok(!json.includes("Explicación"));
});

test("intento incorrecto: misma respuesta para cualquier flag incorrecto y cuenta para la racha", async () => {
  const { actions, played } = setup();
  const a = await actions.attempt(7, "UC{nope}");
  const b = await actions.attempt(7, "UC{flag_}");
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort());
  assert.equal(a.correct, false);
  assert.equal(a.attemptsLeft, MAX_ATTEMPTS_PER_DAY - 1);
  assert.equal(b.attemptsLeft, MAX_ATTEMPTS_PER_DAY - 2);
  assert.equal(a.explanation, undefined);
  assert.deepEqual(played, [7, 7]);
});

test("rate limit: máximo 10 intentos por usuario por día; el 11 da UC-CHL-002", async () => {
  const { actions } = setup();
  for (let i = 0; i < MAX_ATTEMPTS_PER_DAY; i++) {
    const r = await actions.attempt(7, `UC{mal_${i}}`);
    assert.equal(r.attemptsUsed, i + 1);
  }
  assert.equal(await codeOf(actions.attempt(7, "UC{flag_1}")), "UC-CHL-002");
  const today = await actions.getToday(7);
  assert.equal(today.me.attemptsLeft, 0);
  assert.equal(today.explanation, null);
  // Otro usuario no se ve afectado.
  assert.equal((await actions.attempt(8, "UC{flag_1}")).correct, true);
});

test("rate limit: intentos en paralelo no pasan el máximo", async () => {
  const { actions } = setup();
  const results = await Promise.allSettled(
    Array.from({ length: 25 }, (_, i) => actions.attempt(7, `UC{x${i}}`)),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, MAX_ATTEMPTS_PER_DAY);
});

test("correcto: devuelve explicación y XP; después ya no se puede volver a mandar", async () => {
  const { actions } = setup();
  const r = await actions.attempt(7, " uc{flag_1} ");
  assert.equal(r.correct, true);
  assert.equal(r.explanation, "Explicación 1");
  assert.equal(r.xpAwarded, 15);
  assert.equal(r.solvedCount, 1);
  assert.equal(await codeOf(actions.attempt(7, "UC{flag_1}")), "UC-CHL-003");
  const today = await actions.getToday(7);
  assert.equal(today.me.solved, true);
  assert.equal(today.explanation, "Explicación 1");
  // Otro usuario no ve la explicación aunque alguien ya lo haya resuelto.
  assert.equal((await actions.getToday(8)).explanation, null);
});

test("no se puede resolver el reto de mañana: el flag de mañana es incorrecto hoy", async () => {
  const { actions } = setup();
  assert.equal((await actions.attempt(7, "UC{flag_2}")).correct, false);
});

test("día cambiado: si la app manda otro día, no gasta intento", async () => {
  const { actions } = setup();
  assert.equal(await codeOf(actions.attempt(7, "UC{flag_1}", "2026-12-11")), "UC-CHL-004");
  assert.equal(await codeOf(actions.attempt(7, "UC{flag_1}", "2026-12-13")), "UC-CHL-004");
  assert.equal(await codeOf(actions.attempt(7, "UC{flag_1}", "no-es-dia")), "UC-CHL-004");
  assert.equal((await actions.getToday(7)).me.attemptsUsed, 0);
  assert.equal((await actions.attempt(7, "UC{flag_1}", "2026-12-12")).correct, true);
});

test("validación del input: vacío, no-string o > 200 caracteres no gastan intento", async () => {
  const { actions } = setup();
  for (const bad of ["", "   ", 42, null, { $ne: 1 }, ["UC{x}"], "a".repeat(201)]) {
    assert.equal(await codeOf(actions.attempt(7, bad)), "UC-CHL-001");
  }
  assert.equal((await actions.getToday(7)).me.attemptsUsed, 0);
});

test("sin secreto configurado responde 503 y no gasta intento", async () => {
  const { repo } = fakeRepo();
  const actions = getChallengeActions({ repository: repo, flagSecret: () => null });
  assert.equal(await codeOf(actions.attempt(7, "UC{flag_1}")), "UC-CHL-503");
});

test("usuario inexistente o inactivo: 404", async () => {
  const { actions } = setup();
  assert.equal(await codeOf(actions.getToday(666)), "UC-USR-001");
  assert.equal(await codeOf(actions.attempt(0, "UC{x}")), "UC-USR-001");
});

test("cambio de día: el reto rota y no repite el de ayer; historial muestra la solución de ayer", async () => {
  const { actions, clock } = setup();
  await actions.attempt(7, "UC{nope}");
  const day1 = await actions.getToday(7);
  clock.now = new Date("2026-12-13T03:00:00Z"); // 00:00 ART
  const day2 = await actions.getToday(7);
  assert.equal(day2.day, "2026-12-13");
  assert.notEqual(day2.challenge.slug, day1.challenge.slug);
  assert.equal(day2.me.attemptsUsed, 0);
  // El flag de ayer ya no sirve hoy.
  assert.equal((await actions.attempt(7, "UC{flag_1}")).correct, false);
  const history = await actions.history(7);
  assert.equal(history[0].day, "2026-12-13");
  assert.equal(history[0].explanation, null);
  assert.equal(history[1].day, "2026-12-12");
  assert.equal(history[1].played, true);
  assert.equal(history[1].solved, false);
  assert.equal(history[1].explanation, "Explicación 1");
});

test("público: solo enunciado, sin pista, explicación ni datos de usuarios", async () => {
  const { actions } = setup();
  const pub = await actions.getPublicToday();
  assert.deepEqual(Object.keys(pub.challenge).sort(), ["category", "difficulty", "slug", "statement", "title"]);
  assert.ok(!JSON.stringify(pub).includes("Explicación"));
});

test("un reto repetido al rotar el banco no vuelve a dar XP", async () => {
  const { actions, clock, schedule } = setup();
  assert.equal((await actions.attempt(7, "UC{flag_1}")).xpAwarded, 15);
  // Forzamos que dentro de unos días vuelva a salir el reto 1.
  schedule.set("2026-12-20", 1);
  clock.now = new Date("2026-12-20T15:00:00Z");
  const r = await actions.attempt(7, "UC{flag_1}");
  assert.equal(r.correct, true);
  assert.equal(r.xpAwarded, 0);
});

test("pistas: ocultas hasta desbloquear; la 2 requiere la 1; cuestan 3 y 5 XP", async () => {
  const { actions } = setup();
  const before = await actions.getToday(7);
  assert.equal(before.challenge.hint, null);
  assert.deepEqual(before.hints, [
    { index: 1, cost: 3, unlocked: false, text: null },
    { index: 2, cost: 5, unlocked: false, text: null },
  ]);
  assert.ok(!JSON.stringify(before).includes("pista"));
  assert.equal(await codeOf(actions.unlockHint(7, 2)), "UC-CHL-007");
  const h1 = await actions.unlockHint(7, 1, "2026-12-12");
  assert.equal(h1.text, "pista");
  assert.equal(h1.charged, true);
  assert.equal(h1.cost, 3);
  assert.equal(h1.hintXpSpent, 3);
  const h2 = await actions.unlockHint(7, "2");
  assert.equal(h2.text, "pista dos");
  assert.equal(h2.hintXpSpent, 8);
  const after = await actions.getToday(7);
  assert.equal(after.challenge.hint, "pista");
  assert.equal(after.hintXpSpent, 8);
  assert.deepEqual(after.hints.map((h) => h.unlocked), [true, true]);
  // Otro usuario no las ve.
  assert.equal((await actions.getToday(8)).hints[0].text, null);
});

test("pistas: doble tap (en paralelo) cobra una sola vez", async () => {
  const { actions, unlocks } = setupWithUnlocks();
  const results = await Promise.all(Array.from({ length: 5 }, () => actions.unlockHint(7, 1)));
  assert.equal(results.filter((r) => r.charged).length, 1);
  assert.ok(results.every((r) => r.hintXpSpent === 3 && r.text === "pista"));
  assert.equal(unlocks.get("7|2026-12-12")!.length, 1);
});

test("pistas: índice inválido, día cambiado, sin intentos o ya resuelto", async () => {
  const { actions } = setup();
  for (const bad of [0, 3, -1, 1.5, "x", null, undefined, { $gt: 0 }]) {
    assert.equal(await codeOf(actions.unlockHint(7, bad)), "UC-CHL-006");
  }
  assert.equal(await codeOf(actions.unlockHint(7, 1, "2026-12-11")), "UC-CHL-004");
  assert.equal(await codeOf(actions.unlockHint(666, 1)), "UC-USR-001");
  for (let i = 0; i < MAX_ATTEMPTS_PER_DAY; i++) await actions.attempt(9, `UC{mal_${i}}`);
  assert.equal(await codeOf(actions.unlockHint(9, 1)), "UC-CHL-002");
  // Ya resuelto: la pista se ve gratis y no se cobra.
  await actions.attempt(10, "UC{flag_1}");
  const solved = await actions.unlockHint(10, 2);
  assert.equal(solved.charged, false);
  assert.equal(solved.hintXpSpent, 0);
  assert.equal((await actions.getToday(10)).hints[1].text, "pista dos");
});

test("resolver con pistas: el premio sigue en 15 y se informa lo gastado", async () => {
  const { actions } = setup();
  await actions.unlockHint(7, 1);
  const r = await actions.attempt(7, "UC{flag_1}");
  assert.equal(r.xpAwarded, 15);
  assert.equal(r.hintXpSpent, 3);
});

test("reto sin pistas: lista vacía y pedir una da UC-CHL-006", async () => {
  const { repo } = fakeRepo([{ ...challenge(1), hint: null, hint2: "huérfana" }, challenge(2)]);
  const actions = getChallengeActions({ repository: repo, flagSecret: () => SECRET, now: () => new Date("2026-12-12T15:00:00Z") });
  assert.deepEqual((await actions.getToday(7)).hints, []);
  assert.equal(await codeOf(actions.unlockHint(7, 1)), "UC-CHL-006");
});

test("web sin cuenta: valida el flag sin guardar intentos ni racha", async () => {
  const { actions, played } = setup();
  assert.deepEqual(await actions.publicAttempt("UC{nope}"), { correct: false });
  const ok = await actions.publicAttempt(" uc{flag_1} ", "2026-12-12");
  assert.equal(ok.correct, true);
  assert.equal(ok.explanation, "Explicación 1");
  assert.equal(await codeOf(actions.publicAttempt("UC{flag_1}", "2026-12-11")), "UC-CHL-004");
  for (const bad of ["", 42, null, ["UC{x}"], "a".repeat(201)]) {
    assert.equal(await codeOf(actions.publicAttempt(bad)), "UC-CHL-001");
  }
  assert.deepEqual(played, []);
  assert.equal((await actions.getToday(7)).me.attemptsUsed, 0);
  assert.equal((await actions.getPublicToday()).solvedCount, 0);
  assert.ok(!JSON.stringify(await actions.getPublicToday()).includes("pista"));
});

test("web sin cuenta: sin secreto responde 503", async () => {
  const { repo } = fakeRepo();
  const actions = getChallengeActions({ repository: repo, flagSecret: () => null });
  assert.equal(await codeOf(actions.publicAttempt("UC{flag_1}")), "UC-CHL-503");
});
