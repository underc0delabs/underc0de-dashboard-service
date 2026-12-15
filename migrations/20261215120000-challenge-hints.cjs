'use strict';

/**
 * Reto del día, etapa 2: pistas que cuestan XP.
 * - Challenges.hint2: segunda pista (más directa). La primera ya existía (hint).
 * - ChallengeHintUnlocks: una fila por usuario, día y pista desbloqueada, con el XP que
 *   costó. Único (userId, day, hintIndex): un doble tap no cobra dos veces (el segundo
 *   INSERT choca con el índice y se toma como "ya estaba desbloqueada").
 * El XP no se guarda en ningún lado (se calcula): la suma de "cost" se descuenta del total.
 * Compatible con Postgres 9.2 (sin ADD COLUMN IF NOT EXISTS: se mira describeTable).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const columns = await queryInterface.describeTable('Challenges');
    if (!columns.hint2) {
      await queryInterface.addColumn('Challenges', 'hint2', { type: Sequelize.TEXT, allowNull: true });
    }

    if (!(await queryInterface.tableExists('ChallengeHintUnlocks'))) {
      await queryInterface.createTable('ChallengeHintUnlocks', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        userId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        challengeId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Challenges', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        day: { type: Sequelize.DATEONLY, allowNull: false },
        hintIndex: { type: Sequelize.INTEGER, allowNull: false },
        cost: { type: Sequelize.INTEGER, allowNull: false },
        createdAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('ChallengeHintUnlocks', ['userId', 'day', 'hintIndex'], {
        unique: true,
        name: 'challenge_hint_unlocks_user_day_hint_unique',
      });
      await queryInterface.addIndex('ChallengeHintUnlocks', ['createdAt'], {
        name: 'challenge_hint_unlocks_created_at_idx',
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('ChallengeHintUnlocks');
    const columns = await queryInterface.describeTable('Challenges');
    if (columns.hint2) await queryInterface.removeColumn('Challenges', 'hint2');
  },
};
