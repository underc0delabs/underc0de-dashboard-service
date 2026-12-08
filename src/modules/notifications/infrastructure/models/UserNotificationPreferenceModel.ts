import { DataTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";

const flag = { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true };

/** Preferencias por categoría. Sin fila = todo activado. */
const UserNotificationPreference = sequelize.define(
  "UserNotificationPreference",
  {
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      primaryKey: true,
    },
    raffles: flag,
    benefits: flag,
    events: flag,
    forum: flag,
  },
  { tableName: "UserNotificationPreferences" },
);

export default UserNotificationPreference;
