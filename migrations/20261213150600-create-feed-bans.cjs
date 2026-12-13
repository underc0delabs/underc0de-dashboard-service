'use strict';

/**
 * FeedBans: suspensiones del feed. until null = indefinida; liftedAt marca que se levantó.
 * Vigente = liftedAt null y (until null o futuro). createdBy es el admin del panel.
 * Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (await queryInterface.tableExists('FeedBans')) return;
    await queryInterface.createTable('FeedBans', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      until: { type: Sequelize.DATE, allowNull: true },
      reason: { type: Sequelize.TEXT, allowNull: false },
      createdBy: { type: Sequelize.INTEGER, allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false },
      liftedAt: { type: Sequelize.DATE, allowNull: true },
    });
    await queryInterface.addIndex('FeedBans', ['userId', 'liftedAt'], { name: 'feed_bans_user_lifted_idx' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FeedBans');
  },
};
