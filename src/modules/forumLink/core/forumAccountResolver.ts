import {
  AppUserCandidate,
  decideForumLink,
  ForumMember,
  LinkDecision,
  validMemberId,
} from "./forumLinkPolicy.js";
import type { IForumLinkRepository } from "../infrastructure/forumLinkRepository.js";

export interface ForumTokenIdentity {
  idMember: unknown;
  email: string;
  memberName: string;
}

export type ForumAccountResult =
  | { userId: string }
  | {
      userId: null;
      /** Hay una cuenta de la app con ese email (no es un alta nueva). */
      emailTaken: boolean;
      reason: string;
    };

export interface IForumAccountResolver {
  resolve(identity: ForumTokenIdentity, claimedUserId: string | null): Promise<ForumAccountResult>;
}

type UserLookup = {
  getById: (id: string) => Promise<any>;
  getOneByEmailIgnoreCase: (email: string) => Promise<any>;
  getOneByUsernameIgnoreCase?: (username: string, includePassword?: boolean) => Promise<any>;
};

export type ForumMemberLookup = (idMember: number) => Promise<ForumMember | null>;
/** true si algún miembro del foro DISTINTO de `excludeId` tiene ese username o email. */
export type OtherMemberLookup = (username: string, email: string, excludeId: number) => Promise<boolean>;

const toCandidate = (u: any): AppUserCandidate | null => {
  const id = Number(u?.id);
  if (!u || !Number.isSafeInteger(id) || id <= 0) return null;
  const created = u.createdAt instanceof Date ? u.createdAt.getTime() : Date.parse(String(u.createdAt ?? ""));
  return {
    id,
    username: typeof u.username === "string" ? u.username : null,
    email: typeof u.email === "string" ? u.email : null,
    status: typeof u.status === "boolean" ? u.status : null,
    createdAtMs: Number.isFinite(created) ? created : 0,
  };
};

const MEMBER_CACHE_MS = 5 * 60_000;
const MEMBER_CACHE_MAX = 5_000;
/** Resultado positivo por miembro: evita 3-4 consultas en cada pedido de la app. */
export const RESOLVED_CACHE_MS = 60_000;

/**
 * Resolvers vivos de este proceso, para olvidar un miembro cuando el panel vincula o
 * desvincula a mano. El backend corre en un solo proceso (PM2 fork, instances: 1);
 * con más procesos, los otros tardarían hasta RESOLVED_CACHE_MS / 5 min en enterarse.
 */
const liveResolvers = new Set<(memberId: number) => void>();

/** Olvida lo cacheado de ese id_member (datos del miembro y cuenta resuelta). */
export const forgetForumMember = (memberId: number): void => {
  for (const forget of liveResolvers) forget(memberId);
};

/**
 * Resuelve a qué cuenta de la app entra un token del foro (ver forumLinkPolicy.ts).
 * Crea el vínculo la primera vez. Los datos del miembro (nombre, email, fecha de alta)
 * salen de la base del foro, no del token.
 */
export const ForumAccountResolver = (deps: {
  users: UserLookup;
  links: IForumLinkRepository;
  findMember: ForumMemberLookup;
  otherMemberMatches: OtherMemberLookup;
  now?: () => number;
  log?: (msg: string) => void;
}): IForumAccountResolver => {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((m: string) => console.warn(m));
  const memberCache = new Map<number, { at: number; member: ForumMember | null }>();
  const resolvedCache = new Map<number, { at: number; userId: string }>();
  liveResolvers.add((id) => {
    memberCache.delete(id);
    resolvedCache.delete(id);
  });

  /** null = no existe; undefined = la base del foro no respondió (no se cachea). */
  const member = async (id: number): Promise<ForumMember | null | undefined> => {
    const hit = memberCache.get(id);
    if (hit && now() - hit.at < MEMBER_CACHE_MS) return hit.member;
    try {
      const m = await deps.findMember(id);
      if (memberCache.size >= MEMBER_CACHE_MAX) memberCache.clear();
      memberCache.set(id, { at: now(), member: m });
      return m;
    } catch (error) {
      log(`[ForumLink] base del foro no disponible: ${(error as Error)?.message ?? error}`);
      return undefined;
    }
  };

  const safe = async <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

  return {
    async resolve(identity, claimedUserId) {
      const memberId = validMemberId(identity.idMember);
      const fail = async (reason: string): Promise<ForumAccountResult> => {
        const emailUser = identity.email ? await safe(deps.users.getOneByEmailIgnoreCase(identity.email)) : null;
        return { userId: null, emailTaken: Boolean(emailUser), reason };
      };
      if (memberId === null) return fail("bad-member-id");
      const hit = resolvedCache.get(memberId);
      if (hit && now() - hit.at < RESOLVED_CACHE_MS) return { userId: hit.userId };

      const [memberLink, forumMember] = await Promise.all([deps.links.findByMember(memberId), member(memberId)]);

      let decision: LinkDecision;
      if (memberLink) {
        decision = decideForumLink({ memberId, member: forumMember, memberLink, candidates: [], linkOfUser: new Map() });
      } else {
        // Candidatas: la que pide la app, la del email y la del username (del foro).
        const name = forumMember?.memberName ?? "";
        const mail = forumMember?.email ?? "";
        const [claimed, byMail, byName] = await Promise.all([
          claimedUserId && /^\d{1,12}$/.test(claimedUserId) ? safe(deps.users.getById(claimedUserId)) : null,
          mail ? safe(deps.users.getOneByEmailIgnoreCase(mail)) : null,
          name && deps.users.getOneByUsernameIgnoreCase ? safe(deps.users.getOneByUsernameIgnoreCase(name)) : null,
        ]);
        const candidates = [claimed, byMail, byName]
          .map(toCandidate)
          .filter((c): c is AppUserCandidate => c !== null);
        const linkOfUser = await deps.links.findByUsers(candidates.map((c) => c.id));
        // Ambigüedad: otro miembro coincide con la cuenta por la otra clave. Si la base
        // no responde, se toma como ambigua (no se vincula a ciegas).
        const otherMemberMatches = new Set<number>();
        await Promise.all(
          candidates.map(async (c) => {
            const other = await deps
              .otherMemberMatches(c.username ?? "", c.email ?? "", memberId)
              .catch(() => true);
            if (other) otherMemberMatches.add(c.id);
          }),
        );
        decision = decideForumLink({
          memberId,
          member: forumMember,
          memberLink: null,
          candidates,
          linkOfUser,
          otherMemberMatches,
        });
        if (decision.kind === "link") {
          const created = await deps.links.create(
            { appUserId: decision.appUserId, forumMemberId: memberId, forumRegisteredAt: forumMember!.registeredAt },
            "login",
          );
          if (!created) {
            // Carrera: otro pedido vinculó primero. Se respeta lo que quedó guardado.
            const stored = await deps.links.findByMember(memberId);
            if (!stored || stored.appUserId !== decision.appUserId) return fail("link-race");
          }
          log(`[ForumLink] vinculado miembro ${memberId} -> cuenta ${decision.appUserId}`);
        }
      }

      if (decision.kind === "none") {
        if (decision.reason !== "no-candidate") {
          log(`[ForumLink] miembro ${memberId} sin cuenta: ${decision.reason}`);
        }
        return fail(decision.reason);
      }
      const user = await safe(deps.users.getById(String(decision.appUserId)));
      if (!user || user.status === false) return fail("inactive");
      if (resolvedCache.size >= MEMBER_CACHE_MAX) resolvedCache.clear();
      resolvedCache.set(memberId, { at: now(), userId: String(decision.appUserId) });
      return { userId: String(decision.appUserId) };
    },
  };
};
