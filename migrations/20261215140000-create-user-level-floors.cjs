'use strict';

/**
 * UserLevelFloors: nivel de XP que cada usuario ya había alcanzado con los umbrales
 * anteriores (hasta 2026-12-15). Al subir los umbrales nadie baja de nivel: el nivel que
 * se muestra es el mayor entre el calculado con la tabla nueva y este piso.
 * Solo tiene fila quien bajaría; se llena una vez con scripts/backfill-level-floors.mjs.
 * Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (await queryInterface.tableExists('UserLevelFloors')) return;
    await queryInterface.createTable('UserLevelFloors', {
      userId: {
        type: Sequelize.INTEGER,
        primaryKey: true,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      level: { type: Sequelize.INTEGER, allowNull: false },
      createdAt: { type: Sequelize.DATE, allowNull: false },
    });
  },

  async down(queryInterface) {
    if (await queryInterface.tableExists('UserLevelFloors')) {
      await queryInterface.dropTable('UserLevelFloors');
    }
  },
};
