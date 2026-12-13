'use strict';

/**
 * FeedReports: reportes de publicaciones o comentarios. Único por (reportante, tipo, id):
 * reportar dos veces lo mismo no suma. Con 3 reportantes distintos abiertos el contenido
 * pasa a hidden_auto. resolvedBy es el id del admin del panel (sin FK: también puede
 * quedar null). Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (await queryInterface.tableExists('FeedReports')) return;
    await queryInterface.createTable('FeedReports', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
      reporterUserId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      targetType: { type: Sequelize.STRING(16), allowNull: false },
      targetId: { type: Sequelize.INTEGER, allowNull: false },
      reason: { type: Sequelize.STRING(16), allowNull: false },
      note: { type: Sequelize.TEXT, allowNull: true },
      status: { type: Sequelize.STRING(16), allowNull: false, defaultValue: 'open' },
      resolvedBy: { type: Sequelize.INTEGER, allowNull: true },
      resolvedAt: { type: Sequelize.DATE, allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false },
    });
    await queryInterface.addIndex('FeedReports', ['reporterUserId', 'targetType', 'targetId'], {
      unique: true,
      name: 'feed_reports_reporter_target_uq',
    });
    await queryInterface.addIndex('FeedReports', ['targetType', 'targetId', 'status'], { name: 'feed_reports_target_status_idx' });
    await queryInterface.addIndex('FeedReports', ['status', 'createdAt'], { name: 'feed_reports_status_created_idx' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FeedReports');
  },
};
