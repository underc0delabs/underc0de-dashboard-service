import test from "node:test";
import assert from "node:assert/strict";
import { createDailyActivityRecorder, dateKeyIn } from "./dailyActivityRecorder.js";

const setup = (startIso: string, write?: (u: number, d: string) => Promise<void>) => {
  const writes: Array<[number, string]> = [];
  let current = new Date(startIso);
  const recorder = createDailyActivityRecorder({
    now: () => current,
    onError: () => {},
    write:
      write ??
      (async (u, d) => {
        writes.push([u, d]);
      }),
  });
  return { recorder, writes, setNow: (iso: string) => (current = new Date(iso)) };
};

test("dateKeyIn usa la hora argentina (UTC-3)", () => {
  assert.equal(dateKeyIn(new Date("2026-12-08T02:30:00Z")), "2026-12-07");
  assert.equal(dateKeyIn(new Date("2026-12-08T03:30:00Z")), "2026-12-08");
});

test("una sola escritura por usuario por día", async () => {
  const { recorder, writes } = setup("2026-12-08T15:00:00Z");
  await Promise.all([recorder.record(5), recorder.record("5"), recorder.record(5), recorder.record(7)]);
  await recorder.record(5);
  assert.deepEqual(writes, [
    [5, "2026-12-08"],
    [7, "2026-12-08"],
  ]);
});

test("al cambiar el día vuelve a escribir y vacía la caché", async () => {
  const { recorder, writes, setNow } = setup("2026-12-08T15:00:00Z");
  await recorder.record(5);
  await recorder.record(7);
  assert.equal(recorder.cacheSize(), 2);
  setNow("2026-12-09T03:01:00Z");
  await recorder.record(5);
  assert.equal(recorder.cacheSize(), 1);
  assert.deepEqual(writes.at(-1), [5, "2026-12-09"]);
});

test("ignora ids inválidos", async () => {
  const { recorder, writes } = setup("2026-12-08T15:00:00Z");
  await recorder.record("abc");
  await recorder.record(0);
  await recorder.record(-3);
  assert.equal(writes.length, 0);
});

test("si la escritura falla no rechaza y reintenta en el próximo llamado", async () => {
  let calls = 0;
  const { recorder } = setup("2026-12-08T15:00:00Z", async () => {
    calls += 1;
    if (calls === 1) throw new Error("db caída");
  });
  await recorder.record(5); // no lanza
  await recorder.record(5);
  await recorder.record(5);
  assert.equal(calls, 2);
});
