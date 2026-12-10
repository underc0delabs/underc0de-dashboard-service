'use strict';

/**
 * Login con Google / Apple: vínculo del `sub` del proveedor con el miembro del foro.
 * Compatible con Postgres 9.2 (índice único simple; sin ON CONFLICT).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('SocialIdentities')) return;

    await queryInterface.createTable('SocialIdentities', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
      provider: { type: Sequelize.STRING(10), allowNull: false },
      subject: { type: Sequelize.STRING(255), allowNull: false },
      forumMemberId: { type: Sequelize.INTEGER, allowNull: false },
      // date_registered del miembro (segundos): detecta un id reusado tras borrar al miembro.
      forumRegisteredAt: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      email: { type: Sequelize.STRING(254), allowNull: true },
      linkedVia: { type: Sequelize.STRING(10), allowNull: false },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      lastLoginAt: { type: Sequelize.DATE, allowNull: true },
    });
    await queryInterface.addIndex('SocialIdentities', ['provider', 'subject'], {
      unique: true,
      name: 'social_identities_provider_subject_uq',
    });
    await queryInterface.addIndex('SocialIdentities', ['forumMemberId'], {
      name: 'social_identities_member_idx',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('SocialIdentities');
  },
};
