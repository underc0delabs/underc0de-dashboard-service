'use strict';

/**
 * Vínculo cuenta de la app ↔ miembro del foro por id_member (ver src/modules/forumLink).
 * Una cuenta, un miembro. Compatible con Postgres 9.2 (índices únicos simples).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('ForumAccountLinks')) return;

    await queryInterface.createTable('ForumAccountLinks', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
      appUserId: { type: Sequelize.INTEGER, allowNull: false },
      forumMemberId: { type: Sequelize.INTEGER, allowNull: false },
      // date_registered del miembro (segundos): detecta un id reusado tras borrar al miembro.
      forumRegisteredAt: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      // backfill | login | panel
      linkedVia: { type: Sequelize.STRING(16), allowNull: false },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('ForumAccountLinks', ['appUserId'], {
      unique: true,
      name: 'forum_account_links_app_user_uq',
    });
    await queryInterface.addIndex('ForumAccountLinks', ['forumMemberId'], {
      unique: true,
      name: 'forum_account_links_member_uq',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('ForumAccountLinks');
  },
};
