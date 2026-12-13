'use strict';

/**
 * FeedPreviewImages: caché del og:image de cada vista previa (FeedLinkPreviews), servido
 * por GET /api/v1/feed/link-previews/:id/image para que el teléfono del lector nunca
 * pida la imagen al sitio linkeado (no se le filtra la IP).
 * - previewId único (una imagen por vista previa). bytes en bytea (hasta 2 MB).
 * - ok=false recuerda un fallo (1 día). sourceUrl: de qué og:image salió (si cambia,
 *   se vuelve a bajar).
 * Compatible con Postgres 9.2 (sin ON CONFLICT: insert y, si choca el único, update).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (await queryInterface.tableExists('FeedPreviewImages')) return;
    await queryInterface.createTable('FeedPreviewImages', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
      previewId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'FeedLinkPreviews', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      ok: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      contentType: { type: Sequelize.STRING(32), allowNull: true },
      bytes: { type: Sequelize.BLOB, allowNull: true },
      sourceUrl: { type: Sequelize.TEXT, allowNull: true },
      fetchedAt: { type: Sequelize.DATE, allowNull: false },
    });
    await queryInterface.addIndex('FeedPreviewImages', ['previewId'], {
      unique: true,
      name: 'feed_preview_images_preview_uq',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FeedPreviewImages');
  },
};
