import { DataTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";

/**
 * Gestión interna: staff, áreas y su relación (migración 20261224100100).
 * legacyId = id en el sistema viejo (PHP/MySQL); solo lo escribe la importación.
 */
export const GestionStaff = sequelize.define(
  "GestionStaff",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
    nombreApellido: { type: DataTypes.STRING(150), allowNull: false },
    telefono: { type: DataTypes.STRING(50), allowNull: false },
    email: { type: DataTypes.STRING(150), allowNull: true },
    fechaNacimiento: { type: DataTypes.DATEONLY, allowNull: true },
    estado: { type: DataTypes.STRING(10), allowNull: false, defaultValue: "activo" },
    legacyId: { type: DataTypes.INTEGER, allowNull: true },
    // Cuenta de la app (Users) de esta persona (migración 20261226100000). Solo la cambia PUT .../miembro.
    usuarioId: { type: DataTypes.INTEGER, allowNull: true },
  },
  { tableName: "GestionStaff", timestamps: true },
);

export const GestionArea = sequelize.define(
  "GestionArea",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
    nombre: { type: DataTypes.STRING(100), allowNull: false },
    encargadoId: { type: DataTypes.INTEGER, allowNull: true },
    legacyId: { type: DataTypes.INTEGER, allowNull: true },
  },
  { tableName: "GestionAreas", timestamps: true },
);

export const GestionStaffArea = sequelize.define(
  "GestionStaffArea",
  {
    staffId: { type: DataTypes.INTEGER, primaryKey: true, allowNull: false },
    areaId: { type: DataTypes.INTEGER, primaryKey: true, allowNull: false },
  },
  { tableName: "GestionStaffAreas", timestamps: true, updatedAt: false },
);
