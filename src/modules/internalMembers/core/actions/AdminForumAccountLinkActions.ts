/**
 * Vínculo manual cuenta de la app ↔ miembro del foro desde el panel (solo rol Admin).
 * La validación es la misma del CLI (forumLink/core/manualForumLink.ts); acá se agrega
 * la transacción, la auditoría (AdminMemberAudits) y el olvido del cache del resolver.
 *
 * El vínculo de verdad es la tabla ForumAccountLinks (lo que usa el login con el token
 * del foro). InternalMembers.forumUserId (vínculo v1 del panel) se mantiene igual al
 * vínculo para que lo que lo lee (conexiones, credencial) no quede desfasado.
 */
import type { Transaction } from "sequelize";
import {
  checkManualLink,
  ForumLinkError,
  forumMemberView,
  ForumMemberView,
  loadMember,
  ManualLinkDeps,
  parseIds,
  validAppUserId,
} from "../../../forumLink/core/manualForumLink.js";
import type { IForumLinkRepository } from "../../../forumLink/infrastructure/forumLinkRepository.js";
import { validMemberId } from "../../../forumLink/core/forumLinkPolicy.js";
import { FORUM_STATUS } from "../domain/memberIntegrationStatuses.js";
import type { IInternalMemberRepository } from "../repository/IInternalMemberRepository.js";

export const ADMIN_LINKED_VIA = "admin";

export interface AdminForumLinkDeps extends ManualLinkDeps {
  links: IForumLinkRepository;
  internalMembers: IInternalMemberRepository;
  /** Ejecuta fn en una transacción (commit si resuelve, rollback si lanza). */
  inTransaction: <T>(fn: (t: Transaction) => Promise<T>) => Promise<T>;
  /** Olvida lo cacheado del resolver para ese id_member (forgetForumMember). */
  forget: (memberId: number) => void;
}

export interface ForumLinkStatus {
  appUserId: number;
  user: { id: number; username: string | null; status: boolean | null };
  link: null | {
    forumMemberId: number;
    linkedVia: string;
    createdAt: string | null;
    /** null si el miembro ya no existe o la base del foro no respondió (ver forumUnavailable). */
    member: ForumMemberView | null;
    forumUnavailable: boolean;
    /** El id_member existe pero con otra fecha de alta: el id se reusó (el login lo rechaza). */
    reusedMemberId: boolean;
  };
}

export interface ForumMemberPreview {
  member: ForumMemberView;
  /** Cuenta de la app a la que ya está vinculado ese miembro (null = libre). */
  linkedAppUserId: number | null;
}

const bodyMemberId = (body: unknown): unknown =>
  body && typeof body === "object" && !Array.isArray(body) ? (body as any).forumMemberId : undefined;

export const AdminForumAccountLinkActions = (deps: AdminForumLinkDeps) => {
  const requireUser = async (rawAppUserId: unknown) => {
    const appUserId = validAppUserId(rawAppUserId);
    if (appUserId === null) throw new ForumLinkError("bad-app-user-id");
    const user = await deps.findUser(appUserId);
    if (!user || Number(user.id) !== appUserId) throw new ForumLinkError("user-not-found");
    return { appUserId, user };
  };

  /** Pone InternalMembers.forumUserId igual al vínculo (o lo limpia). */
  const syncInternalMember = async (
    appUserId: number,
    forumMemberId: number | null,
    t: Transaction,
  ): Promise<{ internalMemberId: number | null; clearedLegacyAppUserId: number | null }> => {
    let clearedLegacyAppUserId: number | null = null;
    if (forumMemberId !== null) {
      // Un registro v1 viejo de OTRA cuenta con ese id del foro quedó desfasado: el
      // vínculo de verdad ahora dice otra cosa. Se limpia (y queda en la auditoría).
      const legacy = await deps.internalMembers.findByForumUserId(String(forumMemberId));
      if (legacy && Number(legacy.appUserId) !== appUserId) {
        clearedLegacyAppUserId = Number(legacy.appUserId);
        await deps.internalMembers.updateByAppUserId(
          clearedLegacyAppUserId,
          { forumUserId: null, forumEmail: null, forumStatus: FORUM_STATUS.NOT_LINKED },
          t,
        );
      }
    }
    let member = await deps.internalMembers.findByAppUserId(appUserId);
    if (!member) {
      if (forumMemberId === null) return { internalMemberId: null, clearedLegacyAppUserId };
      member = await deps.internalMembers.createForAppUserId(appUserId, t);
    }
    await deps.internalMembers.updateByAppUserId(
      appUserId,
      forumMemberId !== null
        ? {
            forumUserId: String(forumMemberId),
            forumEmail: null,
            forumStatus: FORUM_STATUS.LINKED,
            lastForumError: null,
          }
        : { forumUserId: null, forumEmail: null, forumStatus: FORUM_STATUS.NOT_LINKED },
      t,
    );
    return { internalMemberId: member?.id ?? null, clearedLegacyAppUserId };
  };

  /** Estado del vínculo de una cuenta (para el panel). */
  const status = async (rawAppUserId: unknown): Promise<ForumLinkStatus> => {
    const { appUserId, user } = await requireUser(rawAppUserId);
    const details = await deps.links.findDetailsByUser(appUserId);
    if (!details) return { appUserId, user: pickUser(user), link: null };
    let member: ForumMemberView | null = null;
    let forumUnavailable = false;
    let reusedMemberId = false;
    try {
      const m = await deps.findMember(details.forumMemberId);
      member = m ? forumMemberView(m) : null;
      reusedMemberId = Boolean(
        m &&
        details.forumRegisteredAt > 0 &&
        Number(m.registeredAt) > 0 &&
        Number(m.registeredAt) !== details.forumRegisteredAt,
      );
    } catch {
      forumUnavailable = true;
    }
    return {
      appUserId,
      user: pickUser(user),
      link: {
        forumMemberId: details.forumMemberId,
        linkedVia: details.linkedVia,
        createdAt: details.createdAt,
        member,
        forumUnavailable,
        reusedMemberId,
      },
    };
  };

  return {
    status,

    /** Datos de un miembro del foro por id_member, para confirmar antes de vincular. */
    async previewMember(rawMemberId: unknown): Promise<ForumMemberPreview> {
      const memberId = validMemberId(rawMemberId);
      if (memberId === null) throw new ForumLinkError("bad-member-id");
      const member = await loadMember(deps, memberId);
      const link = await deps.links.findByMember(memberId);
      return { member: forumMemberView(member), linkedAppUserId: link ? link.appUserId : null };
    },

    async link(rawAppUserId: unknown, body: unknown, adminUserId: number): Promise<ForumLinkStatus> {
      const { link } = await checkManualLink(deps, rawAppUserId, bodyMemberId(body));
      await deps.inTransaction(async (t) => {
        const created = await deps.links.create(link, ADMIN_LINKED_VIA, t);
        // Índice único: otro pedido vinculó la cuenta o el miembro entre el chequeo y acá.
        if (!created) throw new ForumLinkError("link-changed");
        const { internalMemberId, clearedLegacyAppUserId } = await syncInternalMember(
          link.appUserId,
          link.forumMemberId,
          t,
        );
        await deps.internalMembers.appendAudit(
          {
            internalMemberId,
            adminUserId,
            action: "forum_account_link",
            payloadJson: {
              appUserId: link.appUserId,
              forumMemberId: link.forumMemberId,
              forumRegisteredAt: link.forumRegisteredAt,
              linkedVia: ADMIN_LINKED_VIA,
              ...(clearedLegacyAppUserId !== null ? { clearedLegacyAppUserId } : {}),
            },
          },
          t,
        );
      });
      deps.forget(link.forumMemberId);
      return status(link.appUserId);
    },

    /**
     * Desvincula. El body trae el forumMemberId que el admin está viendo: si el vínculo
     * cambió mientras tanto no se borra otro distinto.
     */
    async unlink(rawAppUserId: unknown, body: unknown, adminUserId: number): Promise<ForumLinkStatus> {
      const { appUserId, memberId } = parseIds(rawAppUserId, bodyMemberId(body));
      await requireUser(appUserId);
      const current = (await deps.links.findByUsers([appUserId])).get(appUserId);
      if (!current) throw new ForumLinkError("not-linked");
      if (current.forumMemberId !== memberId) throw new ForumLinkError("link-changed");
      await deps.inTransaction(async (t) => {
        const removed = await deps.links.remove(appUserId, memberId, t);
        if (!removed) throw new ForumLinkError("link-changed");
        const legacy = await deps.internalMembers.findByAppUserId(appUserId);
        let internalMemberId = legacy?.id ?? null;
        if (legacy && legacy.forumUserId === String(memberId)) {
          internalMemberId = (await syncInternalMember(appUserId, null, t)).internalMemberId;
        }
        await deps.internalMembers.appendAudit(
          {
            internalMemberId,
            adminUserId,
            action: "forum_account_unlink",
            payloadJson: {
              appUserId,
              forumMemberId: memberId,
              forumRegisteredAt: current.forumRegisteredAt,
            },
          },
          t,
        );
      });
      deps.forget(memberId);
      return status(appUserId);
    },
  };
};

const pickUser = (u: { id: number; username: string | null; status: boolean | null }) => ({
  id: Number(u.id),
  username: u.username ?? null,
  status: u.status ?? null,
});

export type IAdminForumAccountLinkActions = ReturnType<typeof AdminForumAccountLinkActions>;
