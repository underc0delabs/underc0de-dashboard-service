import axios from "axios";
import configs from "../../../configs.js";

/**
 * Escrituras de PMs en el foro, vía api-foro (acciones pm_send y pm_mark_read, que
 * solo aceptan la clave del servidor en X-Api-Key). El backend nunca escribe en la
 * base del foro.
 */

export type PmSendResult =
  | { ok: true; pmId: number; msgtime: number }
  | { ok: false; reason: "ignored" | "forbidden" | "failed"; status?: number };

export interface IForumPmApi {
  isConfigured(): boolean;
  send(input: { fromMember: number; toMember: number; subject: string; body: string }): Promise<PmSendResult>;
  markRead(input: { member: number; fromMember: number }): Promise<boolean>;
}

const serverKey = () => process.env.FORUM_API_SERVER_KEY?.trim() ?? "";

const post = async (action: string, body: Record<string, unknown>, timeout: number) =>
  axios.post(`${configs.forum_api_url}?action=${action}`, body, {
    timeout,
    validateStatus: () => true,
    // Sin redirecciones: la clave no debe viajar a otro host.
    maxRedirects: 0,
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Api-Key": serverKey(),
    },
  });

export const ForumPmApi = (): IForumPmApi => ({
  isConfigured: () => serverKey() !== "",

  async send({ fromMember, toMember, subject, body }) {
    if (!serverKey()) return { ok: false, reason: "failed" };
    const res = await post(
      "pm_send",
      { from_member: fromMember, to_member: toMember, subject, body },
      15_000,
    );
    const data = res.data && typeof res.data === "object" ? (res.data as Record<string, unknown>) : null;
    if (res.status >= 200 && res.status < 300 && data && data.error === false) {
      const pmId = Number(data.id_pm);
      const msgtime = Number(data.msgtime);
      if (Number.isSafeInteger(pmId) && pmId > 0) {
        return { ok: true, pmId, msgtime: Number.isFinite(msgtime) && msgtime > 0 ? msgtime : Math.floor(Date.now() / 1000) };
      }
    }
    if (data && data.code === "ignored") return { ok: false, reason: "ignored", status: res.status };
    if (data && data.code === "forbidden") return { ok: false, reason: "forbidden", status: res.status };
    return { ok: false, reason: "failed", status: res.status };
  },

  async markRead({ member, fromMember }) {
    if (!serverKey()) return false;
    const res = await post("pm_mark_read", { member, from_member: fromMember }, 5_000);
    const data = res.data && typeof res.data === "object" ? (res.data as Record<string, unknown>) : null;
    return res.status >= 200 && res.status < 300 && Boolean(data) && data!.error === false;
  },
});
