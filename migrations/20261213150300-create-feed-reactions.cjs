'use strict';

/**
 * FeedReactions: una reacción por persona y publicación (único postId+userId).
 * reaction: up | fire | wow | ok. Sin ON CONFLICT: la app hace select y luego insert o
 * update, y si salta el único, update. Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (await queryInterface.tableExists('FeedReactions')) return;
    await queryInterface.createTable('FeedReactions', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
      postId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'FeedPosts', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      reaction: { type: Sequelize.STRING(8), allowNull: false },
      createdAt: { type: Sequelize.DATE, allowNull: false },
    });
    await queryInterface.addIndex('FeedReactions', ['postId', 'userId'], { unique: true, name: 'feed_reactions_post_user_uq' });
    await queryInterface.addIndex('FeedReactions', ['userId'], { name: 'feed_reactions_user_idx' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FeedReactions');
  },
};
