import { sequelize } from "../../../../server/DbConnection.js";
import { DataTypes } from "sequelize";

const AdminUser = sequelize.define('AdminUser', {
    id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: DataTypes.INTEGER,
      },
    name:{
        type: DataTypes.STRING,
        allowNull: false
    },
    rol: {
        // Ver core/domain/adminRoles.ts. Gestion y GestionAdmin: migración 20261224100000; UcDay: 20261225100000.
        type: DataTypes.ENUM('Admin', 'Editor', 'Gestion', 'GestionAdmin', 'UcDay'),
        allowNull: false
    },
    email: {
        type: DataTypes.STRING,
        allowNull: false,
        unique: true,
        validate: {
            isEmail: true
        }
    },
    /** Nombre de usuario para entrar sin email (cuentas que vienen del sistema de gestión). Único sin distinguir mayúsculas. */
    username: {
        type: DataTypes.STRING(50),
        allowNull: true
    },
    /** usuarios.id del sistema de gestión en PHP (importación re-ejecutable). Nunca lo escribe la API. */
    gestionLegacyId: {
        type: DataTypes.INTEGER,
        allowNull: true
    },
    /**
     * Permisos (páginas del panel) separados por coma; ver core/domain/permissions.ts. NULL = la
     * plantilla de `rol`. Admin no los usa (tiene todo). Migración 20261225130000.
     */
    permisos: {
        type: DataTypes.TEXT,
        allowNull: true
    },
    /** Columna de antes: suma "ucday" a los permisos. Se guarda igual a la lista (la leen los importadores). */
    accesoUcday: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false
    },
    /** usuarios.id del backoffice de Underc0de Day en PHP (importación re-ejecutable). Nunca lo escribe la API. */
    ucdayLegacyId: {
        type: DataTypes.INTEGER,
        allowNull: true
    },
    password: {
        type: DataTypes.STRING,
        allowNull: false
    },
    createdAt: {
        type: DataTypes.DATE,
        allowNull: false
    },
    updatedAt: {
        type: DataTypes.DATE,
        allowNull: false
    },
    status:{
        type: DataTypes.BOOLEAN, 
        allowNull: false,
        defaultValue: true
    }
})

export default AdminUser;