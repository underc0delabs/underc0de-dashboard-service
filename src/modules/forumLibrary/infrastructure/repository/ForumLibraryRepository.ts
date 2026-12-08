import { Op } from "sequelize";
import SavedPostModel from "../models/SavedPostModel.js";
import FollowedTopicModel from "../models/FollowedTopicModel.js";
import UserModel from "../../../users/infrastructure/models/UserModel.js";
import { ForumTopicInput } from "../../core/domain/forumTopic.js";
import { FollowRowForReplies } from "../../core/domain/followedTopicReplies.js";

export type ForumLibraryKind = "saved" | "following";

export interface ForumLibraryItem {
  topicId: number;
  title: string;
  authorName: string | null;
  snapshot: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
  lastKnownReplyCount?: number;
}

export interface IForumLibraryRepository {
  list(kind: ForumLibraryKind, userId: number): Promise<ForumLibraryItem[]>;
  count(kind: ForumLibraryKind, userId: number): Promise<number>;
  exists(kind: ForumLibraryKind, userId: number, topicId: number): Promise<boolean>;
  upsert(kind: ForumLibraryKind, userId: number, input: ForumTopicInput): Promise<ForumLibraryItem>;
  remove(kind: ForumLibraryKind, userId: number, topicId: number): Promise<number>;
  getUserSkills(userId: number): Promise<string[]>;
  listFollowsForTopics(topicIds: number[]): Promise<FollowRowForReplies[]>;
  getFollowerUserIds(topicId: number): Promise<number[]>;
  acknowledgeReplies(topicId: number, replyCount: number): Promise<void>;
}

const modelFor = (kind: ForumLibraryKind): any =>
  kind === "saved" ? SavedPostModel : FollowedTopicModel;

const toItem = (row: any): ForumLibraryItem => {
  const json = row?.toJSON ? row.toJSON() : row;
  return {
    topicId: Number(json.topicId),
    title: json.title,
    authorName: json.authorName ?? null,
    snapshot: json.snapshot ?? null,
    createdAt: json.createdAt,
    updatedAt: json.updatedAt,
    ...(json.lastKnownReplyCount !== undefined
      ? { lastKnownReplyCount: Number(json.lastKnownReplyCount) }
      : {}),
  };
};

export const ForumLibraryRepository = (): IForumLibraryRepository => ({
  async list(kind, userId) {
    const rows = await modelFor(kind).findAll({
      where: { userId },
      order: [["createdAt", "DESC"]],
    });
    return rows.map(toItem);
  },

  async count(kind, userId) {
    return modelFor(kind).count({ where: { userId } });
  },

  async exists(kind, userId, topicId) {
    const row = await modelFor(kind).findOne({ where: { userId, topicId }, attributes: ["id"] });
    return Boolean(row);
  },

  async upsert(kind, userId, input) {
    const Model = modelFor(kind);
    const values: Record<string, unknown> = {
      title: input.title,
      authorName: input.authorName,
      snapshot: input.snapshot,
      updatedAt: new Date(),
    };
    const existing = await Model.findOne({ where: { userId, topicId: input.topicId } });
    if (existing) {
      // Re-seguir no reinicia el contador de respuestas avisadas.
      await existing.update(values);
      return toItem(existing);
    }
    const created = await Model.create({
      ...values,
      userId,
      topicId: input.topicId,
      createdAt: new Date(),
      ...(kind === "following"
        ? { lastKnownReplyCount: input.snapshot.replyCount ?? 0 }
        : {}),
    });
    return toItem(created);
  },

  async remove(kind, userId, topicId) {
    return modelFor(kind).destroy({ where: { userId, topicId } });
  },

  async getUserSkills(userId) {
    const user: any = await UserModel.findByPk(userId, { attributes: ["skills"] });
    let skills = user?.toJSON?.().skills ?? null;
    if (typeof skills === "string") {
      try {
        skills = JSON.parse(skills);
      } catch {
        skills = null;
      }
    }
    return Array.isArray(skills) ? skills.filter((s: unknown) => typeof s === "string") : [];
  },

  async listFollowsForTopics(topicIds) {
    if (topicIds.length === 0) return [];
    const rows = await FollowedTopicModel.findAll({
      where: { topicId: { [Op.in]: topicIds } },
      attributes: ["userId", "topicId", "lastKnownReplyCount"],
    });
    const follows = rows.map((r: any) => r.toJSON());
    const userIds = [...new Set(follows.map((f: any) => Number(f.userId)))];
    const users = userIds.length
      ? await UserModel.findAll({
          where: { id: { [Op.in]: userIds }, status: true },
          attributes: ["id", "username"],
        })
      : [];
    const usernames = new Map(
      users.map((u: any) => [Number(u.toJSON().id), String(u.toJSON().username ?? "")]),
    );
    return follows
      .filter((f: any) => usernames.has(Number(f.userId)))
      .map((f: any) => ({
        userId: Number(f.userId),
        topicId: Number(f.topicId),
        lastKnownReplyCount: Number(f.lastKnownReplyCount ?? 0),
        username: usernames.get(Number(f.userId)) || null,
      }));
  },

  async getFollowerUserIds(topicId) {
    const rows = await FollowedTopicModel.findAll({
      where: { topicId },
      attributes: ["userId"],
    });
    return rows.map((r: any) => Number(r.toJSON().userId));
  },

  async acknowledgeReplies(topicId, replyCount) {
    await FollowedTopicModel.update(
      { lastKnownReplyCount: replyCount, lastNotifiedAt: new Date(), updatedAt: new Date() },
      { where: { topicId, lastKnownReplyCount: { [Op.lt]: replyCount } } },
    );
  },
});
