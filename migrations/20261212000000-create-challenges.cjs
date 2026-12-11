'use strict';

/**
 * Reto del día (mini-CTF diario):
 * - Challenges: banco de retos. El flag NO se guarda: solo "flagHash" =
 *   HMAC-SHA256(CHALLENGE_FLAG_SECRET, flagNormalizado) en hex. Lo carga el seed
 *   (src/jobs/challengesSeed.cli.ts) desde un JSON fuera del repo.
 * - ChallengeSchedule: qué reto toca cada día (hora de Argentina). Se elige una vez y
 *   queda fijo (PK por día).
 * - ChallengeAttempts: una fila por usuario y día con la cantidad de intentos y si lo
 *   resolvió. Único (userId, day): el tope de intentos y el "resuelto" no se duplican por
 *   carreras (el UPDATE condicional toma el lock de la fila).
 * Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (!(await queryInterface.tableExists('Challenges'))) {
      await queryInterface.createTable('Challenges', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        slug: { type: Sequelize.STRING(80), allowNull: false },
        title: { type: Sequelize.STRING(160), allowNull: false },
        statement: { type: Sequelize.TEXT, allowNull: false },
        category: { type: Sequelize.STRING(32), allowNull: false },
        difficulty: { type: Sequelize.STRING(16), allowNull: false },
        hint: { type: Sequelize.TEXT, allowNull: true },
        explanation: { type: Sequelize.TEXT, allowNull: false },
        flagHash: { type: Sequelize.STRING(64), allowNull: false },
        caseInsensitive: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        active: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
        rotationOrder: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('Challenges', ['slug'], {
        unique: true,
        name: 'challenges_slug_unique',
      });
    }

    if (!(await queryInterface.tableExists('ChallengeSchedule'))) {
      await queryInterface.createTable('ChallengeSchedule', {
        day: { type: Sequelize.DATEONLY, primaryKey: true, allowNull: false },
        challengeId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Challenges', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        createdAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('ChallengeSchedule', ['challengeId', 'day'], {
        name: 'challenge_schedule_challenge_day_idx',
      });
    }

    if (!(await queryInterface.tableExists('ChallengeAttempts'))) {
      await queryInterface.createTable('ChallengeAttempts', {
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
        attempts: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        correct: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        solvedAt: { type: Sequelize.DATE, allowNull: true },
        lastAttemptAt: { type: Sequelize.DATE, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('ChallengeAttempts', ['userId', 'day'], {
        unique: true,
        name: 'challenge_attempts_user_day_unique',
      });
      await queryInterface.addIndex('ChallengeAttempts', ['day', 'correct'], {
        name: 'challenge_attempts_day_correct_idx',
      });
      await queryInterface.addIndex('ChallengeAttempts', ['solvedAt'], {
        name: 'challenge_attempts_solved_at_idx',
      });
      await queryInterface.addIndex('ChallengeAttempts', ['userId', 'challengeId'], {
        name: 'challenge_attempts_user_challenge_idx',
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('ChallengeAttempts');
    await queryInterface.dropTable('ChallengeSchedule');
    await queryInterface.dropTable('Challenges');
  },
};
