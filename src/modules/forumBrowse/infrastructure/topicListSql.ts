/**
 * Piezas de SQL de los listados de temas (puras, para poder testearlas sin base).
 * Todo valor del usuario o del env va como parámetro (?); acá solo se arman
 * placeholders y nombres de tabla que vienen de la configuración del servidor.
 */

export interface SqlPart {
  sql: string;
  values: number[];
}

const positiveIds = (list: number[]) => [
  ...new Set(list.filter((n) => Number.isSafeInteger(n) && n > 0)),
];

/**
 * "Sin respuesta": el tema no tiene respuestas, o todas sus respuestas aprobadas
 * son de los bots (`botMemberIds`). Sin bots, solo `num_replies = 0`.
 *
 * El NOT EXISTS usa el índice (id_topic, id_msg) de messages y solo se evalúa para
 * los temas con respuestas (el OR corta antes con num_replies = 0).
 */
export const unansweredCondition = (
  messagesTable: string,
  botMemberIdsIn: number[],
): SqlPart => {
  const bots = positiveIds(botMemberIdsIn);
  if (!bots.length) return { sql: "t.num_replies = 0", values: [] };
  return {
    sql: `(t.num_replies = 0 OR NOT EXISTS (
            SELECT 1 FROM ${messagesTable} mr
             WHERE mr.id_topic = t.id_topic
               AND mr.id_msg <> t.id_first_msg
               AND mr.approved = 1
               AND mr.id_member NOT IN (${bots.map(() => "?").join(", ")})
          ))`,
    values: bots,
  };
};
