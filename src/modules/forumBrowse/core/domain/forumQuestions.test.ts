import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { botMemberIds, parseIdList, questionsBoardIds } from "./forumQuestions.js";
import { unansweredCondition } from "../../infrastructure/topicListSql.js";

describe("forumQuestions - ids por env", () => {
  it("defaults: sección 121 y bot 180758", () => {
    assert.deepEqual(questionsBoardIds({}), [121]);
    assert.deepEqual(botMemberIds({}), [180758]);
  });

  it("parsea listas, descarta basura y repetidos; sin nada válido usa el default", () => {
    assert.deepEqual(parseIdList(" 121, 122 ,121", [1]), [121, 122]);
    assert.deepEqual(parseIdList("121; DROP TABLE x,abc,-5,0,1.5,12e3,7", [1]), [7]);
    assert.deepEqual(parseIdList("", [1]), [1]);
    assert.deepEqual(parseIdList("x,y", [9]), [9]);
    assert.deepEqual(parseIdList(undefined, [9]), [9]);
    assert.deepEqual(questionsBoardIds({ FORUM_QUESTIONS_BOARD_IDS: "5,6" }), [5, 6]);
    assert.deepEqual(botMemberIds({ FORUM_BOT_MEMBER_IDS: "1,2" }), [1, 2]);
    assert.equal(parseIdList(Array.from({ length: 80 }, (_, i) => i + 1).join(","), [1]).length, 50);
  });
});

describe("forumQuestions - condición SQL de 'sin respuesta'", () => {
  it("sin respuestas, o todas las respuestas aprobadas son de bots; ids como parámetros", () => {
    const part = unansweredCondition("`smf_messages`", [180758, 42, 180758, -1, 0]);
    assert.deepEqual(part.values, [180758, 42]);
    const sql = part.sql.replace(/\s+/g, " ");
    assert.match(sql, /^\(t\.num_replies = 0 OR NOT EXISTS \( SELECT 1 FROM `smf_messages` mr/);
    assert.match(sql, /mr\.id_topic = t\.id_topic/);
    assert.match(sql, /mr\.id_msg <> t\.id_first_msg/);
    assert.match(sql, /mr\.approved = 1/);
    assert.match(sql, /mr\.id_member NOT IN \(\?, \?\) \)\)$/);
    assert.ok(!sql.includes("180758"), "los ids no van concatenados");
  });

  it("sin bots configurados: solo num_replies = 0", () => {
    assert.deepEqual(unansweredCondition("m", []), { sql: "t.num_replies = 0", values: [] });
  });
});
