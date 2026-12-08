'use strict';

/**
 * Actividad diaria por usuario de la app (una fila por usuario y día, hora argentina).
 * La alimenta el jwtValidator vía recordDailyActivity(userId) y la usan las métricas
 * DAU/WAU/MAU y retención del panel. PK compuesta (userId, date): el upsert es idempotente.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (!tables.includes('UserDailyActivity')) {
      await queryInterface.createTable('UserDailyActivity', {
        userId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          primaryKey: true,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        date: {
          type: Sequelize.DATEONLY,
          allowNull: false,
          primaryKey: true,
        },
        createdAt: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.fn('NOW'),
        },
      });
    }
    // Las métricas agregan por fecha (DAU, series): índice propio además de la PK (userId, date).
    const [rows] = await queryInterface.sequelize.query(
      `SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'user_daily_activity_date_idx' LIMIT 1`
    );
    if (!rows.length) {
      await queryInterface.addIndex('UserDailyActivity', ['date'], { name: 'user_daily_activity_date_idx' });
    }
  },

  async down(queryInterface) {
    const tables = await queryInterface.showAllTables();
    if (tables.includes('UserDailyActivity')) {
      await queryInterface.dropTable('UserDailyActivity');
    }
  },
};
