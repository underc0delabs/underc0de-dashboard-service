import assert from "node:assert/strict";
import test from "node:test";
import { enrichForumListItems, mergePosterTime } from "./forumTimestampEnricher.js";

test("mergePosterTime keeps existing poster_time", () => {
  const item = { id_topic: 1, poster_time: 1719950000 };
  const merged = mergePosterTime(item, 1700000000);
  assert.equal(merged.poster_time, 1719950000);
});

test("mergePosterTime uses fallback when poster_time is missing", () => {
  const item = { id_topic: 1 };
  const merged = mergePosterTime(item, 1719950000);
  assert.equal(merged.poster_time, 1719950000);
});

test("mergePosterTime leaves item unchanged without fallback", () => {
  const item = { id_topic: 1 };
  const merged = mergePosterTime(item, null);
  assert.equal(merged.poster_time, undefined);
});

test("si la base del foro no responde, el listado sale igual sin fechas extra", async () => {
  process.env.FORUM_DB_HOST = "127.0.0.1";
  process.env.FORUM_DB_PORT = "1"; // nada escucha ahí: conexión rechazada
  process.env.FORUM_DB_USER = "x";
  process.env.FORUM_DB_NAME = "x";
  try {
    const items = [{ id_topic: 5, subject: "hola" }];
    const out = await enrichForumListItems(items);
    assert.deepEqual(out, items);
  } finally {
    for (const k of ["FORUM_DB_HOST", "FORUM_DB_PORT", "FORUM_DB_USER", "FORUM_DB_NAME"]) delete process.env[k];
  }
});
