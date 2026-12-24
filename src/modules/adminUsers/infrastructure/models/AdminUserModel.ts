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
        // Ver core/domain/adminRoles.ts. Gestion y GestionAdmin: migración 20261224100000.
        type: DataTypes.ENUM('Admin', 'Editor', 'Gestion', 'GestionAdmin'),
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