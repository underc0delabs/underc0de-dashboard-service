'use strict';

const { ensureColumn, ensureIndex } = require('../scripts/migration-helpers.cjs');

/**
 * FeedUploads."commentId": imagen de un comentario o de una respuesta (una por comentario).
 * Una fila tiene postId o commentId, nunca los dos (los claims lo exigen en el WHERE).
 * ON DELETE SET NULL: si el comentario desaparece, la imagen queda huérfana y el job
 * feedUploadsCleanup la borra de Imgur. Compatible con Postgres 9.2 (sin IF NOT EXISTS).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await ensureColumn(queryInterface, Sequelize, 'FeedUploads', 'commentId', {
      type: Sequelize.INTEGER,
      allowNull: true,
      references: { model: 'FeedComments', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    });
    await ensureIndex(queryInterface, 'FeedUploads', ['commentId'], { name: 'feed_uploads_comment_idx' });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP INDEX IF EXISTS feed_uploads_comment_idx');
    const table = await queryInterface.describeTable('FeedUploads');
    if (table.commentId) {
      await queryInterface.removeColumn('FeedUploads', 'commentId');
    }
  },
};
