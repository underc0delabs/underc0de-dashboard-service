import { DataTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";

export const WalletPassModel = sequelize.define("WalletPass", {
  id: {
    allowNull: false,
    autoIncrement: true,
    primaryKey: true,
    type: DataTypes.INTEGER,
  },
  userId: { type: DataTypes.INTEGER, allowNull: false, unique: true },
  serialNumber: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  authenticationToken: { type: DataTypes.STRING(64), allowNull: false },
  fingerprint: { type: DataTypes.STRING(64), allowNull: true },
  passUpdatedAt: { type: DataTypes.DATE, allowNull: false },
  downloadTokenHash: { type: DataTypes.STRING(64), allowNull: true },
  downloadTokenExpiresAt: { type: DataTypes.DATE, allowNull: true },
  googleObjectIssued: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
});

export const WalletDeviceRegistrationModel = sequelize.define("WalletDeviceRegistration", {
  id: {
    allowNull: false,
    primaryKey: true,
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
  },
  deviceLibraryIdentifier: { type: DataTypes.STRING(128), allowNull: false },
  pushToken: { type: DataTypes.STRING(256), allowNull: false },
  passTypeIdentifier: { type: DataTypes.STRING(255), allowNull: false },
  serialNumber: { type: DataTypes.STRING(64), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
});
