'use strict';

/**
 * Registro de cada cambio que la sincronización hace en el grupo "Underc0de PRO" del
 * foro, con el estado anterior de la cuenta (para auditar y poder revertir).
 * Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('ForumProGroupChanges', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      idMember: { type: Sequelize.INTEGER, allowNull: false },
      memberName: { type: Sequelize.STRING(255), allowNull: false },
      action: { type: Sequelize.STRING(10), allowNull: false },
      appUserId: { type: Sequelize.INTEGER, allowNull: true },
      beforeIdGroup: { type: Sequelize.INTEGER, allowNull: false },
      beforeAdditionalGroups: { type: Sequelize.TEXT, allowNull: false, defaultValue: '' },
      afterIdGroup: { type: Sequelize.INTEGER, allowNull: false },
      afterAdditionalGroups: { type: Sequelize.TEXT, allowNull: false, defaultValue: '' },
      applied: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('ForumProGroupChanges', ['idMember']);
    await queryInterface.addIndex('ForumProGroupChanges', ['createdAt']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('ForumProGroupChanges');
  },
};
