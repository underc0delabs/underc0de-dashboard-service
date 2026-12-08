'use strict';

const { ensureColumn, ensureIndex } = require('../scripts/migration-helpers.cjs');

/**
 * Programa de referidos + chances extra en sorteos.
 * - Users.referralCode: código personal y estable para invitar (shareCode es de
 *   Conexiones y se puede rotar, por eso no se reutiliza).
 * - UserReferrals: quién invitó a quién (inviteeId único = un invitador por cuenta).
 * - RaffleBonusEntries: entradas extra por sorteo con motivo (p. ej. referidos).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await ensureColumn(queryInterface, Sequelize, 'Users', 'referralCode', {
      type: Sequelize.STRING(32),
      allowNull: true,
    });
    await ensureIndex(queryInterface, 'Users', ['referralCode'], {
      name: 'users_referral_code_unique',
      unique: true,
    });

    if (!(await queryInterface.tableExists('UserReferrals'))) {
      await queryInterface.createTable('UserReferrals', {
        id: {
          allowNull: false,
          primaryKey: true,
          type: Sequelize.UUID,
          defaultValue: Sequelize.UUIDV4,
        },
        inviterId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        inviteeId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        code: {
          type: Sequelize.STRING(32),
          allowNull: false,
        },
        createdAt: { allowNull: false, type: Sequelize.DATE },
        updatedAt: { allowNull: false, type: Sequelize.DATE },
      });
    }
    await ensureIndex(queryInterface, 'UserReferrals', ['inviteeId'], {
      name: 'user_referrals_invitee_unique',
      unique: true,
    });
    await ensureIndex(queryInterface, 'UserReferrals', ['inviterId', 'createdAt'], {
      name: 'user_referrals_inviter_created_idx',
    });

    if (!(await queryInterface.tableExists('RaffleBonusEntries'))) {
      await queryInterface.createTable('RaffleBonusEntries', {
        id: {
          allowNull: false,
          primaryKey: true,
          type: Sequelize.UUID,
          defaultValue: Sequelize.UUIDV4,
        },
        raffleId: {
          type: Sequelize.UUID,
          allowNull: false,
          references: { model: 'Raffles', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        userId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        reason: {
          type: Sequelize.STRING(40),
          allowNull: false,
        },
        entries: {
          type: Sequelize.INTEGER,
          allowNull: false,
          defaultValue: 1,
        },
        referralId: {
          type: Sequelize.UUID,
          allowNull: true,
          references: { model: 'UserReferrals', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        createdAt: { allowNull: false, type: Sequelize.DATE },
        updatedAt: { allowNull: false, type: Sequelize.DATE },
      });
    }
    await ensureIndex(queryInterface, 'RaffleBonusEntries', ['raffleId', 'userId'], {
      name: 'raffle_bonus_entries_raffle_user_idx',
    });
    // Un mismo referido no acredita dos veces al mismo usuario en el mismo sorteo.
    await ensureIndex(
      queryInterface,
      'RaffleBonusEntries',
      ['raffleId', 'userId', 'reason', 'referralId'],
      {
        name: 'raffle_bonus_entries_referral_unique',
        unique: true,
      },
    );
  },

  async down(queryInterface) {
    await queryInterface.dropTable('RaffleBonusEntries');
    await queryInterface.dropTable('UserReferrals');
    await queryInterface.removeIndex('Users', 'users_referral_code_unique');
    await queryInterface.removeColumn('Users', 'referralCode');
  },
};
