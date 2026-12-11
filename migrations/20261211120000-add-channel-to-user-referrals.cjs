'use strict';

const { ensureColumn } = require('../scripts/migration-helpers.cjs');

/**
 * Canal de cada referido (qué tarjeta o link compartió el invitador:
 * credential, badge, level, profile, invite, raffle). Columna nullable
 * (los referidos anteriores quedan sin dato); compatible con PostgreSQL 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await ensureColumn(queryInterface, Sequelize, 'UserReferrals', 'channel', {
      type: Sequelize.STRING(16),
      allowNull: true,
    });
  },

  async down(queryInterface) {
    const table = await queryInterface.describeTable('UserReferrals');
    if (table.channel) {
      await queryInterface.removeColumn('UserReferrals', 'channel');
    }
  },
};
