'use strict';

/**
 * FeedComments: comentarios con un solo nivel de respuesta (parentCommentId apunta
 * siempre a uno de primer nivel). status igual que FeedPosts. Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (await queryInterface.tableExists('FeedComments')) return;
    await queryInterface.createTable('FeedComments', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
      postId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'FeedPosts', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      authorUserId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      parentCommentId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'FeedComments', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      body: { type: Sequelize.TEXT, allowNull: false },
      status: { type: Sequelize.STRING(16), allowNull: false, defaultValue: 'visible' },
      editedAt: { type: Sequelize.DATE, allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false },
      updatedAt: { type: Sequelize.DATE, allowNull: false },
    });
    await queryInterface.addIndex('FeedComments', ['postId', 'parentCommentId', 'createdAt'], { name: 'feed_comments_post_parent_created_idx' });
    await queryInterface.addIndex('FeedComments', ['parentCommentId', 'createdAt'], { name: 'feed_comments_parent_created_idx' });
    await queryInterface.addIndex('FeedComments', ['authorUserId'], { name: 'feed_comments_author_idx' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FeedComments');
  },
};
