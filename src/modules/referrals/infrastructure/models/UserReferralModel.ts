import { sequelize } from "../../../../server/DbConnection.js";
import { DataTypes } from "sequelize";

/** Quién invitó a quién. inviteeId es único: un invitador por cuenta. */
const UserReferral = sequelize.define(
  "UserReferral",
  {
    id: {
      allowNull: false,
      primaryKey: true,
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
    },
    inviterId: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    inviteeId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      unique: true,
    },
    code: {
      type: DataTypes.STRING(32),
      allowNull: false,
    },
    /** Canal de la invitación (ver REFERRAL_CHANNELS); null = sin dato. */
    channel: {
      type: DataTypes.STRING(16),
      allowNull: true,
    },
  },
  {
    tableName: "UserReferrals",
  },
);

export default UserReferral;
