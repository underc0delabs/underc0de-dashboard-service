import { DataTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";

/** Tema del foro guardado por un usuario (favoritos). El foro es externo: se guarda una foto del tema. */
const SavedPost = sequelize.define("SavedPost", {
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

export default SavedPost;
