import { sequelize } from "../../../../server/DbConnection.js";
import { DataTypes } from "sequelize";

const User = sequelize.define('User', {
    id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: DataTypes.INTEGER,
    },
    username: {
        type: DataTypes.STRING,
        allowNull: false,
        unique: true
    },
    name: {
        type: DataTypes.STRING,
        allowNull: false
    },
    lastname: {
        type: DataTypes.STRING,
        allowNull: true
    },
    phone: {
        type: DataTypes.STRING,
        allowNull: true
    },
    email: {
        type: DataTypes.STRING,
        allowNull: false,
        unique: true,
        validate: {
            isEmail: true
        }
    },
    idNumber: {
        type: DataTypes.STRING,
        allowNull: true
    },
    password: {
        type: DataTypes.STRING,
        allowNull: true
    },
    userType: {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    birthday: {
        type: DataTypes.DATE,
        allowNull: true
    },
    status: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true
    },
    fcmToken: {
        // TEXT: hay tokens de FCM de más de 255 caracteres (varchar(255) daba 500 al registrarlos).
        type: DataTypes.TEXT,
        allowNull: true
    },
    mpPayerId: {
        type: DataTypes.STRING,
        allowNull: true,
        unique: true,
    },
    mercadopago_email: {
        type: DataTypes.STRING,
        allowNull: true,
    },
    is_pro: {
        type: DataTypes.BOOLEAN,
        allowNull: true,
        defaultValue: false,
    },
    avatar: {
        type: DataTypes.STRING,
        allowNull: true,
    },
    country: {
        type: DataTypes.STRING,
        allowNull: true,
    },
    province: {
        type: DataTypes.STRING,
        allowNull: true,
    },
    // Perfil profesional (público): ver core/domain/professionalProfile.ts
    headline: {
        type: DataTypes.STRING(120),
        allowNull: true,
    },
    bio: {
        type: DataTypes.STRING(300),
        allowNull: true,
    },
    skills: {
        type: DataTypes.JSON,
        allowNull: true,
    },
    githubUrl: {
        type: DataTypes.STRING(255),
        allowNull: true,
    },
    linkedinUrl: {
        type: DataTypes.STRING(255),
        allowNull: true,
    },
    websiteUrl: {
        type: DataTypes.STRING(255),
        allowNull: true,
    },
    certifications: {
        type: DataTypes.JSON,
        allowNull: true,
    },
    shareCode: {
        type: DataTypes.STRING(64),
        allowNull: true,
        unique: true,
    },
    // Código personal de referidos (estable; shareCode es de Conexiones y se puede rotar).
    referralCode: {
        type: DataTypes.STRING(32),
        allowNull: true,
        unique: true,
    },
    createdAt: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW
    },
    updatedAt: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW
    }
})

export default User;