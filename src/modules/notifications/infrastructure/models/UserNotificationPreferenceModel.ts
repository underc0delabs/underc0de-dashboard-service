import { DataTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";

// Una definición nueva por columna: Sequelize modifica el objeto del atributo
// (le agrega `field`), así que compartirlo hacía que las 4 apuntaran a "raffles".
const flag = () => ({ type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true });

/** Preferencias por categoría. Sin fila = todo activado. */
const UserNotificationPreference = sequelize.define(
  "UserNotificationPreference",
  {
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      primaryKey: true,
    },
    raffles: flag(),
    benefits: flag(),
    events: flag(),
    forum: flag(),
  },
  { tableName: "UserNotificationPreferences" },
);

export default UserNotificationPreference;
