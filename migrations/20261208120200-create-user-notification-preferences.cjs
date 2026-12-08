'use strict';

/**
 * Preferencias de notificaciones por categoría. Sin fila = todo activado.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (await queryInterface.tableExists('UserNotificationPreferences')) {
      return;
    }
    const flag = {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    };
    await queryInterface.createTable('UserNotificationPreferences', {
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        primaryKey: true,
        references: { model: 'Users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      raffles: flag,
      benefits: flag,
      events: flag,
      forum: flag,
      createdAt: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.fn('NOW'),
      },
      updatedAt: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.fn('NOW'),
      },
    });
  },

  async down(queryInterface) {
    if (await queryInterface.tableExists('UserNotificationPreferences')) {
      await queryInterface.dropTable('UserNotificationPreferences');
    }
  },
};
