'use strict';

const { ensureColumn, indexExistsByName } = require('../scripts/migration-helpers.cjs');

/**
 * FeedUploads."discardedAt": la imagen ya no se usa (subida y nunca publicada en 24 h,
 * sacada de una publicación al editarla, o de una publicación borrada) y está en cola
 * para borrarla de Imgur. El job feedUploadsCleanup la marca, la borra de Imgur y recién
 * entonces borra la fila; si Imgur falla, la fila queda y se reintenta en otra corrida.
 * Una fila marcada no se puede volver a usar en una publicación.
 * Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await ensureColumn(queryInterface, Sequelize, 'FeedUploads', 'discardedAt', {
      type: Sequelize.DATE,
      allowNull: true,
    });
    if (!(await indexExistsByName(queryInterface, 'feed_uploads_discarded_idx'))) {
      await queryInterface.sequelize.query(
        'CREATE INDEX feed_uploads_discarded_idx ON "FeedUploads" ("discardedAt") WHERE "discardedAt" IS NOT NULL',
      );
    }
    if (!(await indexExistsByName(queryInterface, 'feed_uploads_orphan_idx'))) {
      await queryInterface.sequelize.query(
        'CREATE INDEX feed_uploads_orphan_idx ON "FeedUploads" ("createdAt") WHERE "postId" IS NULL',
      );
    }
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP INDEX IF EXISTS feed_uploads_orphan_idx');
    await queryInterface.sequelize.query('DROP INDEX IF EXISTS feed_uploads_discarded_idx');
    const table = await queryInterface.describeTable('FeedUploads');
    if (table.discardedAt) {
      await queryInterface.removeColumn('FeedUploads', 'discardedAt');
    }
  },
};
