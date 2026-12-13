'use strict';

/**
 * FeedHashtags: tags en minúsculas y sin "#" de cada publicación (se recalculan al editar).
 * FeedMentions: usuarios mencionados en una publicación (postId) o en un comentario
 * (commentId); uno de los dos. Se recalculan al editar. Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (!(await queryInterface.tableExists('FeedHashtags'))) {
      await queryInterface.createTable('FeedHashtags', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        postId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'FeedPosts', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        tag: { type: Sequelize.STRING(50), allowNull: false },
      });
      await queryInterface.addIndex('FeedHashtags', ['tag', 'postId'], { name: 'feed_hashtags_tag_post_idx' });
      await queryInterface.addIndex('FeedHashtags', ['postId', 'tag'], { unique: true, name: 'feed_hashtags_post_tag_uq' });
    }

    if (!(await queryInterface.tableExists('FeedMentions'))) {
      await queryInterface.createTable('FeedMentions', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        postId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'FeedPosts', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        commentId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'FeedComments', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        mentionedUserId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        createdAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('FeedMentions', ['postId'], { name: 'feed_mentions_post_idx' });
      await queryInterface.addIndex('FeedMentions', ['commentId'], { name: 'feed_mentions_comment_idx' });
      await queryInterface.addIndex('FeedMentions', ['mentionedUserId'], { name: 'feed_mentions_user_idx' });
      await queryInterface.sequelize.query(
        'ALTER TABLE "FeedMentions" ADD CONSTRAINT feed_mentions_one_target_chk CHECK (("postId" IS NULL) <> ("commentId" IS NULL))',
      );
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FeedMentions');
    await queryInterface.dropTable('FeedHashtags');
  },
};
