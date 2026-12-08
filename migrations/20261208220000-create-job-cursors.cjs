'use strict';

/**
 * Cursores de jobs (p. ej. el último mensaje del foro ya revisado para los avisos de
 * respuestas). Una fila por job. Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('JobCursors', {
      key: { type: Sequelize.STRING(80), primaryKey: true, allowNull: false },
      value: { type: Sequelize.BIGINT, allowNull: false, defaultValue: 0 },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('JobCursors');
  },
};
