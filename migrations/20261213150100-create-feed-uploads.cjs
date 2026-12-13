'use strict';

/**
 * FeedUploads: imágenes subidas a Imgur por la app. postId queda en null hasta que una
 * publicación del MISMO usuario las use (así nadie mete URLs arbitrarias en un post).
 * imgurDeleteHash nunca sale por la API. Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (await queryInterface.tableExists('FeedUploads')) return;
    await queryInterface.createTable('FeedUploads', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      url: { type: Sequelize.STRING(255), allowNull: false },
      width: { type: Sequelize.INTEGER, allowNull: false },
      height: { type: Sequelize.INTEGER, allowNull: false },
      imgurDeleteHash: { type: Sequelize.STRING(64), allowNull: true },
      postId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'FeedPosts', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      createdAt: { type: Sequelize.DATE, allowNull: false },
    });
    await queryInterface.addIndex('FeedUploads', ['userId', 'postId'], { name: 'feed_uploads_user_post_idx' });
    await queryInterface.addIndex('FeedUploads', ['postId'], { name: 'feed_uploads_post_idx' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FeedUploads');
  },
};
