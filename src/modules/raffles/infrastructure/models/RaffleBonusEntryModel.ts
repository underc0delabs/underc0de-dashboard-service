import { sequelize } from "../../../../server/DbConnection.js";
import { DataTypes } from "sequelize";

export const RAFFLE_BONUS_REASON = {
  REFERRAL_INVITER: "referral_inviter",
  REFERRAL_INVITEE: "referral_invitee",
} as const;

/**
 * Entradas extra acreditadas a un usuario en un sorteo puntual (con motivo).
 * Perfil completo y PRO no se guardan acá: se evalúan al sortear.
 */
const RaffleBonusEntry = sequelize.define(
  "RaffleBonusEntry",
  {
    id: {
      allowNull: false,
      primaryKey: true,
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
    },
    raffleId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    reason: {
      type: DataTypes.STRING(40),
      allowNull: false,
    },
    entries: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 1,
    },
    referralId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
  },
  {
    tableName: "RaffleBonusEntries",
  },
);

export default RaffleBonusEntry;
