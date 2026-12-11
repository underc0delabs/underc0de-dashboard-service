import { Op } from "sequelize";
import UserModel from "../../../users/infrastructure/models/UserModel.js";
import UserReferral from "../models/UserReferralModel.js";
import { generateReferralCode } from "../../core/referralPolicy.js";

export type ReferralUserRow = {
  id: number;
  status: boolean;
  createdAt: Date | string | null;
  referralCode: string | null;
};

export type InviteeRow = {
  referralId: string;
  joinedAt: Date;
  user: {
    id: number;
    name: string | null;
    lastname: string | null;
    username: string | null;
    avatar: string | null;
  } | null;
};

const USER_ATTRS = ["id", "status", "createdAt", "referralCode"];

const toUserRow = (row: unknown): ReferralUserRow | null => {
  if (!row) return null;
  const json = (row as { toJSON: () => ReferralUserRow }).toJSON();
  return {
    id: Number(json.id),
    status: Boolean(json.status),
    createdAt: json.createdAt ?? null,
    referralCode: json.referralCode ?? null,
  };
};

const isUniqueViolation = (error: unknown): boolean =>
  (error as { name?: string })?.name === "SequelizeUniqueConstraintError";

export const ReferralRepository = () => ({
  async findUserById(userId: number): Promise<ReferralUserRow | null> {
    return toUserRow(
      await UserModel.findByPk(userId, { attributes: USER_ATTRS }),
    );
  },

  async findUserByReferralCode(code: string): Promise<ReferralUserRow | null> {
    return toUserRow(
      await UserModel.findOne({
        where: { referralCode: code },
        attributes: USER_ATTRS,
      }),
    );
  },

  /** Devuelve el código del usuario y lo crea si todavía no tiene. */
  async ensureReferralCode(userId: number): Promise<string> {
    const user = await this.findUserById(userId);
    if (!user) {
      throw new Error("Usuario no encontrado");
    }
    if (user.referralCode) {
      return user.referralCode;
    }
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = generateReferralCode();
      try {
        // Solo si sigue sin código: dos pedidos a la vez no se pisan.
        const [affected] = await UserModel.update(
          { referralCode: candidate },
          { where: { id: userId, referralCode: { [Op.is]: null } } },
        );
        if (affected > 0) {
          return candidate;
        }
        const fresh = await this.findUserById(userId);
        if (fresh?.referralCode) {
          return fresh.referralCode;
        }
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new Error("No se pudo generar un código de invitación único");
  },

  /**
   * Datos públicos del dueño de un código para la página de invitación: solo
   * el usuario del foro (público) y si es PRO. Nada de nombre, email ni avatar.
   */
  async findPublicInviterByCode(
    code: string,
  ): Promise<{ username: string; isPro: boolean } | null> {
    const row = await UserModel.findOne({
      where: { referralCode: code, status: true },
      attributes: ["username", "is_pro"],
    });
    if (!row) return null;
    const json = row.toJSON() as { username?: string | null; is_pro?: boolean | null };
    const username = String(json.username ?? "").trim();
    return username ? { username, isPro: Boolean(json.is_pro) } : null;
  },

  /** Invitados que sumó el invitador desde `since` (tope diario anti-abuso). */
  async countInviteesSince(inviterId: number, since: Date): Promise<number> {
    return UserReferral.count({
      where: { inviterId, createdAt: { [Op.gte]: since } },
    });
  },

  async hasInviter(inviteeId: number): Promise<boolean> {
    const count = await UserReferral.count({ where: { inviteeId } });
    return count > 0;
  },

  /** Crea el vínculo; devuelve null si la cuenta ya tenía invitador (índice único). */
  async createReferral(data: {
    inviterId: number;
    inviteeId: number;
    code: string;
    channel: string | null;
  }): Promise<{ id: string } | null> {
    try {
      const row = await UserReferral.create(data);
      return { id: String(row.get("id")) };
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  },

  async countInvitees(inviterId: number): Promise<number> {
    return UserReferral.count({ where: { inviterId } });
  },

  async listInvitees(inviterId: number, limit = 200): Promise<InviteeRow[]> {
    const rows = await UserReferral.findAll({
      where: { inviterId },
      include: [
        {
          model: UserModel,
          as: "invitee",
          attributes: ["id", "name", "lastname", "username", "avatar"],
          required: false,
        },
      ],
      order: [["createdAt", "DESC"]],
      limit,
    });
    return rows.map(row => {
      const json = row.toJSON() as {
        id: string;
        createdAt: Date;
        invitee?: InviteeRow["user"];
      };
      return {
        referralId: json.id,
        joinedAt: json.createdAt,
        user: json.invitee ?? null,
      };
    });
  },
});

export type IReferralRepository = ReturnType<typeof ReferralRepository>;
