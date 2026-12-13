'use strict';

/**
 * Feed social (documentacion/contrato-feed.md, src/modules/feed):
 * - FeedLinkPreviews: caché de 24 h de vistas previas de links, por urlHash (sha256) único.
 * - FeedPosts: publicaciones. imageUploadIds es TEXT con JSON (sin JSONB: Postgres 9.2).
 *   status visible | hidden_auto | hidden_admin | deleted (texto, sin ENUM).
 *   Como máximo una fijada en el perfil por autor: índice único parcial (9.2 lo soporta).
 * Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (!(await queryInterface.tableExists('FeedLinkPreviews'))) {
      await queryInterface.createTable('FeedLinkPreviews', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        url: { type: Sequelize.TEXT, allowNull: false },
        urlHash: { type: Sequelize.STRING(64), allowNull: false },
        title: { type: Sequelize.TEXT, allowNull: true },
        description: { type: Sequelize.TEXT, allowNull: true },
        imageUrl: { type: Sequelize.TEXT, allowNull: true },
        siteName: { type: Sequelize.TEXT, allowNull: true },
        fetchedAt: { type: Sequelize.DATE, allowNull: false },
        ok: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      });
      await queryInterface.addIndex('FeedLinkPreviews', ['urlHash'], {
        unique: true,
        name: 'feed_link_previews_url_hash_uq',
      });
    }

    if (!(await queryInterface.tableExists('FeedPosts'))) {
      await queryInterface.createTable('FeedPosts', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        authorUserId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        body: { type: Sequelize.TEXT, allowNull: false, defaultValue: '' },
        imageUploadIds: { type: Sequelize.TEXT, allowNull: false, defaultValue: '[]' },
        linkPreviewId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'FeedLinkPreviews', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        sharedPostId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'FeedPosts', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        status: { type: Sequelize.STRING(16), allowNull: false, defaultValue: 'visible' },
        profilePinnedAt: { type: Sequelize.DATE, allowNull: true },
        globalPinnedAt: { type: Sequelize.DATE, allowNull: true },
        editedAt: { type: Sequelize.DATE, allowNull: true },
        commentCount: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        shareCount: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('FeedPosts', ['authorUserId', 'createdAt'], { name: 'feed_posts_author_created_idx' });
      await queryInterface.addIndex('FeedPosts', ['createdAt'], { name: 'feed_posts_created_idx' });
      await queryInterface.addIndex('FeedPosts', ['sharedPostId'], { name: 'feed_posts_shared_idx' });
      await queryInterface.sequelize.query(
        'CREATE UNIQUE INDEX feed_posts_one_profile_pin_uq ON "FeedPosts" ("authorUserId") WHERE "profilePinnedAt" IS NOT NULL',
      );
      await queryInterface.sequelize.query(
        'CREATE INDEX feed_posts_global_pin_idx ON "FeedPosts" ("globalPinnedAt") WHERE "globalPinnedAt" IS NOT NULL',
      );
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FeedPosts');
    await queryInterface.dropTable('FeedLinkPreviews');
  },
};
