import { sequelize } from "../../../../server/DbConnection.js";
import { DataTypes } from "sequelize";
import AdminUser from "../../../adminUsers/infrastructure/models/AdminUserModel.js";

const PushNotification = sequelize.define('PushNotification', {
    id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: DataTypes.INTEGER,
    },
    title: {
        type: DataTypes.STRING,
        allowNull: false
    },
    message: {
        type: DataTypes.TEXT,
        allowNull: false
    },
    /** all | pro | free | users (nuevas) — todos | usersPro | normalUsers (panel viejo). */
    audience: {
        type: DataTypes.STRING,
        allowNull: false,
        validate: {
            isIn: [['all', 'pro', 'free', 'users', 'todos', 'usersPro', 'normalUsers', 'usuarioEspecifico']]
        }
    },
    audienceUserIds: {
        type: DataTypes.JSONB,
        allowNull: true
    },
    status: {
        type: DataTypes.STRING,
        allowNull: false,
        defaultValue: 'draft',
        validate: {
            isIn: [['draft', 'sending', 'sent', 'partial', 'failed', 'inbox_only', 'no_recipients']]
        }
    },
    type: {
        type: DataTypes.STRING(40),
        allowNull: false,
        defaultValue: 'generic'
    },
    targetId: {
        type: DataTypes.STRING(100),
        allowNull: true
    },
    /** manual (panel) | auto (disparadores). */
    source: {
        type: DataTypes.STRING(20),
        allowNull: false,
        defaultValue: 'manual'
    },
    /** Marca única de los envíos automáticos, para no duplicarlos. */
    dedupeKey: {
        type: DataTypes.STRING(200),
        allowNull: true,
        unique: true
    },
    recipientCount: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0
    },
    pushSentCount: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0
    },
    pushFailedCount: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0
    },
    invalidTokensRemoved: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0
    },
    createdBy: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: {
            model: AdminUser,
            key: 'id'
        }
    },
    modifiedBy: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: {
            model: AdminUser,
            key: 'id'
        }
    },
    createdAt: {
        type: DataTypes.DATE,
        allowNull: false
    },
    updatedAt: {
        type: DataTypes.DATE,
        allowNull: false
    }
})

PushNotification.belongsTo(AdminUser, { foreignKey: 'createdBy', as: 'creator' });
PushNotification.belongsTo(AdminUser, { foreignKey: 'modifiedBy', as: 'modifier' });

export default PushNotification;

