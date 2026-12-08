import { DataTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";

/**
 * Tema del foro que un usuario sigue. `lastKnownReplyCount` es la cantidad de
 * respuestas ya avisadas (ver core/domain/followedTopicReplies.ts).
 */
const FollowedTopic = sequelize.define("FollowedTopic", {
  id: {
    allowNull: false,
    primaryKey: true,
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
  },
  userId: {
    type: DataTypes.INTEGER,
    allowNull: false,
  },
  topicId: {
    type: DataTypes.INTEGER,
    allowNull: false,
  },
  title: {
    type: DataTypes.STRING(255),
    allowNull: false,
  },
  authorName: {
    type: DataTypes.STRING(120),
    allowNull: true,
  },
  snapshot: {
    type: DataTypes.JSONB,
    allowNull: true,
  },
  lastKnownReplyCount: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  },
  lastNotifiedAt: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  createdAt: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW,
  },
  updatedAt: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW,
  },
});

export default FollowedTopic;
