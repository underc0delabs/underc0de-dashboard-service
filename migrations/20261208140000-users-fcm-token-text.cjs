'use strict';

/**
 * Users.fcmToken pasa de varchar(255) a TEXT: algunos tokens de FCM superan los
 * 255 caracteres y POST /users/fcm-token devolvía 500 ("valor demasiado largo").
 * Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.changeColumn('Users', 'fcmToken', {
      type: Sequelize.TEXT,
      allowNull: true,
    });
  },

  async down(queryInterface, Sequelize) {
    // Los tokens de más de 255 caracteres se pierden al volver atrás.
    await queryInterface.sequelize.query(
      `UPDATE "Users" SET "fcmToken" = NULL WHERE length("fcmToken") > 255`,
    );
    await queryInterface.changeColumn('Users', 'fcmToken', {
      type: Sequelize.STRING,
      allowNull: true,
    });
  },
};
