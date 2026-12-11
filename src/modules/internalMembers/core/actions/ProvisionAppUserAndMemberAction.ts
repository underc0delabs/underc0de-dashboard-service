import crypto from "crypto";
import { Transaction } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";
import UserModel from "../../../users/infrastructure/models/UserModel.js";
import { IHashService } from "../../../users/core/services/IHashService.js";
import { IInternalMemberRepository } from "../repository/IInternalMemberRepository.js";
import { parseUserBirthday } from "../helpers/parseUserBirthday.js";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import type { ForumMember } from "../../../forumLink/core/forumLinkPolicy.js";
import { forumMemberView, ForumMemberView } from "../../../forumLink/core/manualForumLink.js";

/**
 * Miembros del foro con ese username o email (solo para avisar; nunca para vincular:
 * el foro no verifica el email). Lanza si la base del foro no responde.
 */
export type ForumDuplicateLookup = (username: string, email: string) => Promise<ForumMember[]>;

export interface ForumDuplicateCheck {
  /** false si no se pudo consultar la base del foro. */
  checked: boolean;
  matches: ForumMemberView[];
}

/**
 * El username o el email ya existen en el foro (o no se pudo consultar): el alta
 * necesita confirmForumDuplicate: true. No se vincula nada automáticamente.
 */
export class ForumDuplicateException extends CodedError {
  constructor(public readonly forumCheck: ForumDuplicateCheck) {
    super(
      ERROR_CODES.ADM_FORUM_DUPLICATE,
      forumCheck.checked
        ? "El usuario o el email ya existen en el foro. Revisá los miembros que coinciden y confirmá el alta."
        : "No se pudo consultar el foro para ver si el usuario o el email ya existen. Confirmá el alta.",
      409,
      "ForumDuplicateException"
    );
  }
}

const runForumCheck = async (
  lookup: ForumDuplicateLookup | undefined,
  username: string,
  email: string
): Promise<ForumDuplicateCheck> => {
  if (!lookup) return { checked: false, matches: [] };
  try {
    const rows = await lookup(username, email);
    return { checked: true, matches: rows.slice(0, 10).map(forumMemberView) };
  } catch {
    return { checked: false, matches: [] };
  }
};

export type ProvisionBody = {
  username: string;
  name: string;
  lastname?: string;
  email: string;
  phone?: string;
  idNumber?: string;
  userType?: number;
  status?: boolean;
  birthday?: string | Date;
  password?: string;
  /** true para crear la cuenta aunque el username o el email ya existan en el foro. */
  confirmForumDuplicate?: boolean;
};

export interface IProvisionAppUserAndMemberAction {
  execute: (
    body: ProvisionBody,
    adminUserId: number
  ) => Promise<{
    user: Record<string, unknown>;
    internalMember: unknown;
    forumCheck: ForumDuplicateCheck;
  }>;
}

export const ProvisionAppUserAndMemberAction = (
  hashService: IHashService,
  internalMemberRepository: IInternalMemberRepository,
  findForumDuplicates?: ForumDuplicateLookup
): IProvisionAppUserAndMemberAction => ({
  async execute(body, adminUserId) {
    const username = body.username?.trim();
    const name = body.name?.trim();
    const email = body.email?.trim()?.toLowerCase();
    if (!username || !name || !email) {
      throw new Error("username, name y email son obligatorios");
    }

    // Coincidencias en el foro: se avisa y se pide confirmación explícita. Nunca se
    // vincula por username o email (solo a mano, por id_member: POST .../forum-link).
    const forumCheck = await runForumCheck(findForumDuplicates, username, email);
    const needsConfirm = !forumCheck.checked || forumCheck.matches.length > 0;
    if (needsConfirm && body.confirmForumDuplicate !== true) {
      throw new ForumDuplicateException(forumCheck);
    }

    const birthday = parseUserBirthday(body.birthday);
    const password = hashService.hash(
      body.password?.trim() ||
        crypto.randomBytes(32).toString("hex")
    );

    const t: Transaction = await sequelize.transaction();
    try {
      const created = await UserModel.create(
        {
          username,
          name,
          lastname: body.lastname ?? "",
          phone: body.phone ?? "",
          email,
          idNumber: body.idNumber ?? "",
          userType: body.userType ?? 0,
          status: body.status ?? true,
          birthday,
          password,
          is_pro: false,
        },
        { transaction: t }
      );
      const userJson = created.toJSON() as Record<string, unknown>;
      const appUserId = userJson.id as number;
      const member = await internalMemberRepository.createForAppUserId(
        appUserId,
        t
      );
      await internalMemberRepository.appendAudit(
        {
          internalMemberId: member.id,
          adminUserId,
          action: "provision_app_user_and_member",
          payloadJson: {
            appUserId,
            email,
            ...(needsConfirm
              ? {
                  forumDuplicateConfirmed: true,
                  forumChecked: forumCheck.checked,
                  forumMatchIds: forumCheck.matches.map((m) => m.idMember),
                }
              : {}),
          },
        },
        t
      );
      await t.commit();
      delete userJson.password;
      return { user: userJson, internalMember: member, forumCheck };
    } catch (e) {
      await t.rollback();
      throw e;
    }
  },
});
